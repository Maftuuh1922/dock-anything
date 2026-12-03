import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const IMPORT = (await import(path.join(ROOT, 'lib', 'import.js'))).default;
const BLOCKS = (await import(path.join(ROOT, 'server', 'blocks.js'))).default;
const DK = BLOCKS.DK;

const TEX = String.raw`\documentclass{article}
\title{Laporan Impor}
\begin{document}
\maketitle
\section{Tujuan}
Dokumen ini diimpor dari LaTeX.
\begin{itemize}
\item Butir pertama
\item Butir kedua
\end{itemize}
\end{document}
`;

const PDF = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >> endobj
4 0 obj << /Length 120 >>
stream
BT /F1 12 Tf 72 780 Td (Judul PDF Asli) Tj 0 -20 Td (Paragraf kedua dari PDF) Tj ET
endstream
endobj
trailer << /Root 1 0 R >>
%%EOF`;

async function textOf(docBytes) {
  const doc = await DK.docx.parseDocx(new Uint8Array(docBytes));
  return DK.ops.docText(doc);
}

test('LaTeX keeps title, heading and list order', async () => {
  const out = await IMPORT.importBytes(Buffer.from(TEX), { filename: 'laporan.tex' });
  const text = await textOf(out.docBytes);
  assert.match(text, /Laporan Impor/);
  assert.match(text, /Tujuan/);
  assert.match(text, /Butir pertama/);
  assert.ok(text.indexOf('Tujuan') < text.indexOf('Butir pertama'), 'order preserved');
  assert.doesNotMatch(text, /\\section|\\begin|\\item/);
});

test('PDF pages keep their layout as rendered images', async () => {
  const out = await IMPORT.importBytes(Buffer.from(PDF, 'latin1'), { filename: 'surat.pdf' });
  const zip = await DK.zip.readZip(new Uint8Array(out.docBytes));
  const media = [...zip.keys()].filter((k) => k.includes('media'));
  if (out.via === 'pymupdf-render') {
    assert.ok(media.length >= 1, 'rendered page image embedded');
  } else {
    const text = await textOf(out.docBytes);
    assert.match(text, /Judul PDF Asli/);
  }
});

test('markdown and html still route through the native parser', async () => {
  const md = await IMPORT.importBytes(Buffer.from('# Judul\n\nParagraf **tebal**.\n'), { filename: 'catatan.md' });
  const text = await textOf(md.docBytes);
  assert.match(text, /Judul/);
  const html = await IMPORT.importBytes(Buffer.from('<h1>Halo</h1><p>Isi HTML</p>'), { filename: 'hal.html' });
  assert.match(await textOf(html.docBytes), /Isi HTML/);
});
