import { describe, it, expect, afterEach } from 'vitest';
import WebSocket from 'ws';
import { evaluateJetAt } from '../../shared/kinematics';
import { startGameServer, GameServerHandle } from '../../server/index';
import { ClientEvent, ServerEvent } from '../../shared/protocol';

class TestWsClient {
  readonly ws: WebSocket;
  readonly events: ServerEvent[] = [];
  private waiters: Array<{
    pred: (ev: ServerEvent) => boolean;
    resolve: (ev: ServerEvent) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', raw => {
      const ev = JSON.parse(String(raw)) as ServerEvent;
      this.events.push(ev);
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        const w = this.waiters[i];
        if (w.pred(ev)) {
          clearTimeout(w.timer);
          this.waiters.splice(i, 1);
          w.resolve(ev);
        }
      }
    });
  }

  static async connect(port: number): Promise<TestWsClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return new TestWsClient(ws);
  }

  send(ev: ClientEvent): void {
    this.ws.send(JSON.stringify(ev));
  }

  waitFor<T extends ServerEvent>(
    pred: (ev: ServerEvent) => ev is T,
    timeoutMs = 5000
  ): Promise<T> {
    const existing = this.events.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for matching event after ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push({
        pred: pred as (ev: ServerEvent) => boolean,
        resolve: resolve as (ev: ServerEvent) => void,
        reject,
        timer,
      });
    });
  }

  close(): void {
    this.ws.close();
  }
}

describe('End-to-End Multiplayer WebSocket Flow', () => {
  let server: GameServerHandle | null = null;
  const openClients: TestWsClient[] = [];

  afterEach(async () => {
    for (const c of openClients) c.close();
    openClients.length = 0;
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('syncs radar enter/culling, Radio Comms ceasefire + 3s arming, and active-combat leave square forfeit over real WebSockets', async () => {
    server = await startGameServer({ port: 0, dbPath: ':memory:', devMode: true });

    const alpha = await TestWsClient.connect(server.port);
    const bravo = await TestWsClient.connect(server.port);
    const far = await TestWsClient.connect(server.port);
    openClients.push(alpha, bravo, far);

    // 1. Authenticate Alpha & Bravo (~5 km apart) + FarObserver (~90 km away)
    alpha.send({ type: 'AUTH', payload: { callsign: 'PilotAlpha', gps: { lat: 28.6, lng: 77.2 } } });
    const authA = await alpha.waitFor((e): e is Extract<ServerEvent, { type: 'AUTH_OK' }> => e.type === 'AUTH_OK');

    bravo.send({ type: 'AUTH', payload: { callsign: 'PilotBravo', gps: { lat: 28.645, lng: 77.2 } } });
    const authB = await bravo.waitFor((e): e is Extract<ServerEvent, { type: 'AUTH_OK' }> => e.type === 'AUTH_OK');

    far.send({ type: 'AUTH', payload: { callsign: 'FarObserver', gps: { lat: 29.5, lng: 77.2 } } });
    const authF = await far.waitFor((e): e is Extract<ServerEvent, { type: 'AUTH_OK' }> => e.type === 'AUTH_OK');

    // Both Alpha and Bravo take off
    alpha.send({ type: 'TAKEOFF', jetId: authA.mainJetId! });
    bravo.send({ type: 'TAKEOFF', jetId: authB.mainJetId! });

    // Alpha receives Bravo inside radar; FarObserver sees NEITHER of them
    await alpha.waitFor(
      (e): e is Extract<ServerEvent, { type: 'RADAR_ENTER' | 'JET_UPDATE' }> =>
        (e.type === 'RADAR_ENTER' && e.jet?.ownerId === authB.playerId) ||
        (e.type === 'JET_UPDATE' && e.jet.ownerId === authB.playerId)
    );
    expect(authF.visibleJets.every(j => j.ownerId === authF.playerId)).toBe(true);
    expect(
      far.events.some(
        e =>
          (e.type === 'RADAR_ENTER' && e.jet?.ownerId !== authF.playerId) ||
          (e.type === 'JET_UPDATE' && e.jet.ownerId !== authF.playerId)
      )
    ).toBe(false);

    // 2. Radio Comms handshake & chat over WebSockets
    alpha.send({ type: 'COMMS_OPEN', targetPlayerId: authB.playerId });
    await bravo.waitFor((e): e is Extract<ServerEvent, { type: 'COMMS_INVITE' }> => e.type === 'COMMS_INVITE');
    bravo.send({ type: 'COMMS_ACCEPT', fromPlayerId: authA.playerId });
    await alpha.waitFor((e): e is Extract<ServerEvent, { type: 'COMMS_OPENED' }> => e.type === 'COMMS_OPENED');

    alpha.send({ type: 'COMMS_CHAT', text: 'Truce for 10 seconds?' });
    const chatEv = await bravo.waitFor(
      (e): e is Extract<ServerEvent, { type: 'COMMS_MESSAGE' }> => e.type === 'COMMS_MESSAGE'
    );
    expect(chatEv.text).toBe('Truce for 10 seconds?');

    // Weapons locked during Comms (Alpha fires -> ammo untouched)
    alpha.send({ type: 'FIRE', weapon: 'missile', count: 1 });
    await new Promise(r => setTimeout(r, 150));
    expect(server.world.getJet(authA.mainJetId!)!.missiles).toBe(4);

    // Hang up triggers 3.0s arming lock
    alpha.send({ type: 'COMMS_HANGUP' });
    const closedEv = await bravo.waitFor(
      (e): e is Extract<ServerEvent, { type: 'COMMS_CLOSED' }> => e.type === 'COMMS_CLOSED'
    );
    expect(closedEv.weaponsUnlockedAtMs).toBeGreaterThan(Date.now() + 1500);

    // 3. Wait for 3s arming lock to expire, then Alpha aims at Bravo and fires a missile
    await new Promise(r => setTimeout(r, 3150));
    const bravoSqId = authB.ownedSquares[0].id;
    const bravoLivePos = evaluateJetAt(server.world.getJet(authB.mainJetId!)!.segment, Date.now()).pos;
    alpha.send({ type: 'SET_WAYPOINT', target: bravoLivePos });
    await new Promise(r => setTimeout(r, 650));
    alpha.send({ type: 'FIRE', weapon: 'missile', count: 1 });
    await alpha.waitFor(
      (e): e is Extract<ServerEvent, { type: 'SHOT_FIRED' }> =>
        e.type === 'SHOT_FIRED' && e.shooterPlayerId === authA.playerId
    );

    // Bravo clicks Leave during active combat -> forfeits bravoSqId to Alpha
    bravo.send({ type: 'LEAVE' });
    const leaveEv = await bravo.waitFor(
      (e): e is Extract<ServerEvent, { type: 'LEAVE_OK' }> => e.type === 'LEAVE_OK'
    );
    expect(leaveEv.mode).toBe('COMBAT_FORFEIT');
    expect(leaveEv.forfeitedSquareId).toBe(bravoSqId);
    expect(server.world.getPlayerSquares(authA.playerId).some(s => s.id === bravoSqId)).toBe(true);
    expect(server.world.getPlayerJets(authA.playerId)).toHaveLength(2);
  }, 15000);
});
