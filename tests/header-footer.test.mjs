import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(import.meta.dirname, '..');
const BLOCKS = (await import(path.join(ROOT, 'server', 'blocks.js'))).default;
const DK = BLOCKS.DK;

test('header/footer become real Word parts with a PAGE field', async () => {
  const doc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(path.join(ROOT, 'demo', 'sample.docx'))));
  DK.docx.setHeaderFooter(doc, 'header', 'HEADER-UJI');
  DK.docx.setHeaderFooter(doc, 'footer', 'FOOTER-UJI', { pageNumber: true });
  const bytes = await DK.docx.serializeDocx(doc);
  const zip = await DK.zip.readZip(new Uint8Array(bytes));

  assert.ok(zip.has('word/header1.xml'));
  assert.ok(zip.has('word/footer1.xml'));
  const rels = new TextDecoder().decode(zip.get('word/_rels/document.xml.rels').data);
  assert.match(rels, /relationships\/header/);
  const docXml = new TextDecoder().decode(zip.get('word/document.xml').data);
  assert.match(docXml, /<w:headerReference/);
  assert.match(docXml, /<w:footerReference/);

  const back = await DK.docx.parseDocx(new Uint8Array(bytes));
  assert.equal(back.headers.length, 1);
  assert.equal(back.footers.length, 1);
  const headerText = back.headers[0].blocks.map((b) => b.runs.map((r) => r.text || '').join('')).join('');
  assert.equal(headerText, 'HEADER-UJI');
  const footerRuns = back.footers[0].blocks[0].runs;
  assert.ok(footerRuns.some((r) => r.instrText === ' PAGE '), 'footer carries a PAGE field');
});
