/*
 * Editor test: the DockAnything widget in Node, behind a minimal DOM shim.
 *
 * There is no browser (and no jsdom) in this environment, so the widget runs
 * against a small hand-rolled DOM that implements only what mount/render/
 * flush touch: elements, text nodes, classList, dataset, style, events, and
 * a tiny querySelector. The shim is test scaffolding — every assertion is on
 * the real editor code (makeRunEl, readParagraphEl, flush, insertImageFile)
 * and the real engine model.
 *
 * What this covers (the fidelity gate's follow-up): a picture rendered in
 * the editor must survive typing + a DOM→model flush with its run identity
 * intact (same run object, drawingRaw included), and Insert > Pictures must
 * add a picture through the same op the CLI and MCP use.
 *
 * Run: node tests/editor.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};
const require = createRequire(import.meta.url);
const BLOCKS = require('../server/blocks.js');

// --- minimal DOM shim -------------------------------------------------------

class TextNode {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = String(value);
    this.parentNode = null;
  }
  get textContent() { return this.nodeValue; }
  set textContent(v) { this.nodeValue = String(v); }
}

class ClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  add(...c) { c.forEach((x) => this.set.add(x)); }
  remove(...c) { c.forEach((x) => this.set.delete(x)); }
  toggle(c, force) {
    if (force === undefined) force = !this.set.has(c);
    if (force) this.set.add(c); else this.set.delete(c);
    return force;
  }
  contains(c) { return this.set.has(c); }
}

function parsePart(part) {
  // tag? .class* [attr] [attr="value"] — enough for the editor's selectors.
  const out = { tag: null, classes: [], attrs: [] };
  const tag = /^[a-zA-Z][a-zA-Z0-9]*/.exec(part);
  if (tag) out.tag = tag[0].toUpperCase();
  for (const m of part.matchAll(/\.([a-zA-Z0-9_-]+)/g)) out.classes.push(m[1]);
  for (const m of part.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
    out.attrs.push({ name: m[1], value: m[2] === undefined ? null : m[2] });
  }
  return out;
}

function matchesPart(el, part) {
  if (el.nodeType !== 1) return false;
  if (part.tag && el.tagName !== part.tag) return false;
  for (const c of part.classes) if (!el.classList.contains(c)) return false;
  for (const a of part.attrs) {
    if (a.name.startsWith('data-')) {
      const key = a.name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      const v = el.dataset[key];
      if (v === undefined) return false;
      if (a.value !== null && String(v) !== a.value) return false;
    } else {
      const v = el.getAttribute(a.name);
      if (v === null && el[a.name] === undefined) return false;
      if (a.value !== null && String(v !== null ? v : el[a.name]) !== a.value) return false;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  const parts = selector.trim().split(/\s+/).map(parsePart);
  // The last part must match the element itself; earlier parts match ancestors.
  if (!matchesPart(el, parts[parts.length - 1])) return false;
  let cur = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i--) {
    let found = false;
    while (cur) {
      if (matchesPart(cur, parts[i])) { found = true; cur = cur.parentNode; break; }
      cur = cur.parentNode;
    }
    if (!found) return false;
  }
  return true;
}

class El {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.childNodes = [];
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.classList = new ClassList(this);
    this._listeners = {};
    this._html = '';
    this._text = null; // set via textContent setter
  }
  get className() { return [...this.classList.set].join(' '); }
  set className(v) {
    this.classList.set = new Set(String(v || '').split(/\s+/).filter(Boolean));
  }
  get textContent() {
    if (this._text !== null && !this.childNodes.length) return this._text;
    return this.childNodes.map((n) => n.textContent || '').join('');
  }
  set textContent(v) {
    this.childNodes = [];
    this.children = [];
    this._text = String(v == null ? '' : v);
    if (this._text) {
      const t = new TextNode(this._text);
      t.parentNode = this;
      this.childNodes.push(t);
    }
  }
  get innerHTML() { return this._html; }
  set innerHTML(v) {
    this._html = String(v);
    this.childNodes = [];
    this.children = [];
    this._text = null;
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    if (node.nodeType === 1) this.children.push(node);
    this._text = null;
    return node;
  }
  append(...nodes) { nodes.forEach((n) => this.appendChild(n)); return this; }
  insertBefore(node, ref) {
    if (node.parentNode) node.parentNode.removeChild(node);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    node.parentNode = this;
    if (i === -1) this.childNodes.push(node);
    else this.childNodes.splice(i, 0, node);
    this.children = this.childNodes.filter((n) => n.nodeType === 1);
    this._text = null;
    return node;
  }
  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i !== -1) this.childNodes.splice(i, 1);
    this.children = this.childNodes.filter((n) => n.nodeType === 1);
    node.parentNode = null;
    return node;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  addEventListener(type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  }
  removeEventListener(type, fn) {
    const l = this._listeners[type] || [];
    const i = l.indexOf(fn);
    if (i !== -1) l.splice(i, 1);
  }
  dispatchEvent(ev) {
    ev.target = this;
    (this._listeners[ev.type] || []).slice().forEach((fn) => fn(ev));
    return true;
  }
  contains(node) {
    let cur = node;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 1) {
          if (matchesSelector(c, selector)) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }; }
  click() { /* no-op */ }
  focus() { /* no-op */ }
  select() { /* no-op */ }
}

class CustomEventShim {
  constructor(type, opts) {
    this.type = type;
    this.bubbles = !!(opts && opts.bubbles);
    this.detail = (opts && opts.detail) || {};
    this.target = null;
  }
}

const head = new El('head');
const body = new El('body');
const docListeners = {};
const documentShim = {
  readyState: 'complete',
  head,
  body,
  createElement: (tag) => new El(tag),
  createTextNode: (v) => new TextNode(v),
  createRange: () => ({
    selectNodeContents() {}, setEnd() {}, setStart() {}, toString() { return ''; },
  }),
  createTreeWalker: () => ({ nextNode() { return null; } }),
  querySelectorAll: () => [],
  querySelector: () => null,
  addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); },
  getElementById: () => null,
};

// --- load the engine + editor into this process ------------------------------
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;
globalThis.window = globalThis;
globalThis.document = documentShim;
globalThis.CustomEvent = CustomEventShim;
globalThis.NodeFilter = { SHOW_TEXT: 4 };
globalThis.getSelection = () => ({
  anchorNode: null, rangeCount: 0,
  removeAllRanges() {}, addRange() {}, toString() { return ''; },
});
globalThis.fetch = async () => { throw new Error('fetch must not be called in this test'); };

const editorSrc = fs.readFileSync(path.join(ROOT, 'editor', 'dock-anything.js'), 'utf8');
new Function(editorSrc)();
const Editor = globalThis.DockAnythingEditor;

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64');

function imageRuns(doc) {
  const out = [];
  DK.ops.allParagraphs(doc).forEach((e) => {
    (e.block.runs || []).forEach((r) => { if (r.image) out.push(r); });
  });
  return out;
}

const container = new El('div');
container.dataset = {};
const events = [];
container.addEventListener('dock:download', (e) => events.push('download'));
container.addEventListener('dock:change', (e) => events.push('change:' + (e.detail.reason || '')));
container.addEventListener('dock:error', (e) => events.push('error:' + e.detail.phase));

async function waitFor(pred, ms) {
  const deadline = Date.now() + (ms || 2000);
  while (!pred()) {
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 5));
  }
  return true;
}

const api = Editor.mount(container, { locale: 'en', fileName: 'test.docx' });
check('editor mounts', container.getAttribute('data-dock-state') === 'ready',
  container.getAttribute('data-dock-state'));

// --- render: a document with an image shows an <img> -------------------------
const doc = BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Teks sebelum gambar.' },
  { type: 'paragraph', text: 'Teks sesudah gambar.' },
] });
const imgPara = DK.ops.insertImage(doc, doc.blocks[0].id, {
  bytes: new Uint8Array(PNG_1X1), name: 'logo.png', alt: 'Logo',
});
const imageRunBefore = imgPara.runs[0];
api.loadDoc(doc);
const imgs = container.querySelectorAll('.dock-p img.dock-img');
check('editor renders the picture as <img>', imgs.length === 1, `${imgs.length} img(s)`);
check('editor img carries the relationship id',
  imgs.length === 1 && imgs[0].dataset.relId === imageRunBefore.image.relId,
  imgs[0] ? imgs[0].dataset.relId : 'no img');
check('editor img src is a data URL with the image bytes',
  imgs.length === 1 && (imgs[0].src || '').startsWith('data:image/png;base64,iVBORw0KGgo'));
check('editor img has native pixel size',
  imgs.length === 1 && imgs[0].width === 1 && imgs[0].height === 1,
  imgs[0] ? `${imgs[0].width}x${imgs[0].height}` : 'no img');

// --- flush: typing in another paragraph keeps the picture, by identity ------
const paras = container.querySelectorAll('.dock-p');
check('editor renders the text paragraphs', paras.length === 3, `${paras.length} .dock-p`);
paras[0].appendChild(documentShim.createTextNode(' DIKETIK'));
api.download(); // download() flushes the DOM back into the model first
await waitFor(() => events.includes('download')); // serialize + dispatch are async
const after = api.document;
const firstText = DK.ops.paragraphText(DK.ops.allParagraphs(after)[0].block);
check('flush: typed text reached the model', firstText.includes('DIKETIK'), firstText);
const imgsAfter = imageRuns(after);
check('flush: picture survives typing in another paragraph', imgsAfter.length === 1);
check('flush: picture run kept by identity (same object, fields intact)',
  imgsAfter.length === 1 && imgsAfter[0] === imageRunBefore &&
  imgsAfter[0].image.relId === 'rId1' && imgsAfter[0].image.target === 'media/image1.png',
  imgsAfter[0] === imageRunBefore ? 'same object' : 'different object');
check('download event fired after flush', events.includes('download'), events.join(','));

// --- flush: typing inside the picture paragraph keeps the picture -----------
const imgParaEl = container.querySelectorAll('.dock-p')[1];
imgParaEl.appendChild(documentShim.createTextNode(' keterangan'));
api.download();
await waitFor(() => events.filter((e) => e === 'download').length >= 2);
const after2 = api.document;
const imgPara2 = DK.ops.allParagraphs(after2)[1].block;
check('flush: text typed next to the picture lands in its paragraph',
  DK.ops.paragraphText(imgPara2).includes('keterangan'),
  DK.ops.paragraphText(imgPara2));
check('flush: picture survives typing in its own paragraph',
  imageRuns(after2).length === 1 && imageRuns(after2)[0] === imageRunBefore);

// --- insert: Insert > Pictures through the widget API ------------------------
await api.insertImage({
  name: 'foto.png',
  arrayBuffer: async () => new Uint8Array(PNG_1X1).buffer,
});
await new Promise((r) => setTimeout(r, 10));
const imgs2 = container.querySelectorAll('.dock-p img.dock-img');
check('insertImage adds a second picture', imgs2.length === 2, `${imgs2.length} img(s)`);
check('insertImage dispatches dock:change',
  events.some((e) => e === 'change:insert-image'), events.join(','));
const savedBytes = await DK.docx.serializeDocx(api.document);
const savedEntries = await DK.zip.readZip(savedBytes);
const savedXml = new TextDecoder().decode(savedEntries.get('word/document.xml').data);
check('inserted pictures serialize to two drawings',
  (savedXml.match(/<w:drawing[\s>]/g) || []).length === 2);
check('inserted pictures keep their media parts',
  savedEntries.has('word/media/image1.png') && savedEntries.has('word/media/image2.png'));

// --- insert: an unsupported file reports dock:error, adds nothing ------------
const beforeErr = imageRuns(api.document).length;
await api.insertImage({
  name: 'notes.txt',
  arrayBuffer: async () => new TextEncoder().encode('bukan gambar').buffer,
});
await new Promise((r) => setTimeout(r, 10));
check('unsupported file fires dock:error',
  events.some((e) => e.startsWith('error:insert-image')), events.join(','));
check('unsupported file adds no picture', imageRuns(api.document).length === beforeErr);

// --- render: headers/footers, footnotes, comments, TOC ----------------------
const docParts = BLOCKS.build({
  title: 'Dokumen Bagian',
  blocks: [
    { type: 'header', text: 'Kop Surat PT Contoh' },
    { type: 'toc' },
    { type: 'heading', level: 1, text: 'Pendahuluan' },
    { type: 'paragraph', text: 'Kalimat penting.', footnote: 'Sumber: arsip 2024.' },
    { type: 'paragraph', text: 'Kalimat berkomentar.', comment: { author: 'Rani', text: 'Perjelas ini.' } },
    { type: 'heading', level: 1, text: 'Penutup' },
    { type: 'footer', text: 'Dokumen Rahasia', pageNumber: true },
  ],
});
const headerRunBefore = docParts.headers[0].blocks[0].runs[0];
const headerBlockId = docParts.headers[0].blocks[0].id;
const footnoteRunBefore = docParts.footnotes.find((f) => f.id === 2).blocks[0].runs[1];
api.loadDoc(docParts);
const headerParas = container.querySelectorAll('.dock-header .dock-p');
check('editor renders the header zone with its paragraph',
  headerParas.length === 1 && headerParas[0].textContent.includes('Kop Surat PT Contoh'),
  `${headerParas.length} header .dock-p`);
const footerParas = container.querySelectorAll('.dock-footer .dock-p');
check('editor renders the footer zone (text paragraph + page-number paragraph)',
  footerParas.length === 2 && footerParas[0].textContent.includes('Dokumen Rahasia'),
  `${footerParas.length} footer .dock-p`);
check('editor footer shows the cached page number',
  footerParas.length === 2 && footerParas[1].textContent.includes('Page 1'),
  footerParas[1] ? footerParas[1].textContent : 'no second footer paragraph');
const fnMarks = container.querySelectorAll('.dock-fnmark');
check('editor renders footnote markers as superscript numbers (body + footnote area)',
  fnMarks.length === 2 && fnMarks.every((m) => m.textContent === '1'),
  `${fnMarks.length} marker(s)`);
const cmtMarks = container.querySelectorAll('.dock-cmark');
check('editor renders the comment marker with its number',
  cmtMarks.length === 1 && cmtMarks[0].textContent === '[1]',
  `${cmtMarks.length} marker(s)`);
const tocParas = container.querySelectorAll('.dock-p[data-style="TOC1"]');
check('editor renders TOC entries with the TOC style',
  tocParas.length === 2, `${tocParas.length} TOC .dock-p`);
const noteSections = container.querySelectorAll('.dock-notes');
check('editor renders footnote + comment sections',
  noteSections.length === 2, `${noteSections.length} .dock-notes`);
check('editor footnote section shows the footnote text',
  container.querySelectorAll('.dock-notes .dock-p')[0].textContent.includes('Sumber: arsip 2024.'));

// --- flush: typing in the header writes back to the header model ----------
const downloadsBefore = events.filter((e) => e === 'download').length;
headerParas[0].appendChild(documentShim.createTextNode(' (revisi)'));
api.download();
await waitFor(() => events.filter((e) => e === 'download').length > downloadsBefore);
check('flush: typed header text reached the header model',
  DK.ops.headerFooterText(api.document, 'header').includes('(revisi)'),
  DK.ops.headerFooterText(api.document, 'header'));
check('flush: header still has one paragraph with the same block id',
  api.document.headers[0].blocks.length === 1 &&
  api.document.headers[0].blocks[0].id === headerBlockId);

// --- flush: typing next to a footnote marker keeps the marker --------------
const bodyParas = [...container.querySelectorAll('.dock-p')]
  .filter((p) => p.parentNode && p.parentNode.classList.contains('dock-pagebody'));
const notedPara = bodyParas.find((p) => p.textContent.includes('Kalimat penting'));
check('editor body paragraph with the footnote found', !!notedPara);
if (notedPara) {
  notedPara.appendChild(documentShim.createTextNode(' DITAMBAH'));
  const d2 = events.filter((e) => e === 'download').length;
  api.download();
  await waitFor(() => events.filter((e) => e === 'download').length > d2);
  const afterNote = api.document;
  const fnRuns = [];
  DK.ops.allParagraphs(afterNote).forEach((e) => {
    (e.block.runs || []).forEach((r) => { if (r.footnoteId !== undefined) fnRuns.push(r); });
  });
  check('flush: footnote marker survives typing in its paragraph',
    fnRuns.length === 1 && fnRuns[0].footnoteId === 2,
    `${fnRuns.length} marker run(s)`);
  check('flush: typed text next to the marker lands in the paragraph',
    DK.ops.paragraphText(DK.ops.allParagraphs(afterNote)
      .find((e) => e.block.id === notedPara.dataset.blockId).block).includes('DITAMBAH'));
  const savedParts = await DK.docx.serializeDocx(afterNote);
  const savedEntries = await DK.zip.readZip(savedParts);
  const savedFootnotes = new TextDecoder().decode(savedEntries.get('word/footnotes.xml').data);
  check('flush: footnote part still carries the footnote after save',
    savedFootnotes.includes('Sumber: arsip 2024.'));
  check('flush: header part still carries the edited header after save',
    new TextDecoder().decode(savedEntries.get('word/header1.xml').data).includes('(revisi)'));
}

// --- updateToc: rename a heading in the DOM, update through the widget API --
const headingEl = [...container.querySelectorAll('.dock-p[data-style="Heading1"]')]
  .find((p) => p.textContent.includes('Pendahuluan'));
check('editor heading paragraph found for the rename', !!headingEl);
if (headingEl) {
  headingEl.textContent = 'Pembukaan';
  const tocRes = api.updateToc();
  check('updateToc: widget API rebuilds the TOC',
    tocRes.entries === 2 && DK.ops.tocEntries(api.document)[0].text === 'Pembukaan',
    JSON.stringify(tocRes));
  const tocAfter = container.querySelectorAll('.dock-p[data-style="TOC1"]');
  check('updateToc: renamed entry re-renders in the editor',
    tocAfter.length === 2 && tocAfter[0].textContent.includes('Pembukaan'),
    tocAfter[0] ? tocAfter[0].textContent : 'no TOC');
}

// --- open: the file input accepts every importable type ----------------------
// .docx opens in the browser, like before; any other supported type goes
// through POST /api/v1/import (the server converts it) and opens the
// returned docx. The file input is driven directly with fake File objects
// and a stubbed fetch — no server, no real PDF bytes.
const openedEvents = [];
container.addEventListener('dock:open', (e) => openedEvents.push(e.detail));
// The document input is the file input whose accept list holds .docx —
// the picture input (Insert > Pictures) is a different one with image MIME types.
const fileInput = container.querySelectorAll('input').find((i) => (i.accept || '').includes('.docx'));
check('open: file input exists', !!fileInput);
check('open: file input accepts every importable type',
  !!fileInput && ['.docx', '.pdf', '.odt', '.rtf', '.doc', '.txt', '.md', '.csv', '.html']
    .every((ext) => fileInput.accept.includes(ext)),
  fileInput ? fileInput.accept : 'no input');

const realFetch = globalThis.fetch;
const fetchCalls = [];
const importedDocxBytes = await BLOCKS.toDocx({
  title: 'Laporan PDF',
  blocks: [
    { type: 'heading', level: 1, text: 'Ringkasan' },
    { type: 'paragraph', text: 'Isi impor dari PDF.' },
  ],
});
const fakePdfBytes = new TextEncoder().encode('%PDF-1.4 fake pdf for the editor test');

globalThis.fetch = async (url, opts) => {
  fetchCalls.push({ url, body: opts && opts.body });
  return {
    ok: true,
    status: 200,
    headers: {
      get: (n) => ({
        'x-dock-import-format': 'pdf',
        'x-dock-import-via': 'libreoffice',
        'x-dock-verify': 'PASS',
      })[(n || '').toLowerCase()] || null,
    },
    arrayBuffer: async () => new Uint8Array(importedDocxBytes).buffer,
  };
};
fileInput.files = [{ name: 'laporan.pdf', arrayBuffer: async () => new Uint8Array(fakePdfBytes).buffer }];
fileInput.dispatchEvent(new CustomEventShim('change'));
// The status hint narrates the import while it runs (locale en in this
// test): Importing… now, Imported once it opens, Import failed on error.
const statusItems = container.querySelectorAll('.dock-statusbar .item');
const stWords = statusItems && statusItems[1];
check('open: status hint says Importing… while the import runs',
  !!stWords && stWords.textContent === 'Importing…',
  stWords ? stWords.textContent : 'no statusbar');
await waitFor(() => openedEvents.length > 0);
check('open: status hint says Imported once the import opens',
  !!stWords && stWords.textContent === 'Imported',
  stWords ? stWords.textContent : 'no statusbar');
check('open: pdf goes through POST /api/v1/import with the file bytes',
  fetchCalls.length === 1 && fetchCalls[0].url.startsWith('/api/v1/import?filename=laporan.pdf') &&
  fetchCalls[0].body instanceof ArrayBuffer && fetchCalls[0].body.byteLength === fakePdfBytes.length,
  fetchCalls.map((c) => c.url).join(','));
check('open: imported pdf opens in the editor with its text',
  DK.ops.docText(api.document).includes('Ringkasan') &&
  DK.ops.docText(api.document).includes('Isi impor dari PDF'),
  DK.ops.docText(api.document).slice(0, 80));
check('open: dock:open reports the import (format + verify)',
  openedEvents.length > 0 && openedEvents[0].imported === true &&
  openedEvents[0].format === 'pdf' && openedEvents[0].verify === 'PASS',
  JSON.stringify(openedEvents[0] || {}));

// .docx still opens in the browser without any fetch.
const docxBytes = await BLOCKS.toDocx({
  title: 'Dokumen DOCX',
  blocks: [{ type: 'paragraph', text: 'Isi docx lokal.' }],
});
const callsBefore = fetchCalls.length;
fileInput.files = [{ name: 'lokal.docx', arrayBuffer: async () => new Uint8Array(docxBytes).buffer }];
fileInput.dispatchEvent(new CustomEventShim('change'));
await waitFor(() => openedEvents.length > 1);
check('open: docx still opens in the browser (no fetch)',
  fetchCalls.length === callsBefore && DK.ops.docText(api.document).includes('Isi docx lokal'),
  `fetch calls: ${fetchCalls.length}`);
check('open: docx dock:open has no import flag',
  openedEvents.length > 1 && openedEvents[1].imported === undefined &&
  openedEvents[1].name === 'lokal.docx',
  JSON.stringify(openedEvents[1] || {}));

// A failed import (server says 422) reports dock:error phase 'import' and
// leaves the current document untouched.
globalThis.fetch = async () => ({
  ok: false,
  status: 422,
  json: async () => ({ ok: false, error: 'import refused: the imported document does not verify PASS (no empty table cells: 1 kosong)' }),
});
const docBeforeError = api.document;
const errorsBefore = events.length;
fileInput.files = [{ name: 'rusak.pdf', arrayBuffer: async () => new Uint8Array(fakePdfBytes).buffer }];
fileInput.dispatchEvent(new CustomEventShim('change'));
await waitFor(() => events.length > errorsBefore);
check('open: failed import dispatches dock:error phase import',
  events.slice(errorsBefore).includes('error:import'), events.slice(errorsBefore).join(','));
check('open: failed import leaves the current document untouched',
  api.document === docBeforeError);
check('open: status hint says Import failed on a failed import',
  !!stWords && stWords.textContent === 'Import failed',
  stWords ? stWords.textContent : 'no statusbar');
globalThis.fetch = realFetch;
// --- Settings modal: gear opens it, test probes, save stores --------------
// The editor never sees the key: the server returns hasKey, never apiKey.
// fetch is stubbed to record every call and answer with canned settings.
// The stub is stateful and mirrors the real server: each provider
// remembers its own base URL / model / key, and a provider-only POST
// switches the brain (one click) and returns that provider's stored
// settings.
const settingsCalls = [];
const settingsState = {
  provider: 'hermes',
  stored: {
    openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hasKey: false },
    hermes: { baseUrl: 'http://localhost:8642/v1', model: 'hermes-agent', hasKey: true },
    opencode: { baseUrl: 'http://127.0.0.1:8080/v1', model: 'opencode/hy4-flash-free', hasKey: false },
    custom: { baseUrl: '', model: '', hasKey: false },
    claude: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', hasKey: false },
  },
};
const settingsProviders = [
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', needsKey: true, jsonMode: true, api: 'openai', hint: 'OpenAI hint' },
  { id: 'hermes', name: 'Hermes (Nous)', baseUrl: 'http://localhost:8642/v1', model: 'hermes-agent', needsKey: true, jsonMode: false, api: 'openai', hint: 'Hermes hint' },
  { id: 'opencode', name: 'OpenCode (via Bridge)', baseUrl: 'http://127.0.0.1:8080/v1', model: 'opencode/hy4-flash-free', needsKey: false, jsonMode: false, api: 'openai', hint: 'OpenCode hint' },
  { id: 'custom', name: 'Custom (OpenAI-compatible)', baseUrl: '', model: '', needsKey: true, jsonMode: true, api: 'openai', hint: 'Custom hint' },
  { id: 'claude', name: 'Claude (Anthropic)', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', needsKey: true, jsonMode: false, api: 'anthropic', hint: 'Claude hint' },
];
function settingsView() {
  // With the env lock on, the server reports the env provider
  // (Hermes) no matter what the file says — the faithful simulation
  // of DOCK_AI_PROVIDER winning over a card click.
  const effectiveProvider = settingsEnvLock ? 'hermes' : settingsState.provider;
  const cur = settingsState.stored[effectiveProvider];
  return {
    ok: true, provider: effectiveProvider,
    baseUrl: cur.baseUrl, model: cur.model, hasKey: cur.hasKey,
    mode: cur.hasKey ? 'provider' : 'local',
    overriddenByEnv: { provider: settingsEnvLock, baseUrl: false, model: false, apiKey: false },
    providers: settingsProviders.map((p) => Object.assign({}, p, { hasKey: settingsState.stored[p.id].hasKey })),
  };
}
let settingsEnvLock = false;
// The probe can be forced to fail (and to report the server as
// unreachable) so the auto-connect failure paths are testable.
let settingsTestFail = null;
globalThis.fetch = async (url, opts) => {
  const method = (opts && opts.method) || 'GET';
  const body = opts && opts.body ? JSON.parse(opts.body) : null;
  settingsCalls.push({ url, method, body });
  const json = (obj) => ({ ok: true, status: 200, json: async () => obj });
  if (url === '/api/v1/settings/ai' && method === 'GET') return json(settingsView());
  if (url === '/api/v1/settings/ai/test' && method === 'POST') {
    if (settingsTestFail) {
      return json(Object.assign({
        ok: false, baseUrl: body.baseUrl, model: body.model, models: [],
        provider: body.provider, mode: 'provider',
      }, settingsTestFail));
    }
    return json({ ok: true, baseUrl: body.baseUrl, model: body.model, models: ['hermes-agent'], error: '', provider: body.provider, mode: 'provider' });
  }
  if (url === '/api/v1/settings/ai' && method === 'POST') {
    if (body.provider && settingsState.stored[body.provider]) settingsState.provider = body.provider;
    const cur = settingsState.stored[settingsState.provider];
    if (body.baseUrl !== undefined) cur.baseUrl = body.baseUrl;
    if (body.model !== undefined) cur.model = body.model;
    if (body.apiKey) cur.hasKey = true;
    return json(Object.assign({ saved: true }, settingsView()));
  }
  throw new Error('unexpected fetch: ' + method + ' ' + url);
};

const container2 = new El('div');
container2.dataset = {};
const api2 = Editor.mount(container2, { locale: 'en', fileName: 'settings.docx', settingsUrl: '/api/v1/settings/ai' });
// Shorthand for the card lookups below (the card grid re-renders on
// every switch, so lookups always re-query).
function settingsCardByName(name) {
  return container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes(name));
}
check('settings: editor mounts with a settingsUrl', container2.getAttribute('data-dock-state') === 'ready');
const gearBtns = container2.querySelectorAll('.dock-settings-btn');
check('settings: gear button in the title bar and the chat header', gearBtns.length === 2, `${gearBtns.length} gear button(s)`);
const settingsModal = container2.querySelector('.dock-settings');
check('settings: modal exists and starts closed', !!settingsModal && !settingsModal.classList.contains('on'));
gearBtns[0].dispatchEvent({ type: 'click' });
await waitFor(() => settingsModal.classList.contains('on'));
check('settings: gear opens the modal', settingsModal.classList.contains('on'));
const settingsInputs = container2.querySelectorAll('.dock-settings input');
await waitFor(() => container2.querySelectorAll('.dock-provider-card').length === 5);
check('settings: opening the modal loads settings from the server',
  settingsCalls.some((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET'));
const providerCards = container2.querySelectorAll('.dock-provider-card');
check('settings: provider cards render for all five providers, Claude included',
  providerCards.length === 5 && providerCards.some((c) => c.textContent.includes('Claude')));
const activeCard = providerCards.find((c) => c.classList.contains('active'));
check('settings: the saved provider (Hermes) is the active card',
  !!activeCard && activeCard.textContent.includes('Hermes'));
check('settings: cards show state (Hermes: active brain, OpenAI: needs a key, OpenCode: no key needed)',
  activeCard.textContent.includes('Active brain') &&
  providerCards.find((c) => c.textContent.includes('OpenAI')).textContent.includes('Needs a key') &&
  providerCards.find((c) => c.textContent.includes('OpenCode')).textContent.includes('No key needed'));
check('settings: base URL + model filled from the server',
  settingsInputs[0] && settingsInputs[0].value === 'http://localhost:8642/v1' &&
  settingsInputs[1] && settingsInputs[1].value === 'hermes-agent');
check('settings: key field starts empty (the key is never sent to the editor)',
  settingsInputs[2] && settingsInputs[2].value === '');
// One click on a card connects by itself: it probes FIRST, and only
// switches the brain when the probe passes.
const opencodeCard = providerCards.find((c) => c.textContent.includes('OpenCode'));
opencodeCard.dispatchEvent({ type: 'click' });
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.provider === 'opencode'));
check('settings: clicking a card probes the provider before switching',
  settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body && c.body.provider === 'opencode'));
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai' && c.method === 'POST' && c.body.provider === 'opencode'));
check('settings: after a passing probe, the card switches with a provider-only POST (one click, no key retyped)',
  settingsCalls.some((c) => c.url === '/api/v1/settings/ai' && c.method === 'POST' &&
    c.body && Object.keys(c.body).length === 1 && c.body.provider === 'opencode'));
await waitFor(() => settingsInputs[0].value === 'http://127.0.0.1:8080/v1');
check('settings: switching provider fills the stored base URL + model',
  settingsInputs[0].value === 'http://127.0.0.1:8080/v1' && settingsInputs[1].value === 'opencode/hy4-flash-free');
check('settings: auto-connect result says Connected + the brain name',
  container2.querySelector('.dock-settings .result').textContent.includes('Connected: OpenCode'));
check('settings: the previous brain card now shows its key is saved',
  container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('Hermes')).textContent.includes('Key saved'));
// Test connection with an empty key field: the probe must not carry a key.
const settingsBtns = container2.querySelectorAll('.dock-settings button');
const testBtn = settingsBtns.find((b) => b.textContent === 'Test connection');
testBtn.dispatchEvent({ type: 'click' });
// The auto-connect probe above carries only {provider}; the manual
// Test button carries the form values — find that one.
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.baseUrl));
const testCall = settingsCalls.filter((c) => c.url === '/api/v1/settings/ai/test').find((c) => c.body.baseUrl);
check('settings: test connection probes the selected provider',
  testCall && testCall.body.provider === 'opencode' && testCall.body.baseUrl === 'http://127.0.0.1:8080/v1');
check('settings: test sends no key when the field is empty', testCall && !('apiKey' in testCall.body));
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('Connection OK'));
check('settings: test result shows Connection OK + the model list',
  container2.querySelector('.dock-settings .result').textContent.includes('hermes-agent'));
// Save with a typed key: the key goes out once, then the field is cleared.
// (There are two POSTs by now — the card-click switch and this save —
// so the save is the one carrying the typed key.)
settingsInputs[2].value = 'typed-secret-1';
const saveBtn = settingsBtns.find((b) => b.textContent === 'Save');
saveBtn.dispatchEvent({ type: 'click' });
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai' && c.method === 'POST' && c.body.apiKey === 'typed-secret-1'));
const saveCall = settingsCalls.find((c) => c.url === '/api/v1/settings/ai' && c.method === 'POST' && c.body.apiKey === 'typed-secret-1');
check('settings: save posts the provider + the typed key',
  saveCall && saveCall.body.provider === 'opencode' && saveCall.body.apiKey === 'typed-secret-1');
await waitFor(() => settingsInputs[2].value === '');
check('settings: key field is cleared after save (never kept in the form)', settingsInputs[2].value === '');
check('settings: save result says Settings saved.',
  container2.querySelector('.dock-settings .result').textContent.includes('Settings saved.'));
// Clicking a provider without a stored key asks for the key once —
// it does NOT switch, and does not probe without a key.
const callsBeforeClaude = settingsCalls.length;
const claudeCard = container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('Claude'));
claudeCard.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('press Enter'));
check('settings: clicking a provider without a key asks for the key instead of switching',
  container2.querySelector('.dock-settings .result').textContent.includes('press Enter') &&
  settingsCalls.length === callsBeforeClaude);
check('settings: no probe and no switch happens before the key is given',
  !settingsCalls.slice(callsBeforeClaude).some((c) => c.url.includes('/settings/ai')));
// Typing the key and pressing Enter connects automatically: probe,
// then switch — no extra click.
settingsInputs[2].value = 'typed-claude-key';
settingsInputs[2].dispatchEvent({ type: 'keydown', key: 'Enter' });
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.provider === 'claude' && c.body.apiKey === 'typed-claude-key'));
check('settings: Enter in the key field probes with the typed key',
  settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.provider === 'claude' && c.body.apiKey === 'typed-claude-key'));
await waitFor(() => settingsInputs[0].value === 'https://api.anthropic.com/v1');
check('settings: auto-connect after the key switches to the Anthropic base URL + model',
  settingsInputs[0].value === 'https://api.anthropic.com/v1' && settingsInputs[1].value === 'claude-sonnet-5-5');
check('settings: auto-connect result says Connected: Claude',
  container2.querySelector('.dock-settings .result').textContent.includes('Connected: Claude'));
// Typing/pasting the key connects by itself once typing pauses — no
// Enter, no click. Custom still needs a key here.
const customCard = settingsCardByName('Custom');
customCard.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('press Enter'));
settingsInputs[2].value = 'debounced-custom-key';
settingsInputs[2].dispatchEvent({ type: 'input' });
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.provider === 'custom' && c.body.apiKey === 'debounced-custom-key'), 3000);
check('settings: typing/pasting the key probes automatically once typing pauses',
  settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.provider === 'custom' && c.body.apiKey === 'debounced-custom-key'));
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('Connected: Custom'));
check('settings: the paused-typing connect switches the brain by itself',
  container2.querySelector('.dock-settings .result').textContent.includes('Connected: Custom'));
// A failed probe does NOT switch the brain: the old brain stays, and
// the error names the provider that failed.
settingsTestFail = { error: 'provider error: HTTP 401' };
const hermesCard = container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('Hermes'));
const activeBeforeFail = container2.querySelectorAll('.dock-provider-card').find((c) => c.classList.contains('active')).textContent;
const callsBeforeFail = settingsCalls.length;
hermesCard.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('Could not connect'));
check('settings: a failed probe does not switch the brain',
  container2.querySelector('.dock-settings .result').textContent.includes('Could not connect') &&
  container2.querySelector('.dock-settings .result').textContent.includes('Hermes') &&
  !settingsCalls.slice(callsBeforeFail).some((c) => c.url === '/api/v1/settings/ai' && c.method === 'POST') &&
  container2.querySelectorAll('.dock-provider-card').find((c) => c.classList.contains('active')).textContent === activeBeforeFail);
settingsTestFail = null;
// ...and the next click, with the probe passing again, does switch.
const hermesCardRetry = container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('Hermes'));
hermesCardRetry.dispatchEvent({ type: 'click' });
await waitFor(() => settingsInputs[0].value === 'http://localhost:8642/v1');
check('settings: retry after a failure switches once the probe passes',
  settingsInputs[0].value === 'http://localhost:8642/v1' &&
  container2.querySelector('.dock-settings .result').textContent.includes('Connected: Hermes'));
// An unreachable local server says so and shows how to start it.
settingsTestFail = { error: 'cannot reach http://127.0.0.1:8080/v1 — is the server running? (connect ECONNREFUSED 127.0.0.1:8080)', unreachable: true };
const opencodeCard2 = container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('OpenCode'));
opencodeCard2.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('is the server running'));
check('settings: an unreachable server shows the run command from the provider hint',
  container2.querySelector('.dock-settings .result').textContent.includes('is the server running') &&
  container2.querySelector('.dock-settings .result').textContent.includes('OpenCode hint') &&
  settingsCardByName('OpenCode').textContent.includes('Server unreachable') &&
  container2.querySelectorAll('.dock-provider-card').find((c) => c.classList.contains('active')).textContent.includes('Hermes'));
settingsTestFail = null;
// A later failure that is NOT unreachable clears the mark: the card
// reports the newest probe, not the oldest.
settingsTestFail = { error: 'provider error: HTTP 401' };
const opencodeCardAgain = settingsCardByName('OpenCode');
opencodeCardAgain.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('Could not connect'));
check('settings: a non-unreachable failure clears the stale unreachable mark',
  container2.querySelector('.dock-settings .result').textContent.includes('provider error: HTTP 401') &&
  !settingsCardByName('OpenCode').textContent.includes('Server unreachable'));
settingsTestFail = null;
// A key typed for one provider is never spent on another: the pending
// key request belongs to the card that asked for it.
const openaiCard = settingsCardByName('OpenAI');
openaiCard.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('press Enter'));
settingsInputs[2].value = 'key-meant-for-openai';
const opencodeCard3 = settingsCardByName('OpenCode');
opencodeCard3.dispatchEvent({ type: 'click' });
await waitFor(() => settingsInputs[0].value === 'http://127.0.0.1:8080/v1');
check('settings: a key typed for one provider is not spent on another card',
  !settingsCalls.some((c) => c.body && c.body.apiKey === 'key-meant-for-openai') &&
  container2.querySelector('.dock-settings .result').textContent.includes('Connected: OpenCode'));
// A stray value in the key field is ignored by a stored-key click too.
settingsInputs[2].value = 'stray-key-not-for-hermes';
const callsBeforeStray = settingsCalls.length;
const hermesCard3 = settingsCardByName('Hermes');
hermesCard3.dispatchEvent({ type: 'click' });
await waitFor(() => settingsInputs[0].value === 'http://localhost:8642/v1');
check('settings: clicking a provider with a stored key ignores a stray value in the key field',
  !settingsCalls.slice(callsBeforeStray).some((c) => c.body && c.body.apiKey === 'stray-key-not-for-hermes'));
// The chat-header gear opens Settings too (second .dock-settings-btn).
const getsBefore = settingsCalls.filter((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET').length;
gearBtns[1].dispatchEvent({ type: 'click' });
await waitFor(() => settingsCalls.filter((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET').length > getsBefore);
check('settings: chat-header gear also opens the modal',
  settingsModal.classList.contains('on') &&
  settingsCalls.filter((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET').length > getsBefore);
// Env lock: with DOCK_AI_PROVIDER set, a card click saves the choice
// but the active brain stays the env provider — and the result says so.
settingsEnvLock = true;
const getsBeforeLock = settingsCalls.filter((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET').length;
gearBtns[0].dispatchEvent({ type: 'click' });
await waitFor(() => settingsCalls.filter((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET').length > getsBeforeLock);
// Wait until the reopened modal reflects the env-locked provider
// (Hermes active) — the click below must not race the GET response.
await waitFor(() => {
  const a = container2.querySelectorAll('.dock-provider-card').find((c) => c.classList.contains('active'));
  return !!a && a.textContent.includes('Hermes');
});
check('settings: reopening the modal clears the stale unreachable mark',
  !container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('OpenCode')).textContent.includes('Server unreachable'));
const claudeCard2 = container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('Claude'));
claudeCard2.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('Saved, but the active brain stays'));
check('settings: env-locked switch saves but reports the active brain stays the env provider',
  container2.querySelector('.dock-settings .result').textContent.includes('Saved, but the active brain stays') &&
  container2.querySelector('.dock-settings .result').textContent.includes('Hermes'));
const stillActive = container2.querySelectorAll('.dock-provider-card').find((c) => c.classList.contains('active'));
check('settings: the active card stays the env provider under an env lock',
  !!stillActive && stillActive.textContent.includes('Hermes'));
settingsEnvLock = false;
// Closing the modal cancels a pending auto-connect: typing a key,
// then closing before the pause elapses, must not probe or switch.
const openaiCard2 = settingsCardByName('OpenAI');
openaiCard2.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('press Enter'));
settingsInputs[2].value = 'key-typed-then-closed';
settingsInputs[2].dispatchEvent({ type: 'input' });
const closeBtn = settingsBtns.find((b) => b.textContent === 'Close');
closeBtn.dispatchEvent({ type: 'click' });
await new Promise((r) => setTimeout(r, 900));
check('settings: closing the modal cancels a pending auto-connect',
  !settingsModal.classList.contains('on') &&
  !settingsCalls.some((c) => c.body && c.body.apiKey === 'key-typed-then-closed'));

// --- Settings load failure: clear error + disabled Test/Save ------------
globalThis.fetch = async () => { throw new Error('network down'); };
const container3 = new El('div');
container3.dataset = {};
const api3 = Editor.mount(container3, { locale: 'en', fileName: 'settings-fail.docx', settingsUrl: '/api/v1/settings/ai' });
check('settings: editor mounts for the load-failure case', container3.getAttribute('data-dock-state') === 'ready');
const gear3 = container3.querySelectorAll('.dock-settings-btn')[0];
const modal3 = container3.querySelector('.dock-settings');
gear3.dispatchEvent({ type: 'click' });
await waitFor(() => container3.querySelector('.dock-settings .result').textContent.includes('Could not load settings'));
check('settings: load failure shows a clear error in the modal',
  container3.querySelector('.dock-settings .result').textContent.includes('Could not load settings: network down'));
const failBtns = container3.querySelectorAll('.dock-settings button');
const failTest = failBtns.find((b) => b.textContent === 'Test connection');
const failSave = failBtns.find((b) => b.textContent === 'Save');
check('settings: Test + Save are disabled when settings failed to load',
  failTest && failTest.disabled === true && failSave && failSave.disabled === true);
check('settings: modal still opens on load failure (with the error shown)',
  modal3.classList.contains('on'));

const failed = results.filter((r) => !r.ok);
console.log(`=== EDITOR: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
