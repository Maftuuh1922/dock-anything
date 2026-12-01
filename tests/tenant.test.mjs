/*
 * Tenant test (ticket #17, Fase 7): one API key per tenant, each separately
 * revocable, and workspace confinement enforced on every surface — REST,
 * embed (/doc), MCP. The point of this suite is the NEGATIVE tests: tenant
 * A's key must not read tenant B's workspace, and a revoked key must fail
 * everywhere. Keys are exercised for real (live HTTP + live MCP over
 * stdio), not just asserted from the module.
 *
 * Run: node tests/tenant.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4263;
const BASE = `http://127.0.0.1:${PORT}`;
const require = createRequire(import.meta.url);
const TENANT = require('../lib/tenant.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-tenant-'));
const keysFile = path.join(tmp, 'keys.json');
const wsA = path.join(tmp, 'ws-a');
const wsB = path.join(tmp, 'ws-b');
fs.mkdirSync(wsA, { recursive: true });
fs.mkdirSync(wsB, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'demo', 'sample.docx'), path.join(wsA, 'a.docx'));
fs.copyFileSync(path.join(ROOT, 'demo', 'sample.docx'), path.join(wsB, 'b.docx'));
process.env.DOCK_KEYS_FILE = keysFile;

let keyA;
let keyB;
let srv;

before(async () => {
  keyA = TENANT.createKey({ tenant: 'acme', workspace: wsA, keysFile });
  keyB = TENANT.createKey({ tenant: 'globex', workspace: wsB, keysFile });
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)],
    { stdio: 'ignore', cwd: tmp, env: { ...process.env, DOCK_KEYS_FILE: keysFile } });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start');
});

after(() => { if (srv) srv.kill(); });

const chat = (key, file) => fetch(BASE + '/api/v1/chat', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
  body: JSON.stringify({ file, message: 'ringkas dokumen ini' }),
});

test('unit: create/list/revoke round-trip, key shown once', () => {
  assert.match(keyA.key, /^dk_[0-9a-f]{36}$/);
  assert.equal(keyA.tenant, 'acme');
  assert.equal(keyA.workspace, wsA);
  const list = TENANT.listKeys({ keysFile });
  assert.equal(list.length, 2);
  assert.ok(list.every((r) => !('key' in r) && !('keyHash' in r)), 'list never leaks keys or hashes');
  assert.ok(list.every((r) => r.revoked === false));
  assert.throws(() => TENANT.createKey({ tenant: 'acme', workspace: wsA, keysFile }),
    /already has an active key/);
  assert.equal(TENANT.resolveKey(keyA.key, { keysFile }).tenant, 'acme');
  assert.equal(TENANT.resolveKey('dk_nope', { keysFile }), null);
  assert.equal(TENANT.resolveKey('', { keysFile }), null);
  assert.equal(TENANT.enforcementOn({ keysFile }), true);
});

test('unit: resolveTenantFile confines paths', () => {
  const rec = TENANT.resolveKey(keyA.key, { keysFile });
  assert.equal(TENANT.resolveTenantFile(rec, 'a.docx'), path.join(wsA, 'a.docx'));
  assert.throws(() => TENANT.resolveTenantFile(rec, '../ws-b/b.docx'), /escapes the workspace/);
  assert.throws(() => TENANT.resolveTenantFile(rec, '/etc/passwd'), /must be relative/);
});

test('rest: no key is 401 once enforcement is on; health + openapi stay public', async () => {
  const anon = await chat(null, 'a.docx');
  assert.equal(anon.status, 401);
  const health = await fetch(BASE + '/api/v1/health');
  assert.equal(health.status, 200);
  const openapi = await fetch(BASE + '/api/v1/openapi.json');
  assert.equal(openapi.status, 200);
  const bad = await chat('dk_invalid', 'a.docx');
  assert.equal(bad.status, 401);
});

test('rest: tenant A reads its own workspace, not tenant B', async () => {
  const own = await chat(keyA.key, 'a.docx');
  assert.equal(own.status, 200);
  const ownBody = await own.json();
  assert.equal(ownBody.ok, true);
  assert.equal(ownBody.mode, 'local');
  // Cross-tenant: a.docx is not in B's workspace, so B gets 404 — B can
  // never tell whether the file exists in A's workspace. A traversal
  // attempt is a 400.
  const cross = await chat(keyB.key, 'a.docx');
  assert.equal(cross.status, 404);
  assert.match((await cross.json()).error, /not found/);
  const traversal = await chat(keyB.key, '../ws-a/a.docx');
  assert.equal(traversal.status, 400);
  assert.match((await traversal.json()).error, /escapes/);
  const ownB = await chat(keyB.key, 'b.docx');
  assert.equal(ownB.status, 200);
  assert.equal((await ownB.json()).ok, true);
  // X-API-Key header works the same as Bearer.
  const viaHeader = await fetch(BASE + '/api/v1/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-API-Key': keyA.key },
    body: JSON.stringify({ file: 'a.docx', message: 'ringkas dokumen ini' }),
  });
  assert.equal(viaHeader.status, 200);
});

test('embed: /doc honours the tenant key and the workspace', async () => {
  const own = await fetch(BASE + '/doc?file=a.docx&key=' + keyA.key);
  assert.equal(own.status, 200);
  // Same-name file in another tenant's workspace: 404 (not in yours).
  const cross = await fetch(BASE + '/doc?file=a.docx&key=' + keyB.key);
  assert.equal(cross.status, 404);
  const traversal = await fetch(BASE + '/doc?file=../ws-a/a.docx&key=' + keyB.key);
  assert.equal(traversal.status, 400);
  const anon = await fetch(BASE + '/doc?file=a.docx');
  assert.equal(anon.status, 401);
  const wrong = await fetch(BASE + '/doc?file=a.docx&key=dk_nope');
  assert.equal(wrong.status, 401);
});

test('revoked key is rejected everywhere (rest + embed)', async () => {
  const rec = TENANT.revokeKey({ tenant: 'acme', keysFile });
  assert.equal(rec.revoked, true);
  assert.equal(TENANT.resolveKey(keyA.key, { keysFile }), null);
  const chatRes = await chat(keyA.key, 'a.docx');
  assert.equal(chatRes.status, 401);
  const docRes = await fetch(BASE + '/doc?file=a.docx&key=' + keyA.key);
  assert.equal(docRes.status, 401);
  // The other tenant is untouched.
  const stillOk = await chat(keyB.key, 'b.docx');
  assert.equal(stillOk.status, 200);
  // A revoked tenant can be issued a fresh key.
  const fresh = TENANT.createKey({ tenant: 'acme', workspace: wsA, keysFile });
  assert.equal(TENANT.resolveKey(fresh.key, { keysFile }).tenant, 'acme');
  const freshChat = await chat(fresh.key, 'a.docx');
  assert.equal(freshChat.status, 200);
  keyA = fresh;
});

test('cli: dock keys create/list/revoke', () => {
  const run = (...args) => execFileSync(process.execPath,
    [path.join(ROOT, 'bin', 'dock.js'), 'keys', ...args],
    { encoding: 'utf8', env: { ...process.env, DOCK_KEYS_FILE: keysFile } });
  const created = JSON.parse(run('create', 'initech', '--workspace', wsB, '--json'));
  assert.match(created.key, /^dk_/);
  assert.equal(created.tenant, 'initech');
  const list = JSON.parse(run('list', '--json'));
  assert.ok(list.some((r) => r.tenant === 'initech' && r.revoked === false));
  assert.ok(list.every((r) => !('key' in r)));
  const revoked = JSON.parse(run('revoke', 'initech', '--json'));
  assert.equal(revoked.revoked, true);
  assert.throws(() => run('revoke', 'no-such-tenant'), /no active key/);
});

/* --- Minimal MCP client over stdio (newline-delimited JSON-RPC). --- */
function mcpClient(env) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'mcp.js')],
    { cwd: tmp, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '';
  let stderr = '';
  let nextId = 1;
  const pending = new Map();
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  child.stderr.on('data', (d) => { stderr += d; });
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('mcp timeout: ' + method)); } }, 10000);
  });
  const tool = async (name, args) => {
    const res = await request('tools/call', { name, arguments: args });
    const text = (res.result && res.result.content && res.result.content[0] && res.result.content[0].text) || '';
    return { isError: !!(res.result && res.result.isError), text, raw: res };
  };
  return { child, request, tool, stderr: () => stderr };
}

test('mcp: invalid tenant key refuses to start', async () => {
  const { child, stderr } = mcpClient({ DOCK_TENANT_KEY: 'dk_invalid', DOCK_KEYS_FILE: keysFile });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.notEqual(code, 0);
  assert.match(stderr(), /invalid or revoked/);
});

test('mcp: a tenant key confines every tool to its workspace', async () => {
  const mcp = mcpClient({ DOCK_TENANT_KEY: keyB.key, DOCK_KEYS_FILE: keysFile });
  try {
    await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dock-test', version: '1.0.0' } });
    const outside = await mcp.tool('dock_open', { file: '../ws-a/a.docx' });
    assert.equal(outside.isError, true);
    assert.match(outside.text, /escapes workspace/);
    const own = await mcp.tool('dock_open', { file: 'b.docx' });
    assert.equal(own.isError, false);
    const opened = JSON.parse(own.text);
    assert.ok(opened.id);
  } finally {
    mcp.child.kill();
  }
});
