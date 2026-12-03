import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DOC = (await import(path.join(ROOT, 'lib', 'doc-text.js'))).default;
const IMPORT = (await import(path.join(ROOT, 'lib', 'import.js'))).default;

test('legacy .doc text runs are extracted in order', async () => {
  const buf = Buffer.concat([
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]),
    Buffer.from('Judul Dokumen Lama\r', 'latin1'),
    Buffer.from([0, 1, 2, 3, 4]),
    Buffer.from('Paragraf kedua dari file doc.\r', 'latin1'),
  ]);
  const paras = DOC.toParagraphs(buf);
  assert.ok(paras.some((p) => p.includes('Judul Dokumen Lama')));
  assert.ok(paras.some((p) => p.includes('Paragraf kedua')));
  assert.ok(paras.findIndex((p) => p.includes('Judul')) < paras.findIndex((p) => p.includes('Paragraf kedua')));
});

test('.doc import produces a DOCX', async () => {
  const buf = Buffer.concat([
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0]),
    Buffer.from('Surat lama dari tahun 1999.\rIsi kedua.\r', 'latin1'),
  ]);
  const out = await IMPORT.importBytes(buf, { filename: 'lama.doc' });
  assert.ok(out.docBytes.length > 1000);
  assert.equal(out.format, 'doc');
});
