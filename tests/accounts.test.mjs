import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4261;
const BASE = `http://127.0.0.1:${PORT}`;
let srv;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-acc-'));

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], {
    stdio: 'ignore',
    cwd: tmp,
    env: { ...process.env, DOCK_ACCOUNTS_DB: path.join(tmp, 'accounts.db') },
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start');
});
after(() => { if (srv) srv.kill(); });

const json = (r) => r.json();
const post = (p, body, headers = {}) => fetch(BASE + p, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});

async function signup(email, name) {
  const r = await post('/api/v1/auth/signup', { email, password: 'rahasia123', name });
  const j = await json(r);
  const cookie = (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')])
    .filter(Boolean).map((c) => c.split(';')[0]).join('; ');
  return { status: r.status, body: j, cookie, token: j.token };
}

test('signup creates an account and a session cookie', async () => {
  const s = await signup('ror@example.com', 'Ror');
  assert.equal(s.status, 201);
  assert.equal(s.body.user.email, 'ror@example.com');
  assert.ok(s.body.token && s.body.token.length > 20);
  assert.match(s.cookie, /dock_session=/);
  const me = await fetch(BASE + '/api/v1/auth/me', { headers: { cookie: s.cookie } });
  assert.equal(me.status, 200);
  assert.equal((await json(me)).user.name, 'Ror');
});

test('signup rejects duplicates and weak passwords', async () => {
  const dup = await post('/api/v1/auth/signup', { email: 'ror@example.com', password: 'rahasia123' });
  assert.equal(dup.status, 409);
  const weak = await post('/api/v1/auth/signup', { email: 'baru@example.com', password: 'pendek' });
  assert.equal(weak.status, 400);
});

test('login works and wrong password is 401', async () => {
  const ok = await post('/api/v1/auth/login', { email: 'ror@example.com', password: 'rahasia123' });
  assert.equal(ok.status, 200);
  assert.ok((await json(ok)).token);
  const bad = await post('/api/v1/auth/login', { email: 'ror@example.com', password: 'salah-sekali' });
  assert.equal(bad.status, 401);
});

test('comments require a session', async () => {
  const r = await fetch(BASE + '/api/v1/comments?doc=demo');
  assert.equal(r.status, 401);
  const w = await post('/api/v1/comments', { doc: 'demo', body: 'halo' });
  assert.equal(w.status, 401);
});

test('per-account comments: create, list, resolve, delete', async () => {
  const s = await signup('penulis@example.com', 'Penulis');
  const h = { cookie: s.cookie };

  const created = await post('/api/v1/comments', { doc: 'demo-doc', blockId: 'dk4', body: 'Perbaiki angka ini' }, h);
  assert.equal(created.status, 201);
  const c = (await json(created)).comment;
  assert.equal(c.author, 'Penulis');
  assert.equal(c.resolved, false);
  assert.equal(c.mine, true);

  const list = await json(await fetch(BASE + '/api/v1/comments?doc=demo-doc', { headers: h }));
  assert.equal(list.comments.length, 1);
  assert.equal(list.comments[0].body, 'Perbaiki angka ini');

  const patched = await fetch(`${BASE}/api/v1/comments/${c.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ resolved: true }),
  });
  assert.equal(patched.status, 200);
  assert.equal((await json(patched)).comment.resolved, true);

  const del = await fetch(`${BASE}/api/v1/comments/${c.id}`, { method: 'DELETE', headers: h });
  assert.equal(del.status, 200);
  const after = await json(await fetch(BASE + '/api/v1/comments?doc=demo-doc', { headers: h }));
  assert.equal(after.comments.length, 0);
});

test('another account cannot resolve or delete a comment it did not write', async () => {
  const author = await signup('a@example.com', 'A');
  const other = await signup('b@example.com', 'B');
  const made = await json(await post('/api/v1/comments', { doc: 'shared', body: 'milik A' }, { cookie: author.cookie }));
  const id = made.comment.id;

  const patch = await fetch(`${BASE}/api/v1/comments/${id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json', cookie: other.cookie },
    body: JSON.stringify({ resolved: true }),
  });
  assert.equal(patch.status, 404);

  const del = await fetch(`${BASE}/api/v1/comments/${id}`, { method: 'DELETE', headers: { cookie: other.cookie } });
  assert.equal(del.status, 404);

  const still = await json(await fetch(BASE + '/api/v1/comments?doc=shared', { headers: { cookie: other.cookie } }));
  assert.equal(still.comments.length, 1);
  assert.equal(still.comments[0].mine, false);
});

test('bearer tokens work for non-browser clients', async () => {
  const s = await signup('agent@example.com', 'Agent');
  const me = await fetch(BASE + '/api/v1/auth/me', { headers: { authorization: 'Bearer ' + s.token } });
  assert.equal(me.status, 200);
  const comment = await post('/api/v1/comments', { doc: 'agent-doc', body: 'dari agent' },
    { authorization: 'Bearer ' + s.token });
  assert.equal(comment.status, 201);
});

test('logout invalidates the session', async () => {
  const s = await signup('logout@example.com', 'Logout');
  const out = await fetch(BASE + '/api/v1/auth/logout', { method: 'POST', headers: { cookie: s.cookie } });
  assert.equal(out.status, 200);
  const me = await fetch(BASE + '/api/v1/auth/me', { headers: { cookie: s.cookie } });
  assert.equal(me.status, 401);
});

test('CORS reflects origin and allows credentials', async () => {
  const r = await fetch(BASE + '/api/v1/health', { headers: { origin: 'https://example.com' } });
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://example.com');
  assert.equal(r.headers.get('access-control-allow-credentials'), 'true');
});
