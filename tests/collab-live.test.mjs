import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4278;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-collab-'));
let srv;

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], {
    stdio: 'ignore', cwd: tmp, env: { ...process.env, DOCK_ACCOUNTS_DB: path.join(tmp, 'accounts.db') },
  });
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start');
});
after(() => { if (srv) srv.kill(); });

async function readEvents(response, predicate, ms = 4000) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events = [];
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const { value, done } = await Promise.race([
      reader.read(),
      new Promise((r) => setTimeout(() => r({ value: null, done: false }), 250)),
    ]);
    if (done) break;
    if (value) buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const ev = { event: 'message', data: null };
      chunk.split('\n').forEach((line) => {
        if (line.startsWith('event: ')) ev.event = line.slice(7).trim();
        else if (line.startsWith('data: ')) { try { ev.data = JSON.parse(line.slice(6)); } catch { ev.data = line.slice(6); } }
      });
      if (ev.data !== null) events.push(ev);
      if (predicate(ev, events)) { try { reader.cancel(); } catch {} return { events, hit: true }; }
    }
  }
  try { reader.cancel(); } catch {}
  return { events, hit: false };
}

const open = (doc, id) => fetch(`${BASE}/api/v1/collab/${doc}?id=${id}`, { headers: { accept: 'text/event-stream' } });

const post = (doc, body) => fetch(`${BASE}/api/v1/collab/${doc}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('a subscriber gets the room state on join', async () => {
  const r = await open('kontrak', 'a');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/event-stream/);
  const { events, hit } = await readEvents(r, (e) => e.event === 'init');
  assert.ok(hit, 'init event');
  assert.equal(events.find((e) => e.event === 'init').data.doc, 'kontrak');
});

test('an accepted block reaches the other client', async () => {
  const stream = await open('laporan', 'watcher');
  const waiting = readEvents(stream, (e) => e.event === 'update');

  const res = await post('laporan', {
    id: 'writer', blocks: [{ id: 'dk4', runs: [{ text: 'Halo dari penulis' }], rev: 1000 }],
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.accepted, 1);

  const { events, hit } = await waiting;
  assert.ok(hit, 'update event');
  const update = events.find((e) => e.event === 'update').data;
  assert.equal(update.by, 'writer');
  assert.equal(update.blocks[0].id, 'dk4');
  assert.equal(update.blocks[0].runs[0].text, 'Halo dari penulis');
});

test('two edits in the same paragraph merge instead of one winning', async () => {
  const base = 'Rapat dimulai pukul sembilan di ruang utama.';
  const a = await post('rapat', { id: 'a', blocks: [{ id: 'dk9', runs: [{ text: 'Rapat dimulai pukul SEPULUH di ruang utama.' }], text: 'Rapat dimulai pukul SEPULUH di ruang utama.', baseText: base, baseRev: 0, rev: 1000 }] });
  assert.equal((await a.json()).accepted, 1);

  const b = await post('rapat', { id: 'b', blocks: [{ id: 'dk9', runs: [{ text: 'Rapat dimulai pukul sembilan di ruang rapat utama.' }], text: 'Rapat dimulai pukul sembilan di ruang rapat utama.', baseText: base, baseRev: 0, rev: 2000 }] });
  const body = await b.json();
  assert.equal(body.accepted, 1);
  assert.equal(body.block.merged, true, 'merge reported');
  assert.match(body.block.text, /SEPULUH/);
  assert.match(body.block.text, /ruang rapat utama/);
});

test('a stale revision never overwrites a newer one', async () => {
  await post('versi', { id: 'a', blocks: [{ id: 'dk2', runs: [{ text: 'baru' }], rev: 5000 }] });
  const res = await post('versi', { id: 'b', blocks: [{ id: 'dk2', runs: [{ text: 'lama' }], rev: 4000 }] });
  const body = await res.json();
  assert.equal(body.accepted, 0);

  const stream = await open('versi2', 'x');
  const reader = stream.body.getReader();
  await reader.cancel();
});

test('bad payloads are rejected', async () => {
  assert.equal((await post('x', { blocks: [] })).status, 400);
  assert.equal((await post('x', { id: 'a' })).status, 400);
  assert.equal((await post('x', { id: 'a', blocks: 'nope' })).status, 400);
});
