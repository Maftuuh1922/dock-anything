import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import blocks from '../server/blocks.js';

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
    try {
      const r = await fetch(BASE + '/api/v1/health');
      if (r.ok) {
        // Fixtures for the import tests below (ordering-dependent tests
        // are fragile — build them in setup, not in a placeholder test).
        await buildImportFixtures();
        return;
      }
    } catch {}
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
  for (const f of ['docx', 'html', 'md', 'json']) assert.ok(j.formats.includes(f), f);
  assert.ok(j.chrome, 'chrome path reported for pdf');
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

test('generated docx ships styles and relationship parts', async () => {
  const r = await fetch(BASE + '/api/v1/render?format=docx', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(SPEC),
  });
  const entries = await DK.zip.readZip(new Uint8Array(await r.arrayBuffer()));
  assert.ok(entries.has('word/styles.xml'), 'styles.xml present');
  assert.ok(entries.has('word/_rels/document.xml.rels'), 'document rels present');
  assert.ok(entries.has('word/numbering.xml'), 'numbering part present for lists');
  const styles = new TextDecoder().decode(entries.get('word/styles.xml').data);
  assert.match(styles, /w:styleId="Heading1"/);
  assert.match(styles, /w:styleId="Title"/);
  const rels = new TextDecoder().decode(entries.get('word/_rels/document.xml.rels').data);
  assert.match(rels, /Target="styles.xml"/);
  const ct = new TextDecoder().decode(entries.get('[Content_Types].xml').data);
  assert.match(ct, /word\/styles\.xml/);
});

test('render pdf through the local browser', async () => {
  const r = await fetch(BASE + '/api/v1/render?format=pdf', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(SPEC),
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/pdf/);
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.equal(bytes.slice(0, 4).toString(), '%PDF');
  assert.ok(bytes.length > 5000, 'pdf has content: ' + bytes.length);
});

test('render png through the local browser', async () => {
  const r = await fetch(BASE + '/api/v1/render?format=png', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(SPEC),
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /image\/png/);
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
  assert.ok(bytes.length > 4000, 'png has content: ' + bytes.length);
});

test('render svg keeps text as text', async () => {
  const r = await fetch(BASE + '/api/v1/render?format=svg', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(SPEC),
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /image\/svg\+xml/);
  const svg = await r.text();
  assert.match(svg, /^<\?xml/);
  assert.match(svg, /<foreignObject/);
  assert.match(svg, /Faktur Uji/);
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

// Regression (ticket #21): a table spec with "headers" (plural) fails
// loudly with a hint, never silently renders an empty header row.
// (422: the render handler's status for an unprocessable spec.)
test('render rejects a table spec that uses "headers" instead of "header"', async () => {
  const r = await fetch(BASE + '/api/v1/render', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'T',
      blocks: [{ type: 'table', headers: ['A'], rows: [['1']] }],
    }),
  });
  assert.equal(r.status, 422);
  assert.match((await r.json()).error, /did you mean "header"/);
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

/* ------------------------------------------------------------------ */
/* bind/refresh endpoints (Fase 3, ticket #8): same bind + refresh     */
/* as the CLI, over HTTP. The target is index-based — {block_index}    */
/* (+row/col for a cell) — because block ids are not persisted in the  */
/* .docx and a long-lived server assigns fresh ids on every parse, so  */
/* a REST client cannot address a block by id. Indices are stable      */
/* across parses: the client knows them from the spec it rendered.     */
/* ------------------------------------------------------------------ */

const FAKTUR_SPEC = {
  title: 'Faktur',
  blocks: [
    { type: 'paragraph', text: 'Belum terisi' },
    { type: 'table', header: ['Item', 'Jumlah'], rows: [['Jasa desain', '100000'], ['Total', '100000']] },
  ],
};
fs.writeFileSync(path.join(tmp, 'data.json'), JSON.stringify({ harga: 100000, total: 100000 }, null, 2));
fs.writeFileSync(path.join(tmp, 'data.csv'), 'Item,Harga\n"Jasa, desain",75000\nKonsultasi,50000\n');

const bindPost = (body) => fetch(BASE + '/api/v1/bind', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const refreshPost = (body) => fetch(BASE + '/api/v1/refresh', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(tmp, f))).digest('hex');
const parseTmp = async (f) => DK.docx.parseDocx(new Uint8Array(fs.readFileSync(path.join(tmp, f))));
const docTextOf = async (f) => DK.ops.docText(await parseTmp(f));
const bindingsOf = async (f) => {
  const entries = await DK.zip.readZip(new Uint8Array(fs.readFileSync(path.join(tmp, f))));
  const part = entries.get('dock/bindings.json');
  assert.ok(part, `${f} must carry a dock/bindings.json part`);
  return JSON.parse(new TextDecoder().decode(part.data));
};
const makeBindDoc = async (name) => {
  const r = await fetch(BASE + '/api/v1/render?format=docx', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(FAKTUR_SPEC),
  });
  assert.equal(r.status, 200);
  fs.writeFileSync(path.join(tmp, name), Buffer.from(await r.arrayBuffer()));
  const doc = await parseTmp(name);
  const paraIdx = doc.blocks.findIndex((b) => b.type === 'paragraph'
    && DK.ops.paragraphText(b) === 'Belum terisi');
  const tableIdx = doc.blocks.findIndex((b) => b.type === 'table');
  assert.ok(paraIdx >= 0 && tableIdx >= 0, 'bindable blocks must exist');
  return { file: name, paraIdx, tableIdx };
};

test('openapi lists the bind and refresh endpoints', async () => {
  const j = await (await fetch(BASE + '/api/v1/openapi.json')).json();
  assert.ok(j.paths['/bind'], '/bind');
  assert.ok(j.paths['/refresh'], '/refresh');
  assert.ok(j.paths['/bind'].post.requestBody, 'bind has a request body');
});

test('api index lists the bind and refresh endpoints', async () => {
  const j = await (await fetch(BASE + '/api/v1')).json();
  assert.ok(j.endpoints.includes('POST /api/v1/bind'), JSON.stringify(j.endpoints));
  assert.ok(j.endpoints.includes('POST /api/v1/refresh'), JSON.stringify(j.endpoints));
});

test('bind endpoint binds a paragraph to JSON and returns the document', async () => {
  const { file, paraIdx } = await makeBindDoc('bind.docx');
  const r = await bindPost({
    file, target: { block_index: paraIdx },
    source: { kind: 'json', ref: 'data.json', path: 'harga' },
  });
  assert.equal(r.status, 200, r.status === 200 ? '' : (await r.clone().text()).slice(0, 300));
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.value, '100000');
  assert.equal(j.file, file);
  assert.ok(j.bytes > 1000);
  assert.equal(j.binding.source.kind, 'json');
  assert.equal(j.binding.source.ref, 'data.json');
  assert.equal(j.binding.lastValue, '100000');
  assert.equal(j.binding.target.kind, 'paragraph');
  // The document rides along as base64, like POST /api/v1/goal.
  assert.ok(typeof j.docx_base64 === 'string' && j.docx_base64.length > 100);
  const doc = await DK.docx.parseDocx(new Uint8Array(Buffer.from(j.docx_base64, 'base64')));
  const text = DK.ops.docText(doc);
  assert.match(text, /100000/);
  assert.doesNotMatch(text, /Belum terisi/);
  // And the file on disk carries the binding store.
  const store = await bindingsOf(file);
  assert.equal(store.version, 1);
  assert.equal(store.bindings.length, 1);
  assert.match(await docTextOf(file), /100000/);
});

test('bind endpoint binds a table cell to CSV (quoted comma parses)', async () => {
  const { file, tableIdx } = await makeBindDoc('bind-csv.docx');
  const r = await bindPost({
    file, target: { block_index: tableIdx, row: 1, col: 1 },
    source: { kind: 'csv', ref: 'data.csv', row: 0, column: 'Harga' },
  });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.value, '75000');
  assert.equal(j.binding.target.kind, 'cell');
  assert.equal(j.binding.target.row, 1);
  assert.equal(j.binding.target.col, 1);
  const md = blocks.toMarkdown(await parseTmp(file));
  assert.match(md, /\| Jasa desain \| 75000 \|/);
});

test('refresh endpoint updates all bindings and re-verifies PASS', async () => {
  const { file, paraIdx, tableIdx } = await makeBindDoc('refresh.docx');
  assert.equal((await bindPost({
    file, target: { block_index: paraIdx },
    source: { kind: 'json', ref: 'data.json', path: 'harga' },
  })).status, 200);
  assert.equal((await bindPost({
    file, target: { block_index: tableIdx, row: 1, col: 1 },
    source: { kind: 'json', ref: 'data.json', path: 'harga' },
  })).status, 200);
  assert.equal((await bindPost({
    file, target: { block_index: tableIdx, row: 2, col: 1 },
    source: { kind: 'json', ref: 'data.json', path: 'total' },
  })).status, 200);
  // One changed number in the source (harga and total move together).
  fs.writeFileSync(path.join(tmp, 'data.json'), JSON.stringify({ harga: 250000, total: 250000 }, null, 2));
  const r = await refreshPost({ file });
  assert.equal(r.status, 200, r.status === 200 ? '' : (await r.clone().text()).slice(0, 300));
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.verify.ok, true);
  assert.equal(j.updated.length, 3);
  assert.ok(j.updated.every((u) => u.newValue === '250000'));
  assert.equal(j.updated.filter((u) => u.changed).length, 3);
  assert.ok(j.bytes > 1000);
  // One model, many renderings: the refreshed document renders to DOCX,
  // HTML, and Markdown from the same bound model — never three copies.
  const refreshed = await parseTmp(file);
  assert.match(DK.ops.docText(refreshed), /250000/);
  assert.match(blocks.toHtml(refreshed, { isDoc: true }), /250000/);
  const md = blocks.toMarkdown(refreshed);
  assert.match(md, /\| Jasa desain \| 250000 \|/);
  assert.match(md, /\| Total \| 250000 \|/);
  assert.ok(typeof j.docx_base64 === 'string' && j.docx_base64.length > 100);
  const fromB64 = await DK.docx.parseDocx(new Uint8Array(Buffer.from(j.docx_base64, 'base64')));
  assert.match(DK.ops.docText(fromB64), /250000/);
});

test('refresh endpoint that fails re-verification is a 422 and writes nothing', async () => {
  // refresh.docx is still bound from the previous test; only the row
  // amount changes now, so the total row no longer equals the row sum.
  fs.writeFileSync(path.join(tmp, 'data.json'), JSON.stringify({ harga: 300000, total: 250000 }, null, 2));
  const before = sha('refresh.docx');
  const r = await refreshPost({ file: 'refresh.docx' });
  assert.equal(r.status, 422);
  const j = await r.json();
  assert.equal(j.ok, false);
  assert.equal(j.verify.ok, false);
  const failing = (j.verify.checks || []).find((c) => c.name === 'table totals match row sums');
  assert.ok(failing, 'the totals check must be in the report');
  assert.equal(failing.ok, false);
  assert.ok(Array.isArray(failing.evidence.blocks) && failing.evidence.blocks.length >= 1,
    'a FAIL names the exact block to fix');
  assert.equal(sha('refresh.docx'), before, 'a failed refresh must not write the document');
  assert.doesNotMatch(await docTextOf('refresh.docx'), /300000/);
  assert.equal(j.docx_base64, undefined, 'no document rides along when nothing was written');
});

test('refresh endpoint with an orphaned binding is a 422 and writes nothing', async () => {
  const { file, paraIdx } = await makeBindDoc('orphan.docx');
  assert.equal((await bindPost({
    file, target: { block_index: paraIdx },
    source: { kind: 'json', ref: 'data.json', path: 'harga' },
  })).status, 200);
  // Delete the bound paragraph out from under the binding, in-process.
  const doc = await parseTmp(file);
  const para = doc.blocks[paraIdx];
  DK.ops.deleteBlock(doc, para.id);
  fs.writeFileSync(path.join(tmp, file), Buffer.from(await DK.docx.serializeDocx(doc)));
  const before = sha(file);
  const r = await refreshPost({ file });
  assert.equal(r.status, 422);
  const j = await r.json();
  assert.equal(j.ok, false);
  assert.equal(j.errors.length, 1);
  assert.match(j.errors[0].error, /target tidak ditemukan|binding/i);
  assert.equal(sha(file), before, 'an orphaned binding must not write the document');
});

test('bind endpoint to a missing source is a 422 and writes nothing', async () => {
  const { file, paraIdx } = await makeBindDoc('missing.docx');
  const before = sha(file);
  const r = await bindPost({
    file, target: { block_index: paraIdx },
    source: { kind: 'json', ref: 'tidak-ada.json', path: 'harga' },
  });
  assert.equal(r.status, 422);
  assert.match((await r.json()).error, /tidak-ada\.json/);
  assert.equal(sha(file), before, 'a failed bind must not write the document');
});

test('bind and refresh endpoints validate input and confinement', async () => {
  const { file, paraIdx } = await makeBindDoc('validate.docx');
  const badKind = await bindPost({
    file, target: { block_index: paraIdx },
    source: { kind: 'xml', ref: 'data.json' },
  });
  assert.equal(badKind.status, 400);
  assert.match((await badKind.json()).error, /unknown source kind/);
  const noTarget = await bindPost({ file, source: { kind: 'json', ref: 'data.json', path: 'harga' } });
  assert.equal(noTarget.status, 400);
  assert.match((await noTarget.json()).error, /target is required/);
  const noSource = await bindPost({ file, target: { block_index: paraIdx } });
  assert.equal(noSource.status, 400);
  assert.match((await noSource.json()).error, /source is required/);
  const badIndex = await bindPost({
    file, target: { block_index: 99 },
    source: { kind: 'json', ref: 'data.json', path: 'harga' },
  });
  assert.equal(badIndex.status, 422);
  assert.match((await badIndex.json()).error, /tidak ditemukan|tidak ada/i);
  const missingFile = await bindPost({
    file: 'tidak-ada.docx', target: { block_index: 0 },
    source: { kind: 'json', ref: 'data.json', path: 'harga' },
  });
  assert.equal(missingFile.status, 404);
  const escape = await bindPost({
    file: '../escape.docx', target: { block_index: 0 },
    source: { kind: 'json', ref: 'data.json', path: 'harga' },
  });
  assert.equal(escape.status, 400);
  assert.match((await escape.json()).error, /escapes/);
  assert.ok(!fs.existsSync(path.join(tmp, '..', 'escape.docx')));
  const refreshMissing = await refreshPost({ file: 'tidak-ada.docx' });
  assert.equal(refreshMissing.status, 404);
  const refreshEscape = await refreshPost({ file: '../escape.docx' });
  assert.equal(refreshEscape.status, 400);
  assert.match((await refreshEscape.json()).error, /escapes/);
});

test('refresh endpoint with no bindings is a 200 no-op', async () => {
  const { file } = await makeBindDoc('nobind.docx');
  const r = await refreshPost({ file });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.bindings, 0);
  assert.deepEqual(j.updated, []);
});

// --- POST /api/v1/import (universal import over HTTP) ------------------------
// The file arrives as raw bytes; the format is sniffed from magic bytes,
// or taken from ?from= / ?filename=. The same lib/import.js pipeline as
// the CLI runs: convert (LibreOffice when needed) → verify gate → docx.
// Success is the .docx itself, with the import report in X-Dock-* headers.

const IMPORT_MD = [
  '# Laporan Uji',
  '',
  '## Ringkasan',
  '',
  'Paragraf isi untuk import REST.',
  '',
  '- Satu',
  '- Dua',
  '',
  '| Barang | Banyak |',
  '| --- | --- |',
  '| Kopi | 3 |',
  '| Roti | 2 |',
  '',
].join('\n');

const IMPORT_BAD_MD = [
  '# Laporan Rusak',
  '',
  '| Barang | Banyak |',
  '| --- | --- |',
  '| Kopi | |',
  '',
].join('\n');

let importPdfBytes = null;
let importHasConverter = false;

async function buildImportFixtures() {
  const { spawnSync } = await import('node:child_process');
  const { findRenderer } = await import('../lib/pdf.js');
  const renderer = findRenderer();
  if (!renderer) return;
  const docxBytes = await blocks.toDocx({
    title: 'Laporan Uji Import',
    blocks: [
      { type: 'heading', level: 1, text: 'Ringkasan' },
      { type: 'paragraph', text: 'Dokumen ini dibuat untuk menguji import REST.' },
      { type: 'heading', level: 2, text: 'Daftar' },
      { type: 'list', items: ['Satu', 'Dua', 'Tiga'] },
      { type: 'heading', level: 2, text: 'Tabel' },
      { type: 'table', header: ['Barang', 'Banyak'], rows: [['Kopi', '3'], ['Roti', '2']] },
      { type: 'paragraph', text: 'Penutup yang rapi.' },
    ],
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-api-import-'));
  const src = path.join(dir, 'clean.docx');
  fs.writeFileSync(src, Buffer.from(docxBytes));
  const res = spawnSync(renderer.command, [
    '-env:UserInstallation=file://' + path.join(dir, 'profile'),
    '--headless', '--convert-to', 'pdf', '--outdir', dir, src,
  ], { encoding: 'utf8', timeout: 120000 });
  if (res.status === 0 && fs.existsSync(path.join(dir, 'clean.pdf'))) {
    importPdfBytes = fs.readFileSync(path.join(dir, 'clean.pdf'));
    importHasConverter = true;
  }
}

test('openapi and index list POST /api/v1/import', async () => {
  const j = await (await fetch(BASE + '/api/v1/openapi.json')).json();
  assert.ok(j.paths['/import'], 'openapi must list /import');
  assert.equal(j.paths['/import'].post.operationId, 'importDocument');
  const idx = await (await fetch(BASE + '/api/v1')).json();
  assert.ok(idx.endpoints.includes('POST /api/v1/import'), JSON.stringify(idx.endpoints));
});

test('import: md body becomes a verified docx', async () => {
  const r = await fetch(BASE + '/api/v1/import?filename=doc.md', {
    method: 'POST', headers: { 'content-type': 'text/markdown' }, body: IMPORT_MD,
  });
  if (r.status !== 200) assert.fail(`import md: HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  assert.match(r.headers.get('content-type'), /wordprocessingml/);
  assert.equal(r.headers.get('x-dock-verify'), 'PASS');
  assert.equal(r.headers.get('x-dock-import-format'), 'md');
  const bytes = new Uint8Array(await r.arrayBuffer());
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  const doc = await DK.docx.parseDocx(bytes);
  const text = DK.ops.docText(doc);
  assert.match(text, /Ringkasan/);
  assert.match(text, /Kopi/);
  const structure = JSON.parse(r.headers.get('x-dock-structure'));
  assert.equal(structure.tables, 1);
  assert.equal(structure.lists, 1);
});

test('import: unknown format is a 400 that lists the supported formats', async () => {
  const r = await fetch(BASE + '/api/v1/import?filename=foto.xyz', {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: 'not a document',
  });
  assert.equal(r.status, 400);
  const j = await r.json();
  assert.equal(j.ok, false);
  assert.match(j.error, /unsupported import format/i);
  assert.match(j.error, /pdf/i);
});

test('import: empty body is a 400', async () => {
  const r = await fetch(BASE + '/api/v1/import', { method: 'POST', body: '' });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).ok, false);
});

test('import: verify FAIL is a 422 with the report, no docx', async () => {
  const r = await fetch(BASE + '/api/v1/import?filename=bad.md', {
    method: 'POST', headers: { 'content-type': 'text/markdown' }, body: IMPORT_BAD_MD,
  });
  assert.equal(r.status, 422);
  const j = await r.json();
  assert.equal(j.ok, false);
  assert.equal(j.code, 'VERIFY_FAILED');
  assert.equal(j.verify.ok, false);
  assert.ok(j.verify.checks.some((c) => c.ok === false && /empty/i.test(c.name)));
});

test('import: pdf body becomes a verified docx with the text preserved', async (t) => {
  if (!importHasConverter) {
    t.skip('no converter installed (install LibreOffice to run this test)');
    return;
  }
  const r = await fetch(BASE + '/api/v1/import?filename=clean.pdf', {
    method: 'POST', headers: { 'content-type': 'application/pdf' }, body: importPdfBytes,
  });
  if (r.status !== 200) assert.fail(`import pdf: HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  assert.equal(r.headers.get('x-dock-verify'), 'PASS');
  assert.equal(r.headers.get('x-dock-import-format'), 'pdf');
  assert.equal(r.headers.get('x-dock-import-via'), 'libreoffice');
  const bytes = new Uint8Array(await r.arrayBuffer());
  const doc = await DK.docx.parseDocx(bytes);
  const text = DK.ops.docText(doc);
  for (const s of ['Ringkasan', 'Satu', 'Kopi', 'Penutup yang rapi']) {
    assert.match(text, new RegExp(s), `imported PDF must keep ${JSON.stringify(s)}`);
  }
});

test('import: pdf without a converter is a 501 naming LibreOffice', async (t) => {
  if (!importHasConverter) {
    t.skip('no converter installed (install LibreOffice to run this test)');
    return;
  }
  // A second server whose environment points the renderer at nothing.
  const port2 = PORT + 1;
  const env2 = { ...cleanEnv, DOCK_PDF_RENDERER: path.join(tmp, 'no-such-soffice') };
  const srv2 = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(port2)],
    { stdio: 'ignore', cwd: tmp, env: env2 });
  try {
    for (let i = 0; i < 60; i++) {
      try { const hr = await fetch(`http://127.0.0.1:${port2}/api/v1/health`); if (hr.ok) break; } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    const r = await fetch(`http://127.0.0.1:${port2}/api/v1/import?filename=clean.pdf`, {
      method: 'POST', headers: { 'content-type': 'application/pdf' }, body: importPdfBytes,
    });
    assert.equal(r.status, 501);
    const j = await r.json();
    assert.equal(j.ok, false);
    assert.equal(j.code, 'CONVERTER_MISSING');
    assert.match(j.error, /LibreOffice/);
  } finally {
    srv2.kill();
  }
});
