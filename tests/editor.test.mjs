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
// Minimal window event registry: the editor listens for window resize, and
// the test drives it (Node's globalThis has no addEventListener).
const windowListeners = {};
globalThis.addEventListener = (type, fn) => { (windowListeners[type] = windowListeners[type] || []).push(fn); };
globalThis.removeEventListener = (type, fn) => {
  const arr = windowListeners[type] || [];
  const i = arr.indexOf(fn);
  if (i >= 0) arr.splice(i, 1);
};
globalThis.dispatchEvent = (ev) => {
  (windowListeners[ev.type] || []).slice().forEach((fn) => fn(ev));
  return true;
};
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

// --- fit-to-width: a narrow canvas scales the page down on load ------------
const container2 = new El('div');
container2.dataset = {};
const api2 = Editor.mount(container2, { locale: 'en', fileName: 'fit.docx' });
const canvas2 = container2.querySelector('.dock-canvas');
canvas2.clientWidth = 350; // a phone-width editor: Letter page (816px) cannot fit at 100%
canvas2.scrollWidth = 855; // layout width of the scaled pages wrapper: (100/0.41)% of 350
api2.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Halaman sempit.' }] }));
const pages2 = container2.querySelector('.dock-pages');
const zoomPct2 = container2.querySelector('.dock-zoom .item');
check('fit-to-width: narrow canvas scales the page down on load',
  /^scale\(0\.4\d*\)$/.test(pages2.style.transform || ''),
  pages2.style.transform || 'no transform');
check('fit-to-width: canvas is centred on the fitted page (not shifted right)',
  canvas2.scrollLeft === (canvas2.scrollWidth - canvas2.clientWidth) / 2,
  `scrollLeft=${canvas2.scrollLeft}`);
check('fit-to-width: zoom label shows the fitted percentage',
  zoomPct2 && zoomPct2.textContent === '41%',
  zoomPct2 ? zoomPct2.textContent : 'no zoom label');
check('fit-to-width: manual zoom is not overridden by a refit',
  (() => { api2.setZoom(1); api2.fitZoom(); return (pages2.style.transform || '') === ''; })(),
  pages2.style.transform || 'no transform');

// --- fit-to-width: wide canvas stays 100%, refit follows a resize -----------
const container3 = new El('div');
container3.dataset = {};
const api3 = Editor.mount(container3, { locale: 'en', fileName: 'fit3.docx' });
const canvas3 = container3.querySelector('.dock-canvas');
canvas3.clientWidth = 1200;
api3.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Lebar dulu.' }] }));
const pages3 = container3.querySelector('.dock-pages');
check('fit-to-width: wide canvas keeps zoom 100%',
  (pages3.style.transform || '') === '', pages3.style.transform || 'no transform');
canvas3.clientWidth = 350;
canvas3.scrollWidth = 855;
api3.fitZoom();
check('fit-to-width: refit after narrowing re-applies the fit',
  /^scale\(0\.4\d*\)$/.test(pages3.style.transform || ''),
  pages3.style.transform || 'no transform');
check('fit-to-width: refit centres the canvas on the fitted page',
  canvas3.scrollLeft === (canvas3.scrollWidth - canvas3.clientWidth) / 2,
  `scrollLeft=${canvas3.scrollLeft}`);

// --- fit-to-width: unmeasurable canvas (no layout) keeps zoom 100% ----------
const container4 = new El('div');
container4.dataset = {};
const api4 = Editor.mount(container4, { locale: 'en', fileName: 'fit4.docx' });
api4.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Tanpa ukuran.' }] }));
const pages4 = container4.querySelector('.dock-pages');
check('fit-to-width: unmeasurable canvas keeps zoom 100%',
  (pages4.style.transform || '') === '', pages4.style.transform || 'no transform');

// --- ribbon scroll fade: clipped ribbon groups advertise the scroll --------
const editorSrcText = fs.readFileSync(path.join(ROOT, 'editor', 'dock-anything.js'), 'utf8');
check('ribbon fade: CSS masks the ribbon right edge when more groups hide off-screen',
  editorSrcText.includes('.dock-ribbon.more') && editorSrcText.includes('mask-image'),
  'mask rule ' + (editorSrcText.includes('.dock-ribbon.more') ? 'present' : 'missing'));
check('ribbon fade: scroll/resize updates the fade class',
  typeof api.updateRibbonFade === 'function', 'typeof updateRibbonFade: ' + typeof api.updateRibbonFade);
if (typeof api.updateRibbonFade === 'function') {
  const container5 = new El('div');
  container5.dataset = {};
  const api5 = Editor.mount(container5, { locale: 'en', fileName: 'fade.docx' });
  const ribbon5 = container5.querySelector('.dock-ribbon');
  ribbon5.scrollWidth = 800; ribbon5.clientWidth = 350; ribbon5.scrollLeft = 0;
  api5.updateRibbonFade();
  check('ribbon fade: fade shows while more groups hide off-screen',
    ribbon5.classList.contains('more'), 'more=' + ribbon5.classList.contains('more'));
  ribbon5.scrollLeft = 450; // scrolled to the end: nothing more to the right
  api5.updateRibbonFade();
  check('ribbon fade: fade clears at the end of the scroll',
    !ribbon5.classList.contains('more'), 'more=' + ribbon5.classList.contains('more'));
}

// --- resize: narrowing the window refits; destroy removes the listener -----
const container6 = new El('div');
container6.dataset = {};
const api6 = Editor.mount(container6, { locale: 'en', fileName: 'resize.docx' });
const canvas6 = container6.querySelector('.dock-canvas');
canvas6.clientWidth = 1200;
api6.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Resize.' }] }));
const pages6 = container6.querySelector('.dock-pages');
check('resize: wide canvas keeps zoom 100%',
  (pages6.style.transform || '') === '', pages6.style.transform || 'no transform');
canvas6.clientWidth = 350;
canvas6.scrollWidth = 855;
globalThis.dispatchEvent(new Event('resize'));
check('resize: narrowing the window refits the page without an explicit call',
  /^scale\(0\.4\d*\)$/.test(pages6.style.transform || ''),
  pages6.style.transform || 'no transform');
api6.destroy();
canvas6.clientWidth = 1200;
globalThis.dispatchEvent(new Event('resize'));
check('resize: destroyed editor no longer refits (listener removed)',
  /^scale\(0\.4\d*\)$/.test(pages6.style.transform || ''),
  pages6.style.transform || 'no transform');

const failed = results.filter((r) => !r.ok);
console.log(`=== EDITOR: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
