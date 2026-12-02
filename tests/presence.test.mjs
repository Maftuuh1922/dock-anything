import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4274;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-presence-'));
let srv;

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], {
    stdio: 'ignore', cwd: tmp,
    env: { ...process.env, DOCK_ACCOUNTS_DB: path.join(tmp, 'accounts.db') },
  });
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start');
});
after(() => { if (srv) srv.kill(); });

/** Read SSE frames until `predicate` matches or the timeout fires. */
async function readEvents(response, predicate, ms = 4000) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + ms;
  const events = [];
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
        else if (line.startsWith('data: ')) {
          try { ev.data = JSON.parse(line.slice(6)); } catch { ev.data = line.slice(6); }
        }
      });
      if (ev.data !== null) events.push(ev);
      if (predicate(ev, events)) { try { reader.cancel(); } catch {} return { events, hit: true }; }
    }
  }
  try { reader.cancel(); } catch {}
  return { events, hit: false };
}

test('presence stream announces the subscriber', async () => {
  const r = await fetch(`${BASE}/api/v1/presence/kontrak?id=p1&name=Ror`, { headers: { accept: 'text/event-stream' } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/event-stream/);
  const { events, hit } = await readEvents(r, (e) => e.event === 'presence');
  assert.ok(hit, 'presence event received');
  const snap = events.find((e) => e.event === 'presence').data;
  assert.equal(snap.doc, 'kontrak');
  assert.ok(snap.people.some((p) => p.id === 'p1' && p.name === 'Ror'));
});

test('a cursor update reaches subscribers', async () => {
  const r = await fetch(`${BASE}/api/v1/presence/laporan?id=agent&name=Agent`, { headers: { accept: 'text/event-stream' } });
  const readerDone = readEvents(r, (e) => e.event === 'cursor');

  const upd = await fetch(`${BASE}/api/v1/presence/laporan`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'p2', name: 'Penulis', cursor: { blockId: 'dk4', offset: 7 } }),
  });
  assert.equal(upd.status, 200);
  const body = await upd.json();
  assert.equal(body.presence.color.length, 7);

  const { events, hit } = await readerDone;
  assert.ok(hit, 'cursor event received');
  const cursor = events.filter((e) => e.event === 'cursor').pop().data;
  assert.equal(cursor.id, 'p2');
  assert.deepEqual(cursor.cursor, { blockId: 'dk4', offset: 7 });
});

test('presence update needs an id', async () => {
  const r = await fetch(BASE + '/api/v1/presence/x', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x' }),
  });
  assert.equal(r.status, 400);
});
