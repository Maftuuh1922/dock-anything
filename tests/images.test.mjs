/*
 * Images test: OOXML images as first-class model content (ticket #13).
 *
 * Seams under test, highest first:
 *   - engine parse/serialize (engine/docx.js + engine/ops.js): a w:drawing
 *     becomes a run with an `image` model, and serializes back.
 *   - block model (server/blocks.js): spec {type:'image'} builds, renders
 *     to DOCX/HTML/Markdown.
 *   - CLI (bin/dock.js): `dock image insert` inserts an image file.
 *   - MCP (server/mcp.js): dock_image_insert inserts the same way.
 *   - editor: covered by tests/e2e.test.mjs (needs a browser; SKIPs here).
 *
 * Run: node tests/images.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  const src = fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8');
  new Function(src)();
}
const DK = globalThis.DockAnything;
const dec = new TextDecoder();
const enc = new TextEncoder();

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';

const entriesOf = async (bytes) => {
  const entries = await DK.zip.readZip(bytes);
  const out = new Map();
  entries.forEach((v, k) => { out.set(k, v.data); });
  return out;
};
const docXmlOf = (entries) => dec.decode(entries.get('word/document.xml'));
const countTag = (xml, tag) => (xml.match(new RegExp('<' + tag + '[\\s>/]', 'g')) || []).length;

const pyValidate = (file, script) => {
  try {
    return execFileSync('python3', ['-c', script, file], { encoding: 'utf8' }).trim();
  } catch (e) {
    return 'ERR: ' + String(e.stdout || e.message).slice(0, 300);
  }
};

/** One inline picture (wp:inline, 1x1 PNG, 914400x914400 EMU = 1x1 inch). */
function drawingXml(extent, name, embed, descr) {
  const cx = extent && extent.cx != null ? extent.cx : 914400;
  const cy = extent && extent.cy != null ? extent.cy : 914400;
  const nm = name || 'Picture 1';
  const ds = descr ? ' descr="' + descr + '"' : '';
  return '<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="' + WP + '">' +
    '<wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:docPr id="1" name="' + nm + '"' + ds + '/>' +
    '<a:graphic xmlns:a="' + A + '">' +
    '<a:graphicData uri="' + PIC + '">' +
    '<pic:pic xmlns:pic="' + PIC + '">' +
    '<pic:nvPicPr><pic:cNvPr id="0" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="' + (embed || 'rId5') + '" xmlns:r="' + R + '"/>' +
    '<a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>' +
    '</a:graphicData></a:graphic></wp:inline></w:drawing>';
}

/** A drawing that is NOT a picture (a chart): the model must leave it raw. */
const CHART_DRAWING = '<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="' + WP + '">' +
  '<wp:extent cx="914400" cy="914400"/><wp:docPr id="2" name="Chart 1"/>' +
  '<a:graphic xmlns:a="' + A + '">' +
  '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
  '<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>' +
  '</a:graphicData></a:graphic></wp:inline></w:drawing>';

function buildDocxWithImage(opts) {
  const o = opts || {};
  const imagePara = o.mixed
    ? '<w:p><w:r><w:t>Hello </w:t></w:r><w:r>' +
      (o.drawing || drawingXml(o.extent, o.name, o.embed, o.descr)) +
      '</w:r><w:r><w:t>world</w:t></w:r></w:p>'
    : '<w:p><w:r>' + (o.drawing || drawingXml(o.extent, o.name, o.embed, o.descr)) + '</w:r></w:p>';
  const docXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="' + W + '" xmlns:r="' + R + '" xmlns:wp="' + WP + '" ' +
    'xmlns:a="' + A + '" xmlns:pic="' + PIC + '"><w:body>' +
    '<w:p><w:r><w:t>Before the picture.</w:t></w:r></w:p>' +
    imagePara +
    '<w:p><w:r><w:t>After the picture.</w:t></w:r></w:p>' +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>' +
    '</w:sectPr></w:body></w:document>';
  const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId5" Type="' + R + '/image" Target="media/image1.png"/>' +
    '</Relationships>';
  const ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '</Types>';
  const relsRoot = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="' + R + '/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>';
  const entries = new Map([
    ['[Content_Types].xml', enc.encode(ct)],
    ['_rels/.rels', enc.encode(relsRoot)],
    ['word/document.xml', enc.encode(docXml)],
    ['word/_rels/document.xml.rels', enc.encode(rels)],
    ['word/media/image1.png', new Uint8Array(PNG_1X1)],
  ]);
  return DK.zip.writeZip(entries);
}

function imageRuns(doc) {
  const out = [];
  DK.ops.allParagraphs(doc).forEach((e) => {
    (e.block.runs || []).forEach((r) => { if (r.image) out.push({ block: e.block, run: r }); });
  });
  return out;
}

// --- Slice 1: engine parse/serialize ---------------------------------------
{
  const bytes = await buildDocxWithImage();
  const doc = await DK.docx.parseDocx(bytes);
  const imgs = imageRuns(doc);
  check('parse: one image run in the model', imgs.length === 1, `${imgs.length} image run(s)`);
  const img = imgs[0] && imgs[0].run.image;
  check('parse: image relId + target', !!img && img.relId === 'rId5' && img.target === 'media/image1.png',
    img ? `${img.relId} -> ${img.target}` : 'no image');
  check('parse: image name + size in EMU',
    !!img && img.name === 'Picture 1' && img.width === 914400 && img.height === 914400,
    img ? `${img.name} ${img.width}x${img.height}` : 'no image');
  check('parse: image content type', !!img && img.contentType === 'image/png',
    img ? img.contentType : 'no image');
  check('parse: image is inline, not floating', !!img && img.floating === false);
  check('parse: image run carries no text', !!imgs[0] && (imgs[0].run.text || '') === '');
  check('parse: docText ignores the image',
    DK.ops.docText(doc).includes('Before the picture.') &&
    DK.ops.docText(doc).includes('After the picture.'));

  const outBytes = await DK.docx.serializeDocx(doc);
  const after = await entriesOf(outBytes);
  const xml1 = docXmlOf(after);
  check('serialize: w:drawing survives', countTag(xml1, 'w:drawing') === 1, `${countTag(xml1, 'w:drawing')}`);
  check('serialize: media bytes identical',
    Buffer.from(after.get('word/media/image1.png')).equals(Buffer.from(PNG_1X1)));
  check('serialize: r:embed kept', xml1.includes('r:embed="rId5"'));
  check('serialize: extent kept', xml1.includes('cx="914400"') && xml1.includes('cy="914400"'));
  check('serialize: no part lost/added', after.size === 5, `${after.size} entries`);

  const doc2 = await DK.docx.parseDocx(outBytes);
  const imgs2 = imageRuns(doc2);
  check('round-trip: image still modeled',
    imgs2.length === 1 && imgs2[0].run.image.relId === 'rId5' &&
    imgs2[0].run.image.target === 'media/image1.png',
    `${imgs2.length} image run(s)`);
  check('round-trip: text identical', DK.ops.docText(doc2) === DK.ops.docText(doc));

  fs.writeFileSync('/tmp/dock-images-rt.docx', Buffer.from(outBytes));
  const py = pyValidate('/tmp/dock-images-rt.docx', `
import zipfile, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
d = z.read('word/document.xml').decode()
xml.dom.minidom.parseString(d)
assert d.count('<w:drawing') == 1, 'drawing lost'
assert 'r:embed="rId5"' in d
print('image docx valid, drawing + rel kept')
`);
  check('round-trip: output validates as zip+xml (python)', py.startsWith('image docx valid'), py);
}

{
  // A drawing that is not a picture stays raw XML (never lost, never modeled).
  const bytes = await buildDocxWithImage({ drawing: CHART_DRAWING });
  const doc = await DK.docx.parseDocx(bytes);
  check('parse: chart drawing is not modeled as an image', imageRuns(doc).length === 0);
  const outBytes = await DK.docx.serializeDocx(doc);
  const xml1 = docXmlOf(await entriesOf(outBytes));
  check('serialize: chart drawing survives verbatim', xml1.includes('drawingml/2006/chart'));
}

{
  // Alt text (wp:docPr descr) is modeled.
  const bytes = await buildDocxWithImage({ descr: 'Logo perusahaan' });
  const doc = await DK.docx.parseDocx(bytes);
  const imgs = imageRuns(doc);
  check('parse: alt text modeled',
    imgs.length === 1 && imgs[0].run.image.alt === 'Logo perusahaan',
    imgs[0] ? String(imgs[0].run.image.alt) : 'no image');
}

// --- Slice 2: insert (ops.insertImage + addImageMedia) -----------------------
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const BLOCKS = require('../server/blocks.js');

const GIF_1X1 = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');

/** Minimal JPEG: SOI + APP0 + SOF0 carrying 3x2 px (valid enough to sniff). */
function tinyJpeg() {
  const buf = Buffer.alloc(2 + 2 + 2 + 16 + 2 + 2 + 17);
  let o = 0;
  const u16 = (v) => { buf[o++] = (v >> 8) & 0xff; buf[o++] = v & 0xff; };
  buf[o++] = 0xff; buf[o++] = 0xd8; // SOI
  buf[o++] = 0xff; buf[o++] = 0xe0; u16(16); // APP0, len 16
  buf.write('JFIF\0', o); o += 5;
  buf[o++] = 1; buf[o++] = 1; buf[o++] = 0; u16(1); u16(1); buf[o++] = 0; buf[o++] = 0;
  buf[o++] = 0xff; buf[o++] = 0xc0; u16(17); // SOF0, len 17
  buf[o++] = 8; u16(2); u16(3); buf[o++] = 3; // precision 8, h=2, w=3
  buf[o++] = 1; buf[o++] = 0x11; buf[o++] = 0;
  buf[o++] = 2; buf[o++] = 0x11; buf[o++] = 1;
  buf[o++] = 3; buf[o++] = 0x11; buf[o++] = 1;
  return new Uint8Array(buf.subarray(0, o));
}

{
  check('sniff: PNG 1x1',
    JSON.stringify(DK.docx.sniffImage(new Uint8Array(PNG_1X1))) ===
    JSON.stringify({ ext: 'png', contentType: 'image/png', width: 1, height: 1 }));
  check('sniff: GIF 1x1',
    JSON.stringify(DK.docx.sniffImage(new Uint8Array(GIF_1X1))) ===
    JSON.stringify({ ext: 'gif', contentType: 'image/gif', width: 1, height: 1 }));
  check('sniff: JPEG 3x2',
    JSON.stringify(DK.docx.sniffImage(tinyJpeg())) ===
    JSON.stringify({ ext: 'jpg', contentType: 'image/jpeg', width: 3, height: 2 }));
  check('sniff: unknown bytes are not an image',
    DK.docx.sniffImage(new TextEncoder().encode('hello, world')) === null);
}

{
  const doc = BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Intro' }] });
  const p = DK.ops.insertImage(doc, null, {
    bytes: new Uint8Array(PNG_1X1), name: 'logo.png', alt: 'Logo perusahaan',
  });
  check('insert: returns an image paragraph', p.type === 'paragraph' && p.runs.length === 1 && !!p.runs[0].image);
  const img = p.runs[0].image;
  check('insert: native size sniffed (1px = 9525 EMU)',
    img.width === 9525 && img.height === 9525, `${img.width}x${img.height}`);
  check('insert: relId + target allocated',
    img.relId === 'rId1' && img.target === 'media/image1.png', `${img.relId} -> ${img.target}`);
  check('insert: alt kept', img.alt === 'Logo perusahaan');
  check('insert: media part holds the bytes',
    Buffer.from(doc.entries.get('word/media/image1.png').data).equals(PNG_1X1));
  check('insert: rels part created with the image rel',
    dec.decode(doc.entries.get('word/_rels/document.xml.rels').data).includes('Target="media/image1.png"'));
  check('insert: content type default added',
    dec.decode(doc.entries.get('[Content_Types].xml').data).includes('Extension="png" ContentType="image/png"'));
  check('insert: image paragraph is first (no afterId = top)',
    doc.blocks[0] === p);

  const bytes = await DK.docx.serializeDocx(doc);
  const after = await entriesOf(bytes);
  const xml1 = docXmlOf(after);
  check('insert: serialized drawing present', countTag(xml1, 'w:drawing') === 1);
  check('insert: serialized r:embed matches', xml1.includes('r:embed="rId1"'));
  const doc2 = await DK.docx.parseDocx(bytes);
  const imgs2 = imageRuns(doc2);
  check('insert: re-parse keeps the image modeled',
    imgs2.length === 1 && imgs2[0].run.image.name === 'logo.png' &&
    imgs2[0].run.image.alt === 'Logo perusahaan',
    `${imgs2.length} image run(s)`);
  check('insert: data URL renders the bytes',
    (DK.docx.imageDataUrl(doc2, imgs2[0].run.image) || '')
      .startsWith('data:image/png;base64,iVBORw0KGgo'));

  fs.writeFileSync('/tmp/dock-images-insert.docx', Buffer.from(bytes));
  const py = pyValidate('/tmp/dock-images-insert.docx', `
import zipfile, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
for part in z.namelist():
    if part.endswith('.xml') or part.endswith('.rels'):
        xml.dom.minidom.parseString(z.read(part))
d = z.read('word/document.xml').decode()
assert d.count('<w:drawing') == 1
assert 'word/media/image1.png' in z.namelist()
assert 'word/_rels/document.xml.rels' in z.namelist()
print('inserted docx valid, media + rels present')
`);
  check('insert: output validates as zip+xml (python)', py.startsWith('inserted docx valid'), py);
}

{
  // Explicit pixel size, second insert, placement after a block.
  const doc = BLOCKS.build({ blocks: [
    { type: 'paragraph', text: 'Satu' },
    { type: 'paragraph', text: 'Dua' },
  ] });
  const firstId = doc.blocks[0].id;
  const p1 = DK.ops.insertImage(doc, firstId, {
    bytes: new Uint8Array(PNG_1X1), name: 'a.png', width: 200, height: 100,
  });
  check('insert: explicit size in EMU',
    p1.runs[0].image.width === 200 * 9525 && p1.runs[0].image.height === 100 * 9525,
    `${p1.runs[0].image.width}x${p1.runs[0].image.height}`);
  check('insert: placed right after the given block',
    doc.blocks[1] === p1 && doc.blocks[0].id === firstId);
  const p2 = DK.ops.insertImage(doc, p1.id, {
    bytes: new Uint8Array(GIF_1X1), name: 'b.gif',
  });
  check('insert: second image gets its own part + rel',
    p2.runs[0].image.target === 'media/image1.gif' && p2.runs[0].image.relId === 'rId2' &&
    p2.runs[0].image.docPrId !== p1.runs[0].image.docPrId,
    `${p2.runs[0].image.target} ${p2.runs[0].image.relId}`);
  let threw = '';
  try { DK.ops.insertImage(doc, 'no-such-block', { bytes: new Uint8Array(PNG_1X1), name: 'c.png' }); }
  catch (e) { threw = e.message; }
  check('insert: unknown afterId throws', /not found/.test(threw), threw);
  let threw2 = '';
  try { DK.ops.insertImage(doc, null, { bytes: new TextEncoder().encode('not an image'), name: 'x.txt' }); }
  catch (e) { threw2 = e.message; }
  check('insert: unsupported type throws', /unsupported image/.test(threw2), threw2);
  let threw3 = '';
  let p3 = null;
  try { p3 = DK.ops.insertImage(doc, null, { bytes: new Uint8Array(PNG_1X1), name: 'd.png', width: 120 }); }
  catch (e) { threw3 = e.message; }
  check('insert: width without height keeps aspect from sniffed size',
    threw3 === '' && !!p3 && p3.runs[0].image.width === 120 * 9525 &&
    p3.runs[0].image.height === 120 * 9525,
    threw3 || (p3 ? `${p3.runs[0].image.width}x${p3.runs[0].image.height}` : 'no paragraph'));
}

{
  // Ops that rewrite a paragraph must not eat the image run inside it.
  const doc = await DK.docx.parseDocx(await buildDocxWithImage({ mixed: true }));
  const para = DK.ops.allParagraphs(doc).find((e) => DK.ops.paragraphText(e.block) === 'Hello world');
  check('guard: mixed text+image paragraph found', !!para);
  if (para) {
    const n = DK.ops.replaceInDoc(doc, 'Hello world', 'Hi world', { all: false });
    check('guard: replace across an image run works', n === 1, `replaced=${n}`);
    const imgs = imageRuns(doc);
    check('guard: image survives replace spanning it',
      imgs.length === 1 && DK.ops.paragraphText(para.block) === 'Hi world');
    DK.ops.formatRange(para.block, 0, 8, { bold: true });
    check('guard: image survives formatRange',
      imageRuns(doc).length === 1 && !imageRuns(doc)[0].run.bold);
    DK.ops.clearFormatting(para.block);
    check('guard: image survives clearFormatting', imageRuns(doc).length === 1);
    const outBytes = await DK.docx.serializeDocx(doc);
    check('guard: drawing still in output',
      countTag(docXmlOf(await entriesOf(outBytes)), 'w:drawing') === 1);
  }
}

{
  // Tracked image insert follows review semantics: accept keeps it, reject drops it.
  const docA = BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'A' }] });
  const pA = DK.ops.insertImage(docA, null, { bytes: new Uint8Array(PNG_1X1), name: 't.png' });
  pA.runs[0].insAuthor = 'Penguji';
  DK.ops.acceptChanges(docA);
  check('guard: accept keeps a tracked image (as plain run)',
    imageRuns(docA).length === 1 && !imageRuns(docA)[0].run.insAuthor);
  const docR = BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'A' }] });
  const pR = DK.ops.insertImage(docR, null, { bytes: new Uint8Array(PNG_1X1), name: 't.png' });
  pR.runs[0].insAuthor = 'Penguji';
  DK.ops.rejectChanges(docR);
  check('guard: reject drops a tracked image', imageRuns(docR).length === 0);
}

{
  // Rels bookkeeping must survive either operation order: a list (numbering
  // rel) and an image (image rel) share the one rels part, and neither may
  // drop the other's relationship when the part is rewritten.
  for (const order of ['list-first', 'image-first']) {
    const doc = BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Item satu' }] });
    const pid = doc.blocks[0].id;
    if (order === 'list-first') {
      DK.ops.toggleList(doc, pid, 'bullet');
      DK.ops.insertImage(doc, pid, { bytes: new Uint8Array(PNG_1X1), name: 'o.png' });
    } else {
      DK.ops.insertImage(doc, pid, { bytes: new Uint8Array(PNG_1X1), name: 'o.png' });
      DK.ops.toggleList(doc, pid, 'bullet');
    }
    const bytes = await DK.docx.serializeDocx(doc);
    const after = await entriesOf(bytes);
    const relsXml = dec.decode(after.get('word/_rels/document.xml.rels'));
    check(`rels: ${order} keeps both relationships`,
      relsXml.includes('Target="numbering.xml"') && relsXml.includes('Target="media/image1.png"'),
      relsXml);
    check(`rels: ${order} keeps numbering + image parts`,
      after.has('word/numbering.xml') && after.has('word/media/image1.png'));
  }
}

// --- Slice 3: block model (server/blocks.js) ---------------------------------
const DATA_URL_PNG = 'data:image/png;base64,' + PNG_1X1.toString('base64');
{
  const doc = BLOCKS.build({
    title: 'Dengan Gambar',
    blocks: [
      { type: 'paragraph', text: 'Sebelum gambar.' },
      { type: 'image', src: DATA_URL_PNG, name: 'logo.png', alt: 'Logo perusahaan', width: 200, height: 100 },
      { type: 'paragraph', text: 'Sesudah gambar.' },
    ],
  });
  check('spec: image block builds into the model', imageRuns(doc).length === 1);
  const img = imageRuns(doc)[0].run.image;
  check('spec: image block keeps name/alt/size',
    img.name === 'logo.png' && img.alt === 'Logo perusahaan' &&
    img.width === 200 * 9525 && img.height === 100 * 9525,
    `${img.name} ${img.width}x${img.height}`);
  const bytes = await BLOCKS.toDocx(doc);
  const doc2 = await DK.docx.parseDocx(bytes);
  const imgs2 = imageRuns(doc2);
  check('spec: image survives build -> docx -> parse',
    imgs2.length === 1 && imgs2[0].run.image.alt === 'Logo perusahaan');
  const html = BLOCKS.toHtml(doc, { isDoc: true });
  check('spec: HTML renders an <img> with data URL + alt + size',
    html.includes('<img src="data:image/png;base64,iVBORw0KGgo') &&
    html.includes('alt="Logo perusahaan"') &&
    html.includes('width="200"') && html.includes('height="100"'),
    html.slice(html.indexOf('<img'), html.indexOf('<img') + 120));
  const md = BLOCKS.toMarkdown(doc, { isDoc: true });
  check('spec: Markdown renders ![alt](target)',
    md.includes('![Logo perusahaan](media/image1.png)'), md.split('\n').find((l) => l.includes('![')) || '');
  let threw = '';
  try { BLOCKS.build({ blocks: [{ type: 'image', name: 'x.png' }] }); }
  catch (e) { threw = e.message; }
  check('spec: image block without src throws', /data:image/.test(threw), threw);
  const schemaImages = (BLOCKS.SCHEMA.properties.blocks.items.oneOf || [])
    .filter((v) => (v.properties.type.enum || []).includes('image') || v.properties.type.const === 'image');
  check('spec: JSON Schema documents the image block', schemaImages.length === 1);
}

{
  // HTML render of a parsed document (not just a built one).
  const doc = await DK.docx.parseDocx(await buildDocxWithImage());
  const html = BLOCKS.toHtml(doc, { isDoc: true });
  check('render: parsed image renders in HTML',
    html.includes('<img src="data:image/png;base64,iVBORw0KGgo') &&
    html.includes('width="96"') && html.includes('height="96"'));
  const md = BLOCKS.toMarkdown(doc, { isDoc: true });
  check('render: parsed image renders in Markdown', md.includes('![Picture 1](media/image1.png)'));
}

const failed = results.filter((r) => !r.ok);
console.log(`=== IMAGES: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
