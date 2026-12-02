import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const COMPARE = (await import(path.join(ROOT, 'lib', 'compare.js'))).default;
const BLOCKS = (await import(path.join(ROOT, 'server', 'blocks.js'))).default;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-cmp-'));

async function writeDoc(name, spec) {
  const bytes = await BLOCKS.toDocx(spec);
  const file = path.join(tmp, name);
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

const base = {
  title: 'Laporan',
  blocks: [
    { type: 'heading', level: 1, text: 'Ringkasan' },
    { type: 'paragraph', text: 'Baris pertama.' },
    { type: 'paragraph', text: 'Baris kedua.' },
    { type: 'table', header: ['A', 'B'], rows: [['1', '2']] },
  ],
};

test('identical documents compare equal', async () => {
  const a = await writeDoc('a.docx', base);
  const b = await writeDoc('b.docx', base);
  const r = await COMPARE.compareFiles(a, b);
  assert.equal(r.equal, true);
  assert.equal(r.stats.replaced + r.stats.inserted + r.stats.deleted, 0);
  assert.equal(r.stats.unchanged, r.stats.blocksA);
});

test('a changed paragraph is reported as replace with both texts', async () => {
  const a = await writeDoc('c.docx', base);
  const changed = JSON.parse(JSON.stringify(base));
  changed.blocks[1].text = 'Baris pertama yang sudah diedit.';
  const b = await writeDoc('d.docx', changed);
  const r = await COMPARE.compareFiles(a, b);
  assert.equal(r.equal, false);
  assert.equal(r.stats.replaced, 1);
  const c = r.changes[0];
  assert.equal(c.op, 'replace');
  assert.match(c.before.text, /Baris pertama\./);
  assert.match(c.after.text, /sudah diedit/);
  assert.match(COMPARE.toText(r), /~ \[2\]/);
});

test('inserted and deleted paragraphs are counted, and tables are compared as rows', async () => {
  const a = await writeDoc('e.docx', base);
  const added = JSON.parse(JSON.stringify(base));
  added.blocks.push({ type: 'paragraph', text: 'Paragraf baru.' });
  const b = await writeDoc('f.docx', added);
  const r = await COMPARE.compareFiles(a, b);
  assert.equal(r.stats.inserted, 1, 'insert counted');
  assert.equal(r.stats.replaced, 0);

  const removed = JSON.parse(JSON.stringify(base));
  removed.blocks.splice(2, 1);                       // remove "Baris kedua."
  const c = await writeDoc('g.docx', removed);
  const r2 = await COMPARE.compareFiles(a, c);
  assert.equal(r2.stats.deleted, 1, 'delete counted');

  const tableEdit = JSON.parse(JSON.stringify(base));
  const tIdx = tableEdit.blocks.findIndex((x) => x.type === 'table');
  tableEdit.blocks[tIdx] = { type: 'table', header: ['A', 'B'], rows: [['1', '3']] };
  const d = await writeDoc('h.docx', tableEdit);
  const r3 = await COMPARE.compareFiles(a, d);
  assert.equal(r3.stats.replaced, 1, 'table row edit counted');
});

test('missing files fail loudly', async () => {
  await assert.rejects(() => COMPARE.compareFiles(path.join(tmp, 'nope.docx'), path.join(tmp, 'nope2.docx')),
    /file not found/);
});

test('POST /api/v1/compare diffs two workspace files', async (t) => {
  const PORT = 4271;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], {
    stdio: 'ignore', cwd: tmp, env: { ...process.env },
  });
  t.after(() => srv.kill());
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/v1/health`); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  await writeDoc('g.docx', base);
  const edited = JSON.parse(JSON.stringify(base));
  edited.blocks[2].text = 'Baris kedua diubah.';
  await writeDoc('h.docx', edited);

  const res = await fetch(`http://127.0.0.1:${PORT}/api/v1/compare`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ a: 'g.docx', b: 'h.docx' }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.equal, false);
  assert.equal(body.stats.replaced, 1);
});
