import { startGameServer } from './index';

const port = Number(process.env.PORT ?? 3001);
const devMode = process.env.GLOBEJET_PROD !== '1';

startGameServer({ port, dbPath: 'data/globejet.sqlite', devMode })
  .then(server => {
    console.log(`[GlobeJet] Server listening on http://localhost:${server.port} (ws://localhost:${server.port}/ws, devMode=${devMode})`);
    const shutdown = () => {
      server.close().then(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  })
  .catch(err => {
    console.error('[GlobeJet] Failed to start server:', err);
    process.exit(1);
  });
