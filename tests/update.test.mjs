/*
 * Update test: `dock update` — one command that brings the install to the
 * latest GitHub release. Hermetic: no network, no real git/npm — every
 * external call goes through injected fakes. The one live check
 * (`dock update --check` against the real repo) is done by hand, not here.
 * Run: node tests/update.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const UPDATE = require(path.join(ROOT, 'lib', 'update.js'));

// --- Slice 1: version comparison (pure semver) ---

test('compareVersions: older < newer, equal == equal, newer > older', () => {
  assert.equal(UPDATE.compareVersions('1.6.0', 'v1.7.0'), -1);
  assert.equal(UPDATE.compareVersions('v1.7.0', '1.6.0'), 1);
  assert.equal(UPDATE.compareVersions('v1.6.0', '1.6.0'), 0);
  assert.equal(UPDATE.compareVersions('1.6.0', '1.6.0'), 0);
});

test('compareVersions: numeric, not lexical — 2.0.0 < 10.0.0', () => {
  assert.equal(UPDATE.compareVersions('2.0.0', '10.0.0'), -1);
  assert.equal(UPDATE.compareVersions('1.10.0', '1.9.0'), 1);
});

test('compareVersions: pre-release is older than its release', () => {
  assert.equal(UPDATE.compareVersions('1.7.0-beta.1', '1.7.0'), -1);
  assert.equal(UPDATE.compareVersions('1.7.0', '1.7.0-beta.1'), 1);
  assert.equal(UPDATE.compareVersions('1.7.0-beta.1', '1.7.0-beta.2'), -1);
  assert.equal(UPDATE.compareVersions('1.7.0-beta.2', '1.7.0-beta.1'), 1);
  assert.equal(UPDATE.compareVersions('1.7.0-alpha', '1.7.0-beta'), -1);
  assert.equal(UPDATE.compareVersions('1.7.0-beta.1', '1.7.0-beta.1'), 0);
});

test('compareVersions: unparsable input fails clearly, never silently', () => {
  assert.throws(() => UPDATE.compareVersions('bukan-versi', '1.6.0'), /not a version: bukan-versi/);
  assert.throws(() => UPDATE.compareVersions('1.6.0', '1.6'), /not a version: 1\.6/);
});

test('parseVersion: strips leading v, splits pre-release identifiers', () => {
  assert.deepEqual(UPDATE.parseVersion('v1.6.0'), { major: 1, minor: 6, patch: 0, pre: [] });
  assert.deepEqual(UPDATE.parseVersion('1.7.0-beta.1'), { major: 1, minor: 7, patch: 0, pre: ['beta', '1'] });
  assert.equal(UPDATE.parseVersion('bukan-versi'), null);
  assert.equal(UPDATE.parseVersion('1.6'), null);
  assert.equal(UPDATE.parseVersion(''), null);
});

test('findVersion: first version token inside free text, same shape as parseVersion', () => {
  assert.equal(UPDATE.findVersion('dock-anything 1.7.0\n'), '1.7.0');
  assert.equal(UPDATE.findVersion('dock-anything v2.0.0-beta.1\n'), '2.0.0-beta.1');
  assert.equal(UPDATE.findVersion('nothing here'), null);
  assert.equal(UPDATE.findVersion(''), null);
});

// --- Slice 2: install detection ---

const mkInstall = (kind) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-update-'));
  if (kind === 'git') fs.mkdirSync(path.join(dir, '.git'));
  if (kind === 'npm-global') {
    const target = path.join(dir, 'node_modules', 'dock-anything');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name: 'dock-anything' }));
    return target;
  }
  return dir;
};

test('detectInstall: .git present -> git checkout', () => {
  const dir = mkInstall('git');
  assert.deepEqual(UPDATE.detectInstall(dir), { kind: 'git', root: dir });
});

test('detectInstall: under node_modules/dock-anything -> npm-global', () => {
  const dir = mkInstall('npm-global');
  assert.deepEqual(UPDATE.detectInstall(dir), { kind: 'npm-global', root: dir });
});

test('detectInstall: plain directory -> unknown', () => {
  const dir = mkInstall('unknown');
  assert.deepEqual(UPDATE.detectInstall(dir), { kind: 'unknown', root: dir });
});

test('detectInstall: .git wins over a node_modules path', () => {
  const dir = mkInstall('npm-global');
  fs.mkdirSync(path.join(dir, '.git'));
  assert.deepEqual(UPDATE.detectInstall(dir), { kind: 'git', root: dir });
});

// --- Slice 3: latest release lookup (gh first, GitHub API fallback) ---

// One configurable `gh` fake (gh shape: assets carry { name, url }).
const ghSpawn = ({ tag = 'v1.7.0', assets = [], status = 0, stderr = '', missing = false } = {}) => {
  const calls = [];
  const spawn = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (missing) return { error: new Error('spawn gh ENOENT'), status: null, stdout: '', stderr: '' };
    if (status !== 0) return { status, stdout: '', stderr };
    return { status: 0, stdout: JSON.stringify({ tagName: tag, assets }), stderr: '' };
  };
  spawn.calls = calls;
  return spawn;
};
const apiOk = (tag, assets = []) => async (url) => {
  assert.match(url, /api\.github\.com\/repos\/Maftuuh1922\/dock-anything\/releases\/latest/);
  return { tag_name: tag, assets: assets.map((a) => ({ name: a.name, browser_download_url: a.url })) };
};
const apiNever = async () => { throw new Error('fetch must not be called'); };
const apiFails = async () => { throw new Error('fetch failed'); };

test('fetchLatest: gh success returns tag, version, and .tgz asset URL', async () => {
  const gh = ghSpawn({ tag: 'v1.7.0', assets: [{ name: 'dock-anything-1.7.0.tgz', url: 'https://example.test/d.tgz' }] });
  const latest = await UPDATE.fetchLatest({ spawn: gh, fetchJson: apiNever });
  assert.deepEqual(latest, { tag: 'v1.7.0', version: '1.7.0', tgzUrl: 'https://example.test/d.tgz' });
  assert.deepEqual(gh.calls[0].slice(0, 2), ['gh', 'release']);
});

test('fetchLatest: gh success without a .tgz asset -> tgzUrl null', async () => {
  const gh = ghSpawn({ tag: 'v1.7.0', assets: [] });
  const latest = await UPDATE.fetchLatest({ spawn: gh, fetchJson: apiNever });
  assert.equal(latest.tgzUrl, null);
  assert.equal(latest.version, '1.7.0');
});

test('fetchLatest: gh fails -> falls back to the GitHub API', async () => {
  const gh = ghSpawn({ status: 1, stderr: 'HTTP 404' });
  const latest = await UPDATE.fetchLatest({ spawn: gh, fetchJson: apiOk('v1.7.0') });
  assert.equal(latest.version, '1.7.0');
  assert.equal(gh.calls.length, 1);
});

test('fetchLatest: gh missing (ENOENT) -> falls back to the GitHub API', async () => {
  const gh = ghSpawn({ missing: true });
  const latest = await UPDATE.fetchLatest({ spawn: gh, fetchJson: apiOk('v1.7.0', [{ name: 'dock-anything-1.7.0.tgz', url: 'https://example.test/d.tgz' }]) });
  assert.equal(latest.tgzUrl, 'https://example.test/d.tgz');
});

test('fetchLatest: both gh and API fail -> clear error with manual fallback', async () => {
  const gh = ghSpawn({ status: 1, stderr: 'HTTP 404' });
  await assert.rejects(
    UPDATE.fetchLatest({ spawn: gh, fetchJson: apiFails }),
    (e) => e instanceof UPDATE.UpdateError
      && /tidak bisa mengecek versi terbaru/.test(e.message)
      && /gh release list/.test(e.hint),
  );
});

test('fetchLatest: a non-semver release tag fails clearly', async () => {
  const gh = ghSpawn({ tag: 'nightly-2026-12-02' });
  await assert.rejects(
    UPDATE.fetchLatest({ spawn: gh, fetchJson: apiNever }),
    /not a version: nightly-2026-12-02/,
  );
});

test('checkUpdate: available only when latest is newer', () => {
  assert.deepEqual(UPDATE.checkUpdate('1.6.0', { tag: 'v1.7.0', version: '1.7.0', tgzUrl: null }),
    { current: '1.6.0', latest: '1.7.0', tag: 'v1.7.0', available: true });
  assert.equal(UPDATE.checkUpdate('1.6.0', { tag: 'v1.6.0', version: '1.6.0', tgzUrl: null }).available, false);
  assert.equal(UPDATE.checkUpdate('1.7.0', { tag: 'v1.6.0', version: '1.6.0', tgzUrl: null }).available, false);
  assert.equal(UPDATE.checkUpdate('1.7.0-beta.1', { tag: 'v1.7.0', version: '1.7.0', tgzUrl: null }).available, true);
});

// --- Slice 4: runUpdate (detect -> check -> update -> verify) ---

// Fake spawn: handlers match on the joined command line; every call is logged.
const makeSpawn = (handlers) => {
  const calls = [];
  const spawn = (cmd, args = []) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    for (const [match, result] of handlers) {
      if (line.includes(match)) return typeof result === 'function' ? result(line) : result;
    }
    throw new Error(`unexpected spawn in test: ${line}`);
  };
  spawn.calls = calls;
  return spawn;
};
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const fail = (stderr = 'boom') => ({ status: 1, stdout: '', stderr });
// `gh release view` answering the latest-release lookup for runUpdate tests.
const ghHandler = (tag, assets = []) => ['gh release view', ok(JSON.stringify({ tagName: tag, assets }))];

test('runUpdate: already latest -> no pull, no install, updated false', async () => {
  const spawn = makeSpawn([ghHandler('v1.6.0')]);
  const res = await UPDATE.runUpdate({
    root: mkInstall('git'), current: '1.6.0',
    spawn, fetchJson: apiNever,
  });
  assert.deepEqual(res, { current: '1.6.0', latest: '1.6.0', tag: 'v1.6.0', available: false, updated: false, installKind: 'git', newVersion: '1.6.0' });
  assert.ok(!spawn.calls.some((c) => c.includes('pull') || c.includes('npm i -g')), 'no pull or install may run when already latest');
});

test('runUpdate: git checkout on master -> pull, then verify new version', async () => {
  const root = mkInstall('git');
  const spawn = makeSpawn([
    ghHandler('v1.7.0'),
    ['rev-parse --abbrev-ref HEAD', ok('master\n')],
    ['rev-parse HEAD', ok('abc123\n')],
    ['status --porcelain', ok('')],
    ['pull --ff-only', ok('Updating abc..def\n')],
    ['bin/dock.js --version', ok('dock-anything 1.7.0\n')],
  ]);
  const res = await UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever });
  assert.equal(res.updated, true);
  assert.equal(res.newVersion, '1.7.0');
  assert.ok(spawn.calls.some((c) => c.includes('pull --ff-only')), 'git pull must run');
  assert.ok(spawn.calls.some((c) => c.includes('bin/dock.js --version')), 'new binary must be verified');
});

test('runUpdate: git checkout on a feature branch -> refuses, no pull', async () => {
  const root = mkInstall('git');
  const spawn = makeSpawn([
    ghHandler('v1.7.0'),
    ['rev-parse --abbrev-ref HEAD', ok('feat/sesuatu\n')],
  ]);
  await assert.rejects(
    UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever }),
    (e) => e instanceof UPDATE.UpdateError && /branch feat\/sesuatu/.test(e.message) && /master/.test(e.hint),
  );
  assert.ok(!spawn.calls.some((c) => c.includes('pull')), 'must not pull on a feature branch');
});

test('runUpdate: git pull fails -> clear error, no verify', async () => {
  const root = mkInstall('git');
  const spawn = makeSpawn([
    ghHandler('v1.7.0'),
    ['rev-parse --abbrev-ref HEAD', ok('master\n')],
    ['rev-parse HEAD', ok('abc123\n')],
    ['status --porcelain', ok('')],
    ['pull --ff-only', fail('error: Your local changes would be overwritten')],
  ]);
  await assert.rejects(
    UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever }),
    (e) => e instanceof UPDATE.UpdateError && /git pull gagal/.test(e.message) && /local changes/.test(e.message),
  );
  assert.ok(!spawn.calls.some((c) => c.includes('--version')), 'must not verify after a failed pull');
});

test('runUpdate: pull succeeds but new binary reports the old version -> verify fails', async () => {
  const root = mkInstall('git');
  const spawn = makeSpawn([
    ghHandler('v1.7.0'),
    ['rev-parse --abbrev-ref HEAD', ok('master\n')],
    ['rev-parse HEAD', ok('abc123\n')],
    ['status --porcelain', ok('')],
    ['pull --ff-only', ok('Already up to date.\n')],
    ['bin/dock.js --version', ok('dock-anything 1.6.0\n')],
  ]);
  await assert.rejects(
    UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever }),
    /verifikasi gagal/,
  );
});

test('runUpdate: git verify fails on a clean tree -> rollback reset --hard to the pre-pull HEAD', async () => {
  const root = mkInstall('git');
  const spawn = makeSpawn([
    ghHandler('v1.7.0'),
    ['rev-parse --abbrev-ref HEAD', ok('master\n')],
    ['rev-parse HEAD', ok('abc123\n')],
    ['status --porcelain', ok('')],
    ['pull --ff-only', ok('Updating abc..def\n')],
    ['bin/dock.js --version', ok('dock-anything 1.6.0\n')],
    ['reset --hard abc123', ok('HEAD is now at abc123\n')],
  ]);
  await assert.rejects(
    UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever }),
    (e) => e instanceof UPDATE.UpdateError && /verifikasi gagal/.test(e.message) && /rollback: checkout dikembalikan ke abc123/.test(e.message),
  );
  assert.ok(spawn.calls.some((c) => c.includes('reset --hard abc123')), 'rollback must reset to the pre-pull HEAD');
});

test('runUpdate: git verify fails on a dirty tree -> no reset, manual recovery named', async () => {
  const root = mkInstall('git');
  const spawn = makeSpawn([
    ghHandler('v1.7.0'),
    ['rev-parse --abbrev-ref HEAD', ok('master\n')],
    ['rev-parse HEAD', ok('abc123\n')],
    ['status --porcelain', ok(' M file.js\n')],
    ['pull --ff-only', ok('Updating abc..def\n')],
    ['bin/dock.js --version', ok('dock-anything 1.6.0\n')],
  ]);
  await assert.rejects(
    UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever }),
    (e) => e instanceof UPDATE.UpdateError && /rollback dilewati/.test(e.message) && /git reset --hard abc123/.test(e.message),
  );
  assert.ok(!spawn.calls.some((c) => c.includes('reset --hard')), 'must not reset a dirty tree');
});

test('runUpdate: npm-global with a .tgz asset -> download + npm i -g tgz + verify', async () => {
  const root = mkInstall('npm-global');
  const fetched = [];
  const spawn = makeSpawn([
    ghHandler('v1.7.0', [{ name: 'dock-anything-1.7.0.tgz', url: 'https://example.test/d.tgz' }]),
    ['npm i -g', ok('added 1 package\n')],
    ['dock-anything/bin/dock.js --version', ok('dock-anything 1.7.0\n')],
  ]);
  const res = await UPDATE.runUpdate({
    root, current: '1.6.0', spawn, fetchJson: apiNever,
    fetchBuffer: async (url) => { fetched.push(url); return Buffer.from('fake-tgz'); },
  });
  assert.equal(res.updated, true);
  assert.equal(res.installKind, 'npm-global');
  assert.deepEqual(fetched, ['https://example.test/d.tgz']);
  assert.ok(spawn.calls.some((c) => c.includes('npm i -g') && c.endsWith('.tgz')), 'npm must install the downloaded tgz');
  const expectedPrefix = path.resolve(root, '..', '..', '..');
  assert.ok(spawn.calls.some((c) => c.includes('npm i -g') && c.includes(`--prefix ${expectedPrefix}`)), 'install must target the prefix this install came from');
});

test('runUpdate: npm-global without a .tgz asset -> shallow clone, pack, install tarball', async () => {
  const root = mkInstall('npm-global');
  const spawn = makeSpawn([
    ghHandler('v1.7.0'),
    ['clone --depth 1 --branch v1.7.0', ok('Cloning into ...\n')],
    ['npm pack', ok('dock-anything-1.7.0.tgz\n')],
    ['npm i -g', ok('added 1 package\n')],
    ['dock-anything/bin/dock.js --version', ok('dock-anything 1.7.0\n')],
  ]);
  const res = await UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever, fetchBuffer: async () => { throw new Error('must not download'); } });
  assert.equal(res.updated, true);
  assert.ok(spawn.calls.some((c) => c.includes('clone --depth 1 --branch v1.7.0')), 'must clone the release tag');
  // Regression: `npm i -g <dir>` installs the directory as a SYMLINK, so
  // the temp dir must never be the install source — only a tarball (a real
  // copy) may be installed, or cleanup would destroy the install.
  const installed = spawn.calls.find((c) => c.includes('npm i -g'));
  assert.ok(installed && installed.endsWith('.tgz'), `install source must be a tarball, got: ${installed}`);
});

test('runUpdate: npm verify fails -> old install dir restored from backup', async () => {
  const root = mkInstall('npm-global');
  const pkgFile = path.join(root, 'package.json');
  const spawn = makeSpawn([
    ghHandler('v1.7.0'),
    ['clone --depth 1 --branch v1.7.0', ok('Cloning into ...\n')],
    ['npm pack', ok('dock-anything-1.7.0.tgz\n')],
    ['npm i -g', (line) => { fs.rmSync(pkgFile); return ok('added 1 package\n'); }],
    ['dock-anything/bin/dock.js --version', ok('dock-anything 1.6.0\n')],
  ]);
  await assert.rejects(
    UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever, fetchBuffer: async () => { throw new Error('must not download'); } }),
    (e) => e instanceof UPDATE.UpdateError && /verifikasi gagal/.test(e.message) && /rollback: instalasi lama \(1\.6\.0\) dipulihkan/.test(e.message),
  );
  assert.ok(fs.existsSync(pkgFile), 'old install must be restored after a failed verify');
  assert.equal(JSON.parse(fs.readFileSync(pkgFile, 'utf8')).name, 'dock-anything');
});

test('runUpdate: npm install fails (permissions) -> clear error with sudo hint', async () => {
  const root = mkInstall('npm-global');
  const spawn = makeSpawn([
    ghHandler('v1.7.0'),
    ['clone --depth 1 --branch v1.7.0', ok('Cloning into ...\n')],
    ['npm pack', ok('dock-anything-1.7.0.tgz\n')],
    ['npm i -g', fail('npm error code EACCES\nnpm error syscall mkdir')],
  ]);
  await assert.rejects(
    UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever, fetchBuffer: async () => { throw new Error('must not download'); } }),
    (e) => e instanceof UPDATE.UpdateError && /npm install -g gagal/.test(e.message) && /EACCES/.test(e.message) && /sudo/.test(e.hint),
  );
});

test('runUpdate: unknown install with an update available -> refuses with manual steps', async () => {
  const root = mkInstall('unknown');
  const spawn = makeSpawn([ghHandler('v1.7.0')]);
  await assert.rejects(
    UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever }),
    (e) => e instanceof UPDATE.UpdateError && /tidak dikenali/.test(e.message) && /git clone/.test(e.hint),
  );
  assert.ok(!spawn.calls.some((c) => c.includes('pull') || c.includes('npm i -g')), 'must not run anything for an unknown install');
});

// --- Slice 5: check-only mode (for `dock update --check`) ---

test('runUpdate: checkOnly reports availability without updating', async () => {
  const root = mkInstall('git');
  const spawn = makeSpawn([ghHandler('v1.7.0')]);
  const res = await UPDATE.runUpdate({ root, current: '1.6.0', spawn, fetchJson: apiNever, checkOnly: true });
  assert.equal(res.available, true);
  assert.equal(res.updated, false);
  assert.equal(res.latest, '1.7.0');
  assert.ok(!spawn.calls.some((c) => c.includes('pull') || c.includes('npm i -g')), 'checkOnly must not update');
});

test('getUpdateStatus: caches latest release and serves instant cache hit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-upd-cache-'));
  const cachePath = path.join(dir, 'update-cache.json');
  let fetchCalls = 0;
  const fetchJson = async () => { fetchCalls += 1; return { tag_name: 'v2.5.0', assets: [] }; };
  const spawn = () => ({ error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }), status: null, stdout: '', stderr: '' });
  const r1 = await UPDATE.getUpdateStatus({ root: dir, current: '2.0.0', cachePath, fetchJson, spawn, env: {} });
  assert.equal(r1.available, true);
  assert.equal(r1.latest, '2.5.0');
  assert.equal(r1.cached, false);
  assert.equal(fetchCalls, 1);
  // Second call hits cache without network
  const r2 = await UPDATE.getUpdateStatus({ root: dir, current: '2.0.0', cachePath, fetchJson, spawn, env: {} });
  assert.equal(r2.available, true);
  assert.equal(r2.cached, true);
  assert.equal(fetchCalls, 1);
  // Force bypasses cache
  const r3 = await UPDATE.getUpdateStatus({ root: dir, current: '2.0.0', force: true, cachePath, fetchJson, spawn, env: {} });
  assert.equal(r3.cached, false);
  assert.equal(fetchCalls, 2);
});

test('getUpdateStatus: DOCK_NO_UPDATE_CHECK=1 disables network check', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-upd-off-'));
  const cachePath = path.join(dir, 'update-cache.json');
  let called = false;
  const r = await UPDATE.getUpdateStatus({
    root: dir, current: '2.0.0', cachePath,
    env: { DOCK_NO_UPDATE_CHECK: '1' },
    fetchJson: async () => { called = true; return { tag_name: 'v9.9.9', assets: [] }; },
  });
  assert.equal(called, false);
  assert.equal(r.available, false);
  assert.equal(r.disabled, true);
});

test('getUpdateStatus: offline failure returns clean non-throwing report', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-upd-net-'));
  const cachePath = path.join(dir, 'update-cache.json');
  const spawn = () => ({ error: new Error('no gh'), status: 1, stdout: '', stderr: '' });
  const fetchJson = async () => { throw new Error('EAI_AGAIN'); };
  const r = await UPDATE.getUpdateStatus({ root: dir, current: '2.0.0', cachePath, spawn, fetchJson, env: {} });
  assert.equal(r.available, false);
  assert.equal(r.offline, true);
  assert.equal(r.current, '2.0.0');
});
