import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const IMPORT = (await import(path.join(ROOT, 'lib', 'import.js'))).default;
const BLOCKS = (await import(path.join(ROOT, 'server', 'blocks.js'))).default;
const DK = BLOCKS.DK;

async function textOf(docBytes) {
  const doc = await DK.docx.parseDocx(new Uint8Array(docBytes));
  return DK.ops.docText(doc);
}

test('ODT content becomes blocks in document order', async () => {
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
 xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
 xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
 <office:body><office:text>
  <text:h text:outline-level="1">Judul ODT</text:h>
  <text:p>Paragraf pertama dari ODT.</text:p>
  <text:p>Paragraf kedua tetap di bawahnya.</text:p>
  <table:table>
    <table:table-row><table:table-cell><text:p>A1</text:p></table:table-cell><table:table-cell><text:p>B1</text:p></table:table-cell></table:table-row>
    <table:table-row><table:table-cell><text:p>A2</text:p></table:table-cell><table:table-cell><text:p>B2</text:p></table:table-cell></table:table-row>
  </table:table>
 </office:text></office:body>
</office:document-content>`;
  const zip = await DK.zip.writeZip(new Map([
    ['mimetype', new TextEncoder().encode('application/vnd.oasis.opendocument.text')],
    ['content.xml', new TextEncoder().encode(content)],
  ]));
  const out = await IMPORT.importBytes(Buffer.from(zip), { filename: 'contoh.odt' });
  const text = await textOf(out.docBytes);
  assert.match(text, /Judul ODT/);
  assert.match(text, /Paragraf pertama dari ODT/);
  assert.ok(text.indexOf('Paragraf pertama') < text.indexOf('Paragraf kedua'), 'order kept');
  assert.match(text, /A1/);
  assert.match(text, /B2/);
});

test('RTF paragraphs decode escapes and keep order', async () => {
  const rtf = String.raw`{\rtf1\ansi\deff0 {\fonttbl {\f0 Times;}}
\pard Ini paragraf RTF pertama.\par
Kedua dengan \'e9 accent dan \u8364?euro.\par}`;
  const out = await IMPORT.importBytes(Buffer.from(rtf, 'latin1'), { filename: 'surat.rtf' });
  const text = await textOf(out.docBytes);
  assert.match(text, /Ini paragraf RTF pertama/);
  assert.match(text, /Kedua dengan é accent/);
  assert.ok(text.indexOf('pertama') < text.indexOf('Kedua'));
});
