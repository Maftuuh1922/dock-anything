#!/usr/bin/env node
/*
 * Browser renderer for PDF export: DOCX -> block model -> HTML -> PDF.
 *
 * Runs as a child process so lib/pdf.js can keep its synchronous exportPdf()
 * contract while Playwright's async API does the printing. Only used when
 * LibreOffice/soffice is unavailable and the caller did not pin a renderer.
 *
 *   node lib/pdf-browser.js <in.docx> <out.pdf>
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const [, , inFile, outFile] = process.argv;
  if (!inFile || !outFile) {
    console.error('usage: node lib/pdf-browser.js <in.docx> <out.pdf>');
    process.exit(2);
  }
  const BLOCKS = require(path.join(__dirname, '..', 'server', 'blocks.js'));
  const { htmlToPdf } = require(path.join(__dirname, '..', 'server', 'pdf.js'));

  const bytes = new Uint8Array(fs.readFileSync(inFile));
  const doc = await BLOCKS.DK.docx.parseDocx(bytes);
  const html = BLOCKS.toHtml(doc, { isDoc: true, title: path.basename(inFile, path.extname(inFile)) });
  const pdf = await htmlToPdf(html);
  if (!pdf || pdf.subarray(0, 5).toString() !== '%PDF-') {
    console.error('browser renderer produced no PDF');
    process.exit(3);
  }
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, pdf);
  process.stdout.write(JSON.stringify({ bytes: pdf.length, renderer: 'chromium' }) + '\n');
}

main().catch((e) => {
  console.error(e && e.message ? e.message : String(e));
  process.exit(1);
});
