#!/usr/bin/env node
/*
 * Build examples/resume.docx — a CV written entirely through the DockAnything engine.
 * Run: node scripts/make-resume.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;
const { ops } = DK;

const CT = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';
const RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

const doc = {
  blocks: [],
  page: DK.docx.parseSectPr(null),
  numbering: { abstract: [], nums: {} },
  entries: new Map([
    ['[Content_Types].xml', { data: new TextEncoder().encode(CT) }],
    ['_rels/.rels', { data: new TextEncoder().encode(RELS) }],
  ]),
  rootAttrs: [['xmlns:w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main']],
};

const add = (text, style, extra) => {
  const p = ops.newParagraph(text, style);
  if (extra) Object.assign(p, extra);
  doc.blocks.push(p);
  return p;
};

const title = add('Rina Kartika', 'Title');
title.jc = 'center';
title.pPrEdited = true;

const subtitle = add('Product Designer · Jakarta, Indonesia', 'Subtitle');
subtitle.jc = 'center';
subtitle.pPrEdited = true;

add('rina.kartika@example.com · +62 812 3456 7890 · linkedin.com/in/rinakartika');

add('Ringkasan Profil', 'Heading1');
add('Product designer dengan 6 tahun pengalaman merancang produk B2B dan marketplace. ' +
  'Terbiasa memimpin riset pengguna, membangun design system, dan bekerja dekat dengan ' +
  'engineering untuk mengirim fitur yang terukur.');

add('Pengalaman Kerja', 'Heading1');

const bullet = (text) => {
  const p = add(text);
  ops.toggleList(doc, p.id, 'bullet');
  return p;
};

add('Senior Product Designer — Tokopedia (2023–sekarang)', null, { style: 'Heading3' });
bullet('Memimpin redesign alur checkout, menurunkan drop-off 18% dalam dua kuartal.');
bullet('Membangun design system lintas platform yang dipakai 7 tim produk.');

add('Product Designer — Traveloka (2021–2023)', null, { style: 'Heading3' });
bullet('Merancang ulang halaman pencarian hotel; konversi naik 12%.');
bullet('Menjalankan 40+ sesi usability test dan mengubah temuan menjadi roadmap.');

add('Keahlian', 'Heading1');
bullet('Figma, design system, prototyping, design tokens');
bullet('Riset pengguna kualitatif dan kuantitatif');
bullet('HTML/CSS dasar, kolaborasi erat dengan engineering');

add('Pendidikan', 'Heading1');
add('S1 Desain Komunikasi Visual — Institut Teknologi Bandung (2015–2019), IPK 3.72');

add('Sertifikasi', 'Heading1');
const cert = ops.insertTable(doc, doc.blocks[doc.blocks.length - 1].id, 2, 2);
cert.rows[0][0].blocks = [ops.newParagraph('Tahun')];
cert.rows[0][1].blocks = [ops.newParagraph('Sertifikat')];
cert.rows[1][0].blocks = [ops.newParagraph('2024')];
cert.rows[1][1].blocks = [ops.newParagraph('Google UX Design Professional Certificate')];

const outDir = path.join(ROOT, 'examples');
fs.mkdirSync(outDir, { recursive: true });
const bytes = await DK.docx.serializeDocx(doc);
fs.writeFileSync(path.join(outDir, 'resume.docx'), Buffer.from(bytes));

const wc = ops.wordCount(doc);
console.log(`examples/resume.docx — ${bytes.length} bytes, ${doc.blocks.length} blocks, ${wc.words} words`);