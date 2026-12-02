import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4257;
const BASE = `http://127.0.0.1:${PORT}`;
let srv;

// load the engine for zip inspection
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], { stdio: 'ignore' });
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
  for (const p of ['/render', '/convert', '/batch', '/schema', '/health']) assert.ok(j.paths[p], p);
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
