import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

interface Semver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

interface LockPackageEntry {
  version?: string;
  integrity?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

interface PackageLock {
  lockfileVersion?: number;
  packages?: Record<string, LockPackageEntry>;
}

function parseSemver(raw: string): Semver | null {
  const m = raw.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ?? null,
  };
}

function compareCore(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function compareSemver(a: Semver, b: Semver): number {
  const core = compareCore(a, b);
  if (core !== 0) return core;
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease < b.prerelease ? -1 : 1;
}

function satisfiesComparator(version: Semver, token: string): boolean {
  const t = token.trim();
  if (!t || t === '*' || t === 'x' || t === 'X') return true;

  if (t.startsWith('^')) {
    const base = parseSemver(t.slice(1));
    if (!base) return true;
    if (compareSemver(version, base) < 0) return false;
    if (base.major > 0) return version.major === base.major;
    if (base.minor > 0) return version.major === 0 && version.minor === base.minor;
    return version.major === 0 && version.minor === 0 && version.patch === base.patch;
  }

  if (t.startsWith('~')) {
    const base = parseSemver(t.slice(1));
    if (!base) return true;
    return (
      compareSemver(version, base) >= 0 &&
      version.major === base.major &&
      version.minor === base.minor
    );
  }

  const opMatch = t.match(/^(>=|<=|>|<|=)(.+)$/);
  if (opMatch) {
    const [, op, rest] = opMatch;
    const base = parseSemver(rest);
    if (!base) return true;
    const cmp = compareSemver(version, base);
    if (op === '>=') return cmp >= 0;
    if (op === '<=') return cmp <= 0;
    if (op === '>') return cmp > 0;
    if (op === '<') return cmp < 0;
    return cmp === 0;
  }

  const exact = parseSemver(t);
  if (exact) return compareSemver(version, exact) === 0;
  return true;
}

function satisfiesRange(versionStr: string, rangeStr: string): boolean {
  const version = parseSemver(versionStr);
  if (!version) return false;
  const trimmed = rangeStr.trim();
  if (!trimmed || trimmed === '*') return true;

  const orBranches = trimmed.split('||');
  return orBranches.some((branch) => {
    const tokens = branch.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;
    return tokens.every((tok) => satisfiesComparator(version, tok));
  });
}

function findLockedPeerVersion(
  packages: Record<string, LockPackageEntry>,
  pkgKey: string,
  peerName: string
): string | null {
  // Walk up node_modules scopes just like Node/npm resolution
  let cur = pkgKey;
  while (cur) {
    const nested = packages[`${cur}/node_modules/${peerName}`];
    if (nested?.version) return nested.version;
    const idx = cur.lastIndexOf('/node_modules/');
    if (idx < 0) break;
    cur = cur.slice(0, idx);
  }
  return packages[`node_modules/${peerName}`]?.version ?? null;
}

describe('package-lock.json — strict CI sync & peer compatibility', () => {
  const rootDir = path.resolve(__dirname, '..');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
    name: string;
    version: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const lockJson = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'package-lock.json'), 'utf8')
  ) as PackageLock;

  it('keeps package.json dependencies and devDependencies strictly in sync with package-lock.json', () => {
    expect(lockJson.lockfileVersion).toBe(3);
    expect(lockJson.packages).toBeDefined();

    const rootEntry = lockJson.packages?.[''];
    expect(rootEntry).toBeDefined();
    expect(rootEntry?.dependencies ?? {}).toEqual(pkgJson.dependencies ?? {});
    expect(rootEntry?.devDependencies ?? {}).toEqual(pkgJson.devDependencies ?? {});

    const allDirect = {
      ...(pkgJson.dependencies ?? {}),
      ...(pkgJson.devDependencies ?? {}),
    };
    for (const [name, range] of Object.entries(allDirect)) {
      const locked = lockJson.packages?.[`node_modules/${name}`];
      expect(locked, `Missing locked entry for direct dependency "${name}"`).toBeDefined();
      expect(locked?.version, `Missing version for "${name}" in lockfile`).toBeTruthy();
      expect(locked?.integrity, `Missing integrity hash for "${name}" in lockfile`).toBeTruthy();
      expect(
        satisfiesRange(locked!.version!, range),
        `Locked version ${locked!.version} for "${name}" does not satisfy package.json range "${range}"`
      ).toBe(true);
    }
  });

  it('has no conflicting root/transitive peerDependencies that break npm@10 ci on Cloudflare', () => {
    const packages = lockJson.packages ?? {};
    const conflicts: string[] = [];

    for (const [pkgKey, entry] of Object.entries(packages)) {
      if (!pkgKey || !entry.peerDependencies) continue;
      for (const [peerName, peerRange] of Object.entries(entry.peerDependencies)) {
        const resolvedVersion = findLockedPeerVersion(packages, pkgKey, peerName);
        if (!resolvedVersion) continue; // Optional peer not installed anywhere -> fine
        if (!satisfiesRange(resolvedVersion, peerRange)) {
          conflicts.push(
            `${pkgKey} expects peer "${peerName}@${peerRange}", but lockfile resolves "${peerName}@${resolvedVersion}"`
          );
        }
      }
    }

    expect(
      conflicts,
      `Peer dependency conflicts will break Cloudflare's npm@10 clean-install:\n${conflicts.join('\n')}`
    ).toEqual([]);
  });
});
