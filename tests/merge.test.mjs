import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const MERGE = (await import(path.join(ROOT, 'lib', 'merge.js'))).default;
const BLOCKS = (await import(path.join(ROOT, 'server', 'blocks.js'))).default;
const DK = BLOCKS.DK;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-merge-'));

const CSV = 'nama,kota\nBudi,Bandung\n"Sari, S.Pd",Jakarta\n';

test('parseCsv honours quotes and semicolons', () => {
  const rows = MERGE.parseCsv(CSV);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { nama: 'Budi', kota: 'Bandung' });
  assert.equal(rows[1].nama, 'Sari, S.Pd');
  const semi = MERGE.parseCsv('a;b\n1;2\n');
  assert.deepEqual(semi[0], { a: '1', b: '2' });
  assert.deepEqual(MERGE.parseCsv(''), []);
});

async function template() {
  const bytes = await BLOCKS.toDocx({
    title: 'Surat untuk {{nama}}',
    blocks: [{ type: 'paragraph', text: 'Halo {{nama}}, Anda di {{kota}}.' }],
  });
  const file = path.join(tmp, 'tpl.docx');
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

test('merge writes one document per row with substituted fields', async () => {
  const tpl = await template();
  const docs = await MERGE.merge(tpl, CSV, { namePattern: 'surat-{nama}.docx' });
  assert.equal(docs.length, 2);
  assert.equal(docs[0].name, 'surat-Budi.docx');
  const doc = await DK.docx.parseDocx(new Uint8Array(docs[0].bytes));
  const text = DK.ops.docText(doc);
  assert.match(text, /Halo Budi, Anda di Bandung\./);
  assert.doesNotMatch(text, /\{\{/);
  assert.equal(docs[0].bytes[0], 0x50);
});

test('mergeZip packs every document and sanitises names', async () => {
  const tpl = await template();
  const res = await MERGE.mergeZip(tpl, CSV);
  assert.equal(res.count, 2);
  assert.equal(res.zip.subarray(0, 2).toString(), 'PK');
  const entries = await DK.zip.readZip(new Uint8Array(res.zip));
  assert.equal(entries.size, 2);
  assert.ok([...entries.keys()].every((n) => n.endsWith('.docx')));
});

test('empty data fails loudly', async () => {
  const tpl = await template();
  await assert.rejects(() => MERGE.merge(tpl, 'nama\n'), /no data rows/);
});

test('POST /api/v1/merge returns a zip', async (t) => {
  const { spawn } = await import('node:child_process');
  const PORT = 4276;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], { stdio: 'ignore', cwd: tmp, env: { ...process.env } });
  t.after(() => srv.kill());
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/api/v1/health`); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  await template();
  const res = await fetch(`http://127.0.0.1:${PORT}/api/v1/merge`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ template: 'tpl.docx', csv: CSV }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-documents'), '2');
  const zip = new Uint8Array(await res.arrayBuffer());
  assert.equal(Buffer.from(zip).subarray(0, 2).toString(), 'PK');
});
