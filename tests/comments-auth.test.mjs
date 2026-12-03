import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PASSWORD = 'rahasia123';

// A fresh port per run: ask the kernel for one, then close so the server can
// bind it. Never a hard-coded port that a parallel test file may already own.
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const baseTmp = process.env.DOCK_TEST_TMP || os.tmpdir();
fs.mkdirSync(baseTmp, { recursive: true });
const tmp = fs.mkdtempSync(path.join(baseTmp, 'dock-comments-auth-'));
const docsDir = path.join(tmp, 'docs');
fs.mkdirSync(docsDir, { recursive: true });

let srv;
let BASE;
let stderr = '';

before(async () => {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(port)], {
    stdio: ['ignore', 'ignore', 'pipe'],
    cwd: tmp,
    env: {
      ...process.env,
      DOCK_DOCS_DIR: docsDir,
      DOCK_ACCOUNTS_DB: path.join(tmp, 'accounts.db'),
    },
  });
  srv.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  for (let i = 0; i < 100; i++) {
    if (srv.exitCode !== null) throw new Error('server exited early: ' + stderr);
    try {
      const r = await fetch(BASE + '/api/v1/health');
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start: ' + stderr);
});

after(() => {
  if (srv) srv.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function sessionCookie(res) {
  const list = res.headers.getSetCookie
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  return list.filter(Boolean).map((c) => c.split(';')[0]).join('; ');
}

function post(p, body, headers = {}) {
  return fetch(BASE + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function signup(email, name) {
  const r = await post('/api/v1/auth/signup', { email, password: PASSWORD, name });
  const body = await r.json();
  assert.equal(r.status, 201, JSON.stringify(body));
  return { user: body.user, cookie: sessionCookie(r), token: body.token };
}

test('signup and login both issue a session cookie', async () => {
  const email = `login-${Date.now()}@example.com`;
  const created = await signup(email, 'Login Tester');
  assert.equal(created.user.email, email);
  assert.match(created.cookie, /dock_session=/);

  const login = await post('/api/v1/auth/login', { email, password: PASSWORD });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  assert.equal(loginBody.user.name, 'Login Tester');
  const cookie = sessionCookie(login);
  assert.ok(cookie, 'login must set a session cookie');

  const me = await fetch(BASE + '/api/v1/auth/me', { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.name, 'Login Tester');

  const bad = await post('/api/v1/auth/login', { email, password: 'salah-sekali' });
  assert.equal(bad.status, 401);
});

test('comments are bound to the session account and only the author may resolve', async () => {
  const author = await signup(`author-${Date.now()}@example.com`, 'Penulis Satu');
  const other = await signup(`other-${Date.now()}@example.com`, 'Pembaca Dua');
  assert.notEqual(author.user.id, other.user.id);

  // Unauthenticated reads and writes stay refused.
  const anonRead = await fetch(BASE + '/api/v1/comments?doc=kontrak-2026');
  assert.equal(anonRead.status, 401);
  const anonWrite = await post('/api/v1/comments', { doc: 'kontrak-2026', body: 'tanpa akun' });
  assert.equal(anonWrite.status, 401);

  // POST stores userId + author from the session, not from the body.
  const created = await post('/api/v1/comments', {
    doc: 'kontrak-2026',
    blockId: 'dk7',
    body: 'Cek pasal 4',
    author: 'Spoofed Name',
    userId: other.user.id,
  }, { cookie: author.cookie });
  assert.equal(created.status, 201);
  const made = (await created.json()).comment;
  assert.equal(made.body, 'Cek pasal 4');
  assert.equal(made.author, 'Penulis Satu');
  assert.equal(made.userId, author.user.id);
  assert.equal(made.resolved, false);

  // GET returns the thread with author and resolved flag.
  const listed = await fetch(BASE + '/api/v1/comments?doc=kontrak-2026', { headers: { cookie: author.cookie } });
  assert.equal(listed.status, 200);
  const thread = await listed.json();
  assert.equal(thread.comments.length, 1);
  assert.equal(thread.comments[0].id, made.id);
  assert.equal(thread.comments[0].author, 'Penulis Satu');
  assert.equal(thread.comments[0].userId, author.user.id);
  assert.equal(thread.comments[0].resolved, false);
  assert.equal(thread.comments[0].mine, true);

  // A second account sees the same comment but does not own it.
  const otherView = await fetch(BASE + '/api/v1/comments?doc=kontrak-2026', { headers: { cookie: other.cookie } });
  assert.equal(otherView.status, 200);
  const otherThread = await otherView.json();
  assert.equal(otherThread.comments[0].author, 'Penulis Satu');
  assert.equal(otherThread.comments[0].mine, false);

  // The owner resolves it.
  const resolved = await fetch(`${BASE}/api/v1/comments/${made.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: author.cookie },
    body: JSON.stringify({ resolved: true }),
  });
  assert.equal(resolved.status, 200);
  const resolvedBody = (await resolved.json()).comment;
  assert.equal(resolvedBody.resolved, true);
  assert.equal(resolvedBody.author, 'Penulis Satu');

  // A different signed-in user is forbidden (403, not 404) and changes nothing.
  const forbidden = await fetch(`${BASE}/api/v1/comments/${made.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: other.cookie },
    body: JSON.stringify({ resolved: false }),
  });
  assert.equal(forbidden.status, 403);
  const forbiddenBody = await forbidden.json();
  assert.equal(forbiddenBody.ok, false);
  assert.equal(forbiddenBody.code, 'FORBIDDEN');

  const after = await fetch(BASE + '/api/v1/comments?doc=kontrak-2026', { headers: { cookie: author.cookie } });
  const afterThread = await after.json();
  assert.equal(afterThread.comments[0].resolved, true, 'forbidden PATCH must not change state');

  // Missing comments are still a real 404 for an authenticated user.
  const missing = await fetch(`${BASE}/api/v1/comments/999999`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: author.cookie },
    body: JSON.stringify({ resolved: true }),
  });
  assert.equal(missing.status, 404);
});
