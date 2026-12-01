import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4257;
const BASE = `http://127.0.0.1:${PORT}`;
let srv;

// Goal files land in the server's working directory: a fresh temp dir,
// never the repo. Provider keys are stripped so the goal loop runs the
// deterministic local brain.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-api-'));
const cleanEnv = { ...process.env };
delete cleanEnv.DOCK_AI_API_KEY;
delete cleanEnv.DOCK_AI_BASE_URL;
delete cleanEnv.DOCK_AI_MODEL;

// load the engine for zip inspection
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)],
    { stdio: 'ignore', cwd: tmp, env: cleanEnv });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start');
});

after(() => { if (srv) srv.kill(); });

const SPEC = {
  title: 'Faktur Uji',
  blocks: [
    { type: 'heading', level: 1, text: 'Ringkasan' },
    { type: 'paragraph', text: 'Halo dari API.' },
    { type: 'table', header: ['Item', 'Qty'], rows: [['Kopi', '3'], ['Roti', '2']] },
    { type: 'list', items: ['satu', 'dua'] },
  ],
};

test('health reports the engine', async () => {
  const r = await fetch(BASE + '/api/v1/health');
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.dependencies, 0);
  assert.deepEqual(j.formats, ['docx', 'html', 'md', 'json']);
});

test('schema describes the block spec', async () => {
  const j = await (await fetch(BASE + '/api/v1/schema')).json();
  assert.equal(j.type, 'object');
  assert.ok(Array.isArray(j.properties.blocks.items.oneOf));
});

test('openapi lists every endpoint', async () => {
  const j = await (await fetch(BASE + '/api/v1/openapi.json')).json();
  assert.equal(j.openapi, '3.1.0');
  for (const p of ['/render', '/convert', '/batch', '/schema', '/health', '/goal']) assert.ok(j.paths[p], p);
});

test('api index lists the goal endpoint', async () => {
  const j = await (await fetch(BASE + '/api/v1')).json();
  assert.ok(j.endpoints.includes('POST /api/v1/goal'), JSON.stringify(j.endpoints));
});

test('render docx produces a real OOXML package', async () => {
  const r = await fetch(BASE + '/api/v1/render?format=docx', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(SPEC),
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /wordprocessingml/);
  const bytes = new Uint8Array(await r.arrayBuffer());
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  const doc = await DK.docx.parseDocx(bytes);
  const text = DK.ops.docText(doc);
  assert.match(text, /Faktur Uji/);
  assert.match(text, /Kopi/);
});

test('render markdown and html', async () => {
  const md = await (await fetch(BASE + '/api/v1/render?format=md', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(SPEC),
  })).text();
  assert.match(md, /^# Faktur Uji/m);
  assert.match(md, /^## Ringkasan/m);
  assert.match(md, /\| Item \| Qty \|/);

  const html = await (await fetch(BASE + '/api/v1/render?format=html', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(SPEC),
  })).text();
  assert.match(html, /<h1[^>]*>Faktur Uji<\/h1>/);
  assert.match(html, /<table/);
});

test('render rejects a bad spec', async () => {
  const r = await fetch(BASE + '/api/v1/render', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nope: true }),
  });
  assert.equal(r.status, 400);
});

test('convert markdown to docx', async () => {
  const md = '# Laporan\n\n## Bagian\n\nIsi paragraf.\n\n- satu\n- dua\n';
  const r = await fetch(BASE + '/api/v1/convert?from=md&to=docx', {
    method: 'POST', headers: { 'content-type': 'text/plain' }, body: md,
  });
  assert.equal(r.status, 200);
  const doc = await DK.docx.parseDocx(new Uint8Array(await r.arrayBuffer()));
  const text = DK.ops.docText(doc);
  assert.match(text, /Laporan/);
  assert.match(text, /satu/);
});

test('convert csv to markdown keeps the table', async () => {
  const csv = 'Nama,Qty\nKopi,3\nRoti,2\n';
  const out = await (await fetch(BASE + '/api/v1/convert?from=csv&to=md', {
    method: 'POST', headers: { 'content-type': 'text/csv' }, body: csv,
  })).text();
  assert.match(out, /\| Nama \| Qty \|/);
  assert.match(out, /\| Kopi \| 3 \|/);
});

test('batch returns a zip with every document', async () => {
  const r = await fetch(BASE + '/api/v1/batch', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ format: 'md', documents: [
      { name: 'a', spec: { title: 'A', blocks: [{ type: 'paragraph', text: 'x' }] } },
      { name: 'b', spec: { title: 'B', blocks: [{ type: 'paragraph', text: 'y' }] } },
    ] }),
  });
  assert.equal(r.status, 200);
  const entries = await DK.zip.readZip(new Uint8Array(await r.arrayBuffer()));
  assert.equal(entries.size, 2);
  assert.ok(entries.has('a.md') && entries.has('b.md'));
});

test('templates list and render', async () => {
  const j = await (await fetch(BASE + '/api/v1/templates')).json();
  assert.equal(j.templates.length, 8);
  const ids = j.templates.map((t) => t.id);
  for (const id of ['invoice', 'surat', 'laporan', 'cv', 'proposal', 'notulen', 'kontrak', 'sop']) assert.ok(ids.includes(id), id);

  const r = await fetch(BASE + '/api/v1/templates/invoice?format=docx', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client: 'PT Senja' }),
  });
  assert.equal(r.status, 200);
  const doc = await DK.docx.parseDocx(new Uint8Array(await r.arrayBuffer()));
  const text = DK.ops.docText(doc);
  assert.match(text, /FAKTUR/);
  assert.match(text, /PT Senja/);
});

test('prompt pack is served over HTTP', async () => {
  const list = await (await fetch(BASE + '/api/v1/prompts')).json();
  const names = list.prompts.map((p) => p.name);
  for (const n of ['system.md', 'agents.md', 'skill.md', 'tasks.md', 'platforms.md']) assert.ok(names.includes(n), n);
  const sys = await (await fetch(BASE + '/api/v1/prompts/system.md')).text();
  assert.match(sys, /You are \*\*DockAnything\*\*/);
  assert.match(sys, /dock_generate/);
  const missing = await fetch(BASE + '/api/v1/prompts/nope.md');
  assert.equal(missing.status, 404);
});

test('unknown API route is a JSON 404', async () => {
  const r = await fetch(BASE + '/api/v1/nope');
  assert.equal(r.status, 404);
  assert.equal((await r.json()).ok, false);
});

/* ------------------------------------------------------------------ */
/* goal endpoint (Fase 1, ticket #4): same loop, same report as CLI    */
/* ------------------------------------------------------------------ */

const goalPost = (body) => fetch(BASE + '/api/v1/goal', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('goal endpoint runs the loop and returns the same report shape as the CLI', async () => {
  const r = await goalPost({ goal: 'buatkan faktur untuk PT Senja, jatuh tempo 14 hari', file: 'goal-faktur.docx' });
  assert.equal(r.status, 200, r.status === 200 ? '' : (await r.clone().text()).slice(0, 300));
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.goal, 'buatkan faktur untuk PT Senja, jatuh tempo 14 hari');
  assert.equal(j.kind, 'invoice');
  assert.equal(j.stopped, 'pass');
  assert.equal(j.attempts, 1);
  assert.equal(j.maxIterations, 3);
  assert.equal(j.iterations.length, 1);
  assert.equal(j.iterations[0].action, 'generate');
  assert.equal(j.iterations[0].verify.ok, true);
  assert.deepEqual(j.placeholders, []);
  assert.ok(j.decisions.length >= 1, 'a passing goal still names human decisions');
  assert.ok(j.assumptions.length >= 1, 'template defaults must be named, not hidden');
  assert.equal(j.spec.goal, j.goal, 'the final spec carries the goal field');
  assert.equal(j.file, 'goal-faktur.docx');
  assert.ok(j.bytes > 1000);
  // The document itself rides along as base64, like POST /api/v1/chat.
  assert.ok(typeof j.docx_base64 === 'string' && j.docx_base64.length > 100);
  const doc = await DK.docx.parseDocx(new Uint8Array(Buffer.from(j.docx_base64, 'base64')));
  const text = DK.ops.docText(doc);
  assert.match(text, /PT Senja/);
  assert.match(text, /Jatuh tempo:/);
  assert.doesNotMatch(text, /___/);
  // And the file was written where the caller asked.
  assert.ok(fs.existsSync(path.join(tmp, 'goal-faktur.docx')));
});

test('goal endpoint stops at the iteration limit and names the placeholder', async () => {
  const r = await goalPost({
    goal: 'buatkan kontrak kerja sama dengan PT Senja',
    file: 'goal-kontrak.docx', max_iterations: 1,
  });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, false);
  assert.equal(j.stopped, 'limit');
  assert.equal(j.attempts, 1);
  assert.equal(j.maxIterations, 1);
  assert.equal(j.placeholders.length, 1);
  assert.match(j.placeholders[0].context, /berkedudukan di/);
  assert.match(j.placeholders[0].decision, /alamat/i);
  assert.ok(j.decisions.some((d) => /alamat/i.test(d)));
  // Best-effort document still returned, even though verify FAILed.
  assert.ok(j.docx_base64);
  const doc = await DK.docx.parseDocx(new Uint8Array(Buffer.from(j.docx_base64, 'base64')));
  assert.match(DK.ops.docText(doc), /PT Senja/);
  assert.ok(fs.existsSync(path.join(tmp, 'goal-kontrak.docx')));
});

test('goal endpoint with no model is a 422 and writes no file', async () => {
  const r = await goalPost({ goal: 'buatkan analisis pasar kopi arabika 2027', file: 'goal-analisis.docx' });
  assert.equal(r.status, 422);
  const j = await r.json();
  assert.equal(j.ok, false);
  assert.match(j.error, /tidak ada model|tidak ada provider/i);
  assert.ok(!fs.existsSync(path.join(tmp, 'goal-analisis.docx')));
});

test('goal endpoint requires a goal and rejects an escaping file', async () => {
  const noGoal = await goalPost({});
  assert.equal(noGoal.status, 400);
  assert.match((await noGoal.json()).error, /goal is required/);
  const escape = await goalPost({
    goal: 'buatkan faktur untuk PT Senja, jatuh tempo 14 hari',
    file: '../escape.docx',
  });
  assert.equal(escape.status, 400);
  assert.match((await escape.json()).error, /escapes/);
  assert.ok(!fs.existsSync(path.join(tmp, '..', 'escape.docx')));
});
