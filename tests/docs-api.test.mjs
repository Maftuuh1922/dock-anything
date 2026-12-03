import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4285;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-docs-'));
let srv;

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], {
    stdio: 'ignore', cwd: tmp,
    env: { ...process.env, DOCK_DOCS_DIR: path.join(tmp, 'docs'), DOCK_ACCOUNTS_DB: path.join(tmp, 'accounts.db') },
  });
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
});
after(() => { if (srv) srv.kill(); });

const SAMPLE = path.join(ROOT, 'demo', 'sample.docx');
const sample = fs.readFileSync(SAMPLE);

test('documents keep every saved version', async () => {
  const created = await (await fetch(BASE + '/api/v1/docs', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Kontrak' }),
  })).json();
  assert.ok(created.id);

  for (let i = 0; i < 2; i++) {
    const put = await fetch(BASE + '/api/v1/docs/' + created.id, {
      method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: sample,
    });
    assert.equal(put.status, 200);
  }
  const versions = await (await fetch(BASE + '/api/v1/docs/' + created.id + '/versions')).json();
  assert.equal(versions.versions.length, 2);
  const v1 = await fetch(BASE + '/api/v1/docs/' + created.id + '/versions/1');
  assert.equal(v1.status, 200);
  assert.equal(Buffer.from(await v1.arrayBuffer()).subarray(0, 2).toString(), 'PK');
});

test('a share link serves the latest document', async () => {
  const created = await (await fetch(BASE + '/api/v1/docs', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Surat' }),
  })).json();
  await fetch(BASE + '/api/v1/docs/' + created.id, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: sample });
  const share = await (await fetch(BASE + '/api/v1/docs/' + created.id + '/share', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'view' }),
  })).json();
  assert.ok(share.token);
  const got = await fetch(BASE + '/api/v1/share/' + share.token);
  assert.equal(got.status, 200);
  assert.match(got.headers.get('content-type'), /wordprocessingml/);
  const bytes = Buffer.from(await got.arrayBuffer());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
  assert.equal(bytes.length, sample.length);
});

test('unknown share tokens 404', async () => {
  const r = await fetch(BASE + '/api/v1/share/s0000000000000000');
  assert.equal(r.status, 404);
});
