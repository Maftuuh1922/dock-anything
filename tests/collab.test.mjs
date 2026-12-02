import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4273;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-collab-'));
let srv, cookie, token;

async function body(r) {
  const setCookie = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
  return setCookie.filter(Boolean).map((c) => c.split(';')[0]).join('; ');
}

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], {
    stdio: 'ignore', cwd: tmp,
    env: { ...process.env, DOCK_ACCOUNTS_DB: path.join(tmp, 'accounts.db') },
  });
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  const r = await fetch(BASE + '/api/v1/auth/signup', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'collab@example.com', password: 'rahasia123', name: 'Collab' }),
  });
  const j = await r.json();
  token = j.token;
  cookie = await body(r);
});
after(() => { if (srv) srv.kill(); });

const auth = () => ({ cookie });

test('share links: create, read without auth, revoke', async () => {
  const created = await fetch(BASE + '/api/v1/docs/kontrak/shares', { method: 'POST', headers: auth() });
  assert.equal(created.status, 201);
  const { share } = await created.json();
  assert.ok(share.token && share.url.includes(share.token));

  const pub = await fetch(BASE + '/api/v1/shares/' + share.token);
  assert.equal(pub.status, 200);
  const view = await pub.json();
  assert.equal(view.doc, 'kontrak');
  assert.equal(view.readOnly, true);
  assert.equal(view.owner, 'Collab');

  const revoked = await fetch(`${BASE}/api/v1/docs/kontrak/shares/${share.token}`, { method: 'DELETE', headers: auth() });
  assert.equal(revoked.status, 200);
  const gone = await fetch(BASE + '/api/v1/shares/' + share.token);
  assert.equal(gone.status, 404);
});

test('share creation needs a session', async () => {
  const r = await fetch(BASE + '/api/v1/docs/x/shares', { method: 'POST' });
  assert.equal(r.status, 401);
});

test('version history: save, list, download, restore', async () => {
  const BLOCKS = (await import(path.join(ROOT, 'server', 'blocks.js'))).default;
  const bytes = Buffer.from(await BLOCKS.toDocx({ title: 'Versi Satu', blocks: [{ type: 'paragraph', text: 'isi v1' }] }));

  const saved = await fetch(BASE + '/api/v1/docs/laporan/versions', {
    method: 'POST', headers: { ...auth(), 'content-type': 'application/octet-stream', 'x-label': 'sebelum edit', 'x-filename': 'laporan.docx' },
    body: bytes,
  });
  assert.equal(saved.status, 201);
  const { version } = await saved.json();
  assert.equal(version.bytes, bytes.length);
  assert.equal(version.label, 'sebelum edit');

  const list = await (await fetch(BASE + '/api/v1/docs/laporan/versions', { headers: auth() })).json();
  assert.equal(list.versions.length, 1);
  assert.equal(list.versions[0].id, version.id);

  const file = await fetch(`${BASE}/api/v1/docs/laporan/versions/${version.id}`, { headers: auth() });
  assert.equal(file.status, 200);
  const buf = Buffer.from(await file.arrayBuffer());
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
  assert.equal(buf.length, bytes.length);

  const restored = await fetch(`${BASE}/api/v1/docs/laporan/versions/${version.id}/restore`, { method: 'POST', headers: auth() });
  assert.equal(restored.status, 200);
  assert.equal(restored.headers.get('x-restored-from'), String(version.id));
  assert.equal(Buffer.from(await restored.arrayBuffer()).subarray(0, 2).toString(), 'PK');
});

test('versions are private', async () => {
  const list = await fetch(BASE + '/api/v1/docs/laporan/versions');
  assert.equal(list.status, 401);
  const save = await fetch(BASE + '/api/v1/docs/laporan/versions', { method: 'POST', body: Buffer.from('x') });
  assert.equal(save.status, 401);
});

test('empty version bodies are rejected', async () => {
  const r = await fetch(BASE + '/api/v1/docs/kosong/versions', {
    method: 'POST', headers: { ...auth(), 'content-type': 'application/octet-stream' }, body: Buffer.alloc(0),
  });
  assert.equal(r.status, 400);
});
