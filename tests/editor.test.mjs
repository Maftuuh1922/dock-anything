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
    if (ev.target == null) ev.target = this;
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
  scrollIntoView() { /* no-op */ }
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

// --- select-all: Ctrl+A ------------------------------------------------------
// The editor's keydown handler lives on the mount element; the shim's
// dispatchEvent does not bubble, so dispatch directly on the container with
// a fake event. Selection/range are stubbed through the globals the editor
// reads (getSelection / document.createRange).
function firstTextNode(el) {
  if (el.nodeType === 3) return el;
  for (const c of el.childNodes || []) {
    const f = firstTextNode(c);
    if (f) return f;
  }
  return null;
}
const createdRanges = [];
documentShim.createRange = () => {
  const r = {
    selNode: null, endNode: null, endOffset: null, endContainer: null,
    selectNodeContents(n) {
      this.selNode = n; this.endContainer = n;
      this.endOffset = (n.childNodes || []).length;
    },
    setEnd(n, o) { this.endNode = n; this.endOffset = o; },
    setStart() {}, toString() { return ''; },
  };
  createdRanges.push(r);
  return r;
};
const selCalls = { removed: 0, added: [] };
function setFakeSelection(anchorNode) {
  globalThis.getSelection = () => ({
    anchorNode, rangeCount: anchorNode ? 1 : 0,
    removeAllRanges() { selCalls.removed++; },
    addRange(r) { selCalls.added.push(r); },
    getRangeAt() {
      return {
        startContainer: anchorNode, startOffset: 0,
        endContainer: anchorNode, endOffset: 0,
        toString() { return ''; },
      };
    },
    toString() { return ''; },
  });
}
function dispatchKey(key, ctrl, target) {
  let prevented = false;
  const ev = {
    type: 'keydown', key, ctrlKey: !!ctrl, metaKey: false,
    preventDefault() { prevented = true; },
  };
  if (target !== undefined) ev.target = target;
  container.dispatchEvent(ev);
  return prevented;
}

api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Paragraf satu.' },
  { type: 'paragraph', text: 'Paragraf dua.' },
  { type: 'paragraph', text: 'Paragraf tiga.' },
] }));
const selParas = container.querySelectorAll('.dock-p');
check('select-all fixture renders three paragraphs', selParas.length === 3, `${selParas.length} .dock-p`);

setFakeSelection(firstTextNode(selParas[0]));
selCalls.added.length = 0; createdRanges.length = 0;
const prevented1 = dispatchKey('a', true);
check('ctrl+a with caret in a paragraph selects the whole document',
  prevented1 && selCalls.added.length === 1 && createdRanges.length === 2 &&
  createdRanges[0].selNode === selParas[0] &&
  createdRanges[1].selNode === selParas[selParas.length - 1] &&
  createdRanges[0].endNode === selParas[selParas.length - 1],
  `prevented=${prevented1} added=${selCalls.added.length} ranges=${createdRanges.length}`);

// The reported bug: with focus on the editor shell/canvas (caret in no
// paragraph), Ctrl+A did nothing at all.
setFakeSelection(null);
selCalls.added.length = 0; createdRanges.length = 0;
const prevented2 = dispatchKey('a', true);
check('ctrl+a with no caret in any paragraph still selects the whole document',
  prevented2 && selCalls.added.length === 1 && createdRanges.length === 2,
  `prevented=${prevented2} added=${selCalls.added.length} ranges=${createdRanges.length}`);

// ...but typing in a form field must never be hijacked.
setFakeSelection(firstTextNode(selParas[0]));
selCalls.added.length = 0; createdRanges.length = 0;
const fakeInput = documentShim.createElement('input');
const prevented3 = dispatchKey('a', true, fakeInput);
check('ctrl+a inside a text input is left to the browser (no hijack)',
  !prevented3 && selCalls.added.length === 0 && createdRanges.length === 0,
  `prevented=${prevented3} added=${selCalls.added.length}`);

// Same for a textarea (e.g. a comment draft).
setFakeSelection(firstTextNode(selParas[0]));
selCalls.added.length = 0; createdRanges.length = 0;
const fakeTextarea = documentShim.createElement('textarea');
const prevented4 = dispatchKey('a', true, fakeTextarea);
check('ctrl+a inside a textarea is left to the browser (no hijack)',
  !prevented4 && selCalls.added.length === 0 && createdRanges.length === 0,
  `prevented=${prevented4} added=${selCalls.added.length}`);


// --- New file ---------------------------------------------------------------
function btnByTitle(title) {
  return container.querySelectorAll('.dock-btn').find((b) => b.title === title);
}
function docNameEl() { return container.querySelector('.dock-docname'); }
function modalEl() { return container.querySelector('.dock-modal'); }
function modalBtn(label) {
  return container.querySelectorAll('.dock-modal .dock-btn').find((b) => b.textContent === label);
}
function clickEl(b) { b.dispatchEvent({ type: 'click' }); }
function bodyParaTexts() {
  return DK.ops.allParagraphs(api.document).map((e) => DK.ops.paragraphText(e.block));
}
container.addEventListener('dock:new', (e) => events.push('new:' + (e.detail.template || 'blank')));

check('api.newDocument exists', typeof api.newDocument === 'function');

api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Dokumen lama satu.' },
  { type: 'paragraph', text: 'Dokumen lama dua.' },
  { type: 'paragraph', text: 'Dokumen lama tiga.' },
] }));
await api.newDocument();
check('new blank: one empty paragraph', bodyParaTexts().length === 1 && bodyParaTexts()[0] === '',
  JSON.stringify(bodyParaTexts()));
check('new blank: not dirty', api.dirty === false);
check('new blank: title becomes Untitled document', docNameEl().textContent === 'Untitled document',
  docNameEl().textContent);
check('new blank: dispatches dock:new', events.includes('new:blank'));
check('new blank: undo is reset (button disabled)',
  btnByTitle('Undo') && btnByTitle('Undo').disabled === true &&
  btnByTitle('Redo') && btnByTitle('Redo').disabled === true);

// History reset: an undoable edit first, then New must clear it.
clickEl(btnByTitle('Page Break'));
check('setup: page break makes undo available', btnByTitle('Undo').disabled === false);
await api.newDocument({ force: true });
check('new blank: undo/redo reset after an undoable edit',
  btnByTitle('Undo').disabled === true && btnByTitle('Redo').disabled === true);

// Selection + chat reset: state belonging to the old document must not survive New.
api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Dokumen lama.' }] }));
setFakeSelection(firstTextNode(container.querySelectorAll('.dock-p')[0]));
selCalls.removed = 0;
await api.newDocument({ force: true });
check('new blank: selection is cleared', selCalls.removed >= 1, `removed=${selCalls.removed}`);

// Chat reset: a message sent in the old doc is gone after New.
const chatFetch = globalThis.fetch;
globalThis.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ reply: 'Baik.' }) });
const chatInputEl = container.querySelector('.dock-chat-input input');
const chatSendBtn = container.querySelector('.dock-chat-input button');
const chatMsgsEl = container.querySelector('.dock-chat-msgs');
chatInputEl.value = 'Ringkaskan dokumen ini.';
clickEl(chatSendBtn);
await waitFor(() => chatMsgsEl.childNodes.length === 3);
check('setup: chat exchange is shown before New', chatMsgsEl.childNodes.length === 3,
  `${chatMsgsEl.childNodes.length} messages`);
globalThis.fetch = chatFetch;
await api.newDocument({ force: true });
check('new blank: chat history is reset',
  chatMsgsEl.childNodes.length === 1 &&
  chatMsgsEl.childNodes[0].textContent === 'Ask for a summary, word count, or an edit — e.g. replace "old" with "new".',
  `${chatMsgsEl.childNodes.length} messages`);

// Dirty check: Discard / Cancel / Save.
function makeDirtyDoc() {
  api.loadDoc(BLOCKS.build({ blocks: [
    { type: 'paragraph', text: 'Dokumen lama satu.' },
    { type: 'paragraph', text: 'Dokumen lama dua.' },
  ] }));
  container.querySelector('.dock-canvas').dispatchEvent({
    type: 'input', target: container.querySelector('.dock-p'),
  });
}
makeDirtyDoc();
check('setup: doc is dirty before New', api.dirty === true);
const newCountBefore = events.filter((e) => e === 'new:blank').length;
api.newDocument();
check('dirty: New asks first (confirm modal opens)', modalEl().classList.contains('on'));
check('dirty: doc untouched while asking', bodyParaTexts().length === 2);
clickEl(modalBtn('Discard'));
check('dirty: Discard opens a blank doc', bodyParaTexts().length === 1 && bodyParaTexts()[0] === '');
check('dirty: Discard clears the dirty flag', api.dirty === false);
check('dirty: Discard closes the modal', !modalEl().classList.contains('on'));
check('dirty: Discard dispatches dock:new',
  events.filter((e) => e === 'new:blank').length === newCountBefore + 1);

makeDirtyDoc();
api.newDocument();
clickEl(modalBtn('Cancel'));
check('dirty: Cancel keeps the old doc', bodyParaTexts().length === 2);
check('dirty: Cancel keeps the dirty flag', api.dirty === true);
check('dirty: Cancel dispatches no dock:new',
  events.filter((e) => e === 'new:blank').length === newCountBefore + 1);

// force skips the confirm entirely.
makeDirtyDoc();
const forceBefore = events.filter((e) => e === 'new:blank').length;
await api.newDocument({ force: true });
check('dirty: force skips the confirm modal', !modalEl().classList.contains('on'));
check('dirty: force opens a blank doc', bodyParaTexts().length === 1 && bodyParaTexts()[0] === '');
check('dirty: force dispatches dock:new',
  events.filter((e) => e === 'new:blank').length === forceBefore + 1);

makeDirtyDoc();
const dlBefore = events.filter((e) => e === 'download').length;
api.newDocument();
clickEl(modalBtn('Save'));
await waitFor(() => events.filter((e) => e === 'download').length === dlBefore + 1);
check('dirty: Save downloads the old doc first',
  events.filter((e) => e === 'download').length === dlBefore + 1);
check('dirty: Save then opens a blank doc', bodyParaTexts().length === 1);

// A failed save keeps the old document: New must not discard it.
makeDirtyDoc();
const origCreateObjectURL = URL.createObjectURL;
URL.createObjectURL = () => { throw new Error('no blob URLs'); };
const saveErrBefore = events.filter((e) => e.startsWith('error:')).length;
const savePromise = api.newDocument();
clickEl(modalBtn('Save'));
const saveResolved = await savePromise;
URL.createObjectURL = origCreateObjectURL;
check('dirty: failed Save keeps the old doc', bodyParaTexts().length === 2);
check('dirty: failed Save keeps the dirty flag', api.dirty === true);
check('dirty: failed Save reports an error',
  events.filter((e) => e.startsWith('error:')).length === saveErrBefore + 1);
check('dirty: failed Save resolves false', saveResolved === false, `saved=${saveResolved}`);

// Backdrop dismiss: clicking outside the modal resolves the New promise
// (a pending promise that never settles would hang the caller).
makeDirtyDoc();
const backdropPromise = api.newDocument();
modalEl().dispatchEvent({ type: 'click', target: modalEl() });
const backdropResolved = await Promise.race([
  backdropPromise,
  new Promise((r) => setTimeout(() => r('TIMEOUT'), 2000)),
]);
check('dirty: backdrop dismiss closes the modal', !modalEl().classList.contains('on'));
check('dirty: backdrop dismiss keeps the old doc', bodyParaTexts().length === 2);
check('dirty: backdrop dismiss resolves false', backdropResolved === false,
  `resolved=${backdropResolved}`);

// File panel: the New button wires through the same dirty check.
check('file panel: New button exists', !!btnByTitle('New'));
makeDirtyDoc();
clickEl(btnByTitle('New'));
check('file panel: New button asks when dirty', modalEl().classList.contains('on'));
clickEl(modalBtn('Discard'));
check('file panel: Discard from the button opens a blank doc', bodyParaTexts().length === 1);

// New from template (server round-trip stubbed).
const realFetch = globalThis.fetch;
const templateDoc = BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Invoice', style: 'Title' },
  { type: 'paragraph', text: 'Tagihan untuk layanan.' },
] });
const templateBytes = await DK.docx.serializeDocx(templateDoc);
const templateFetch = (url, opts) => {
  if (String(url).endsWith('/api/v1/templates')) {
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, templates: [
      { id: 'invoice', label: 'Faktur / invoice' }, { id: 'surat', label: 'Surat resmi' },
      { id: 'laporan', label: 'Laporan' }, { id: 'cv', label: 'CV' },
      { id: 'proposal', label: 'Proposal' }, { id: 'notulen', label: 'Notulen rapat' },
      { id: 'kontrak', label: 'Kontrak / perjanjian' }, { id: 'sop', label: 'SOP' },
    ] }) });
  }
  if (String(url).endsWith('/api/v1/templates/invoice')) {
    return Promise.resolve({
      // The real server names the file from the template title slug
      // (invoice's title is FAKTUR), not from the template id.
      ok: true, headers: { get: () => 'attachment; filename="faktur.docx"' },
      arrayBuffer: () => Promise.resolve(templateBytes.buffer.slice(0)),
    });
  }
  return Promise.reject(new Error('unexpected fetch: ' + url));
};
globalThis.fetch = templateFetch;

// The picker with a cold cache: a failed list fetch shows an error. This
// must run before any successful picker open, which caches the list.
globalThis.fetch = () => Promise.reject(new Error('server down'));
clickEl(btnByTitle('New from Template'));
await waitFor(() => {
  const menu = container.querySelector('.dock-menu');
  return menu && menu.textContent.includes('Could not load templates');
});
check('template picker: failed list fetch shows an error',
  container.querySelector('.dock-menu').textContent.includes('Could not load templates'));
clickEl(btnByTitle('New from Template')); // toggle the popover closed again
globalThis.fetch = templateFetch;

await api.newDocument({ template: 'invoice' });
check('new from template: loads the template doc', bodyParaTexts().includes('Invoice'),
  JSON.stringify(bodyParaTexts()));
check('new from template: title from the server filename', docNameEl().textContent === 'faktur',
  docNameEl().textContent);
check('new from template: dispatches dock:new with the template id',
  events.includes('new:invoice'));

// RFC 5987 filename* (non-ASCII names) is honoured over plain filename=.
globalThis.fetch = (url, opts) => {
  if (String(url).endsWith('/api/v1/templates/invoice')) {
    return Promise.resolve({
      ok: true,
      headers: { get: () => 'attachment; filename="faktur.docx"; filename*=UTF-8\'\'faktur%20baru.docx' },
      arrayBuffer: () => Promise.resolve(templateBytes.buffer.slice(0)),
    });
  }
  return templateFetch(url, opts);
};
await api.newDocument({ template: 'invoice' });
check('new from template: RFC 5987 filename* is honoured', docNameEl().textContent === 'faktur baru',
  docNameEl().textContent);
globalThis.fetch = templateFetch;

// Template picker: the File panel lists all eight templates.
clickEl(btnByTitle('New from Template'));
await waitFor(() => container.querySelectorAll('.dock-template-item').length === 8);
check('template picker: lists all eight templates',
  container.querySelectorAll('.dock-template-item').length === 8);
const invoiceItem = container.querySelectorAll('.dock-template-item')
  .find((b) => b.textContent.includes('Faktur'));
check('template picker: invoice item present', !!invoiceItem);
// Wait for the picker's own load to finish (the dock:new dispatch), not
// just for the word 'Invoice' — the previous template doc already contains
// it, so a text check alone returns at once and the load leaks into the
// next test.
const pickerNewBefore = events.filter((e) => e === 'new:invoice').length;
clickEl(invoiceItem);
await waitFor(() => events.filter((e) => e === 'new:invoice').length === pickerNewBefore + 1);
check('template picker: clicking a template loads it', bodyParaTexts().includes('Invoice'));

// The template list is cached after the first successful load: opening
// the picker again shows the list even when the server is down.
globalThis.fetch = () => Promise.reject(new Error('server down'));
clickEl(btnByTitle('New from Template'));
await waitFor(() => container.querySelectorAll('.dock-template-item').length === 8);
check('template picker: list is cached after a successful load',
  container.querySelectorAll('.dock-template-item').length === 8);
clickEl(btnByTitle('New from Template')); // toggle the popover closed again
globalThis.fetch = templateFetch;

// Dirty check also guards the template path.
makeDirtyDoc();
const invBefore = events.filter((e) => e === 'new:invoice').length;
api.newDocument({ template: 'invoice' });
check('dirty: template New asks first', modalEl().classList.contains('on'));
check('dirty: template doc untouched while asking', bodyParaTexts().length === 2);
clickEl(modalBtn('Discard'));
await waitFor(() => bodyParaTexts().includes('Invoice'));
check('dirty: Discard loads the template', bodyParaTexts().includes('Invoice'));
check('dirty: Discard dispatches dock:new with the template id',
  events.filter((e) => e === 'new:invoice').length === invBefore + 1,
  `${events.filter((e) => e === 'new:invoice').length} vs ${invBefore + 1}`);

// A failed template load keeps the current doc and reports an error.
globalThis.fetch = () => Promise.reject(new Error('server down'));
const errBefore = events.filter((e) => e.startsWith('error:')).length;
await api.newDocument({ template: 'invoice' });
check('new from template: failure keeps the current doc', bodyParaTexts().includes('Invoice'));
check('new from template: failure dispatches dock:error',
  events.filter((e) => e.startsWith('error:')).length === errBefore + 1);
globalThis.fetch = realFetch;

// --- Search: Find / Replace -------------------------------------------------
// Dialog buttons are real nodes; the dialog click handler is delegated, so
// dispatch the click on the dialog with the button as the target.
function dlgBtn(act) {
  return container.querySelectorAll('.dock-dialog .dock-btn').find((b) => b.getAttribute('data-act') === act);
}
function findCount() { return container.querySelector('.dock-find-count').textContent; }
function findDlg() { return container.querySelector('.dock-dialog'); }
function clickDlg(act) {
  findDlg().dispatchEvent({ type: 'click', target: dlgBtn(act) });
}
function findInput() { return container.querySelector('.find-in'); }
function replInput() { return container.querySelector('.repl-in'); }

api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Apel merah dan apel hijau.' },
  { type: 'paragraph', text: 'Apel lagi di sini, apel.' },
  { type: 'paragraph', text: 'Tidak ada buah itu.' },
] }));

// Title-bar Search opens the Find dialog (it used to be a dead pill).
check('search: title-bar Search opens the Find dialog',
  (() => {
    container.querySelector('.dock-search').dispatchEvent({ type: 'click' });
    return findDlg().classList.contains('on');
  })());
// The Search pill is keyboard-accessible (role=button + tabIndex).
clickDlg('close');
check('search: Enter on the title-bar Search opens the Find dialog',
  (() => {
    container.querySelector('.dock-search').dispatchEvent({ type: 'keydown', key: 'Enter' });
    return findDlg().classList.contains('on');
  })());
check('search: Space on the title-bar Search opens the Find dialog',
  (() => {
    clickDlg('close');
    container.querySelector('.dock-search').dispatchEvent({ type: 'keydown', key: ' ' });
    return findDlg().classList.contains('on');
  })());
check('search: ctrl+f opens the Find dialog',
  (() => {
    findDlg().classList.remove('on');
    dispatchKey('f', true);
    return findDlg().classList.contains('on');
  })());
check('search: ctrl+h opens the Find dialog',
  (() => {
    findDlg().classList.remove('on');
    dispatchKey('h', true);
    return findDlg().classList.contains('on');
  })());

findInput().value = 'apel';
clickDlg('next');
check('search: first next shows 1 / 4', findCount() === '1 / 4', findCount());
check('search: all four matches are highlighted',
  container.querySelectorAll('.dock-findmark').length === 4,
  `${container.querySelectorAll('.dock-findmark').length} marks`);
check('search: exactly one current match',
  container.querySelectorAll('.dock-findmark-current').length === 1);
clickDlg('next');
check('search: second next shows 2 / 4', findCount() === '2 / 4', findCount());
clickDlg('next');
clickDlg('next');
check('search: fourth next shows 4 / 4', findCount() === '4 / 4', findCount());
clickDlg('next');
check('search: next wraps around to 1 / 4', findCount() === '1 / 4', findCount());
clickDlg('prev');
check('search: prev from the first wraps to 4 / 4', findCount() === '4 / 4', findCount());
clickDlg('prev');
check('search: prev goes back to 3 / 4', findCount() === '3 / 4', findCount());

findInput().value = 'zzz';
clickDlg('next');
check('search: no match reports Not found', findCount() === 'Not found', findCount());
check('search: no match leaves no highlight',
  container.querySelectorAll('.dock-findmark').length === 0);

// Replace one: only the current match changes.
findInput().value = 'apel';
clickDlg('next'); // current = 1st 'Apel' in para 1
replInput().value = 'jeruk';
clickDlg('one');
check('search: replace one changes only the current match',
  bodyParaTexts()[0] === 'jeruk merah dan apel hijau.' && bodyParaTexts()[1] === 'Apel lagi di sini, apel.',
  JSON.stringify(bodyParaTexts()));
check('search: replace one moves to the next match', findCount() === '1 / 3', findCount());

// Replace all.
api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Apel merah dan apel hijau.' },
  { type: 'paragraph', text: 'Apel lagi di sini, apel.' },
] }));
findInput().value = 'apel';
replInput().value = 'jeruk';
clickDlg('all');
check('search: replace all removes every occurrence',
  bodyParaTexts().every((t) => !t.toLowerCase().includes('apel')),
  JSON.stringify(bodyParaTexts()));
check('search: replace all reports how many were replaced',
  findCount() === 'Replaced 4', findCount());
check('search: replace all inserts the replacement four times',
  bodyParaTexts().join(' ').split('jeruk').length - 1 === 4);

// Highlight never pollutes the model: flush keeps runs identical.
findInput().value = 'jeruk';
clickDlg('next');
const runsBefore = DK.ops.allParagraphs(api.document)[0].block.runs.length;
api.download(); // flush() runs synchronously inside download
check('search: highlight survives flush without splitting runs',
  DK.ops.allParagraphs(api.document)[0].block.runs.length === runsBefore,
  `${DK.ops.allParagraphs(api.document)[0].block.runs.length} vs ${runsBefore}`);
check('search: model text unchanged by highlighting',
  bodyParaTexts()[0] === 'jeruk merah dan jeruk hijau.');

// Typing in the document clears the highlight; closing the dialog too.
check('search: marks present before typing',
  container.querySelectorAll('.dock-findmark').length === 4);
container.querySelector('.dock-canvas').dispatchEvent({
  type: 'input', target: container.querySelector('.dock-p'),
});
check('search: typing clears the highlight',
  container.querySelectorAll('.dock-findmark').length === 0);
clickDlg('next');
check('search: marks return on the next find',
  container.querySelectorAll('.dock-findmark').length === 4);
clickDlg('close');
check('search: closing the dialog clears the highlight',
  container.querySelectorAll('.dock-findmark').length === 0 &&
  !findDlg().classList.contains('on'));

// Replacement containing the query is not re-found immediately.
api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Apel merah, apel hijau.' }] }));
api.find();
findInput().value = 'apel';
clickDlg('next'); // 1 / 2
replInput().value = 'apel-apel';
clickDlg('one');
check('search: replacement containing the query is not re-found',
  bodyParaTexts()[0] === 'apel-apel merah, apel hijau.' && findCount() === '3 / 3',
  `${bodyParaTexts()[0]} — ${findCount()}`);

// Empty replacement deletes the match.
api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Apel merah, apel hijau.' }] }));
findInput().value = 'apel';
clickDlg('next'); // 1 / 2
replInput().value = '';
clickDlg('one');
check('search: replace one with an empty string deletes the match',
  bodyParaTexts()[0] === ' merah, apel hijau.' && findCount() === '1 / 1',
  `${bodyParaTexts()[0]} — ${findCount()}`);

// Replace all with an empty string removes every remaining occurrence.
replInput().value = '';
clickDlg('all');
check('search: replace all with an empty string removes every occurrence',
  bodyParaTexts()[0] === ' merah,  hijau.' && findCount() === 'Replaced 1',
  `${bodyParaTexts()[0]} — ${findCount()}`);
clickDlg('close');

// --- Find highlight offsets -------------------------------------------------
// Match offsets are in searchable-text coordinates, but the paragraph DOM
// also holds text that is NOT searchable: list labels, tracked deletions,
// footnote/comment markers. The highlight must skip those subtrees or it
// lands on the wrong characters.
function markedTexts() {
  return container.querySelectorAll('.dock-findmark').map((m) => m.textContent);
}

// List paragraphs: the "1." label must not shift the highlight.
api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'list', ordered: true, items: ['Apel merah.', 'Apel hijau.'] },
] }));
check('setup: list labels render', container.querySelectorAll('.dock-listmark').length === 2,
  `${container.querySelectorAll('.dock-listmark').length} listmarks`);
api.find();
findInput().value = 'apel';
clickDlg('next');
check('search: highlight skips the list label',
  JSON.stringify(markedTexts().sort()) === JSON.stringify(['Apel', 'Apel']),
  JSON.stringify(markedTexts()));
clickDlg('close');

// Footnote marker before the match: the marker number must not shift it.
{
  const fnDoc = BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Awal Apel merah.' }] });
  const fnPara = DK.ops.allParagraphs(fnDoc)[0].block;
  fnPara.runs = [{ text: 'Awal ', footnoteId: 7 }, { text: 'Apel merah.' }];
  api.loadDoc(fnDoc);
}
check('setup: footnote marker renders', container.querySelectorAll('.dock-fnmark').length === 1,
  `${container.querySelectorAll('.dock-fnmark').length} fnmarks`);
api.find();
findInput().value = 'apel';
clickDlg('next');
check('search: highlight skips the footnote marker',
  JSON.stringify(markedTexts()) === JSON.stringify(['Apel']),
  JSON.stringify(markedTexts()));
clickDlg('close');

// Tracked deletion before the match: deleted text is not searchable.
{
  const trDoc = BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Apel jeruk merah.' }] });
  const trPara = DK.ops.allParagraphs(trDoc)[0].block;
  trPara.runs = [{ text: 'Apel ', delAuthor: 'Raja' }, { text: 'jeruk merah.' }];
  api.loadDoc(trDoc);
}
api.find();
findInput().value = 'merah';
clickDlg('next');
check('search: highlight skips tracked-deleted text',
  findCount() === '1 / 1' && JSON.stringify(markedTexts()) === JSON.stringify(['merah']),
  `${findCount()} — ${JSON.stringify(markedTexts())}`);
clickDlg('close');

// --- New resets Find state --------------------------------------------------
// After New, no stale count, query, marks or open dialog may survive.
api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Apel merah.' }] }));
api.find();
findInput().value = 'apel';
clickDlg('next');
check('setup: find shows a count before New', findCount() === '1 / 1', findCount());
await api.newDocument({ force: true });
check('new blank: Find dialog is closed', !findDlg().classList.contains('on'));
check('new blank: Find count is cleared', findCount() === '');
check('new blank: Find query is cleared', findInput().value === '');
check('new blank: Find marks are cleared',
  container.querySelectorAll('.dock-findmark').length === 0);

// --- Word parity: dead buttons + daily basics -------------------------------
// Every visible control must work. Each feature is guarded so a missing
// button records a FAIL instead of aborting the suite.
function tbtn(label) {
  return container.querySelectorAll('.dock-tbtn').find((b) => b.textContent === label);
}
function promptInputEl() { return container.querySelector('.dock-prompt-input'); }

// Subtitle style chip (existed in I18N/CSS, missing from the style chips).
check('parity: Subtitle style chip exists',
  container.querySelectorAll('.dock-stylechip').some((b) => b.textContent === 'Subtitle'));

// Help -> Shortcuts shows the real shortcuts, not the About text.
const shortcutsBtn = btnByTitle('Keyboard shortcuts');
check('parity: Shortcuts button exists', !!shortcutsBtn);
if (shortcutsBtn) {
  clickEl(shortcutsBtn);
  const body = container.querySelector('.dock-modal p').textContent;
  check('parity: Shortcuts lists real shortcuts',
    body.includes('Ctrl+A') && body.includes('Ctrl+F') && body.includes('Ctrl+S'), body.slice(0, 80));
  check('parity: Shortcuts body names the undo shortcut',
    body.includes('Ctrl+Z undo'), body.slice(0, 80));
  clickEl(modalBtn('OK'));
}

// Comments: title-bar button opens a panel; add + list a comment.
api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Paragraf untuk komentar.' },
  { type: 'paragraph', text: 'Paragraf kedua.' },
] }));
setFakeSelection(firstTextNode(container.querySelectorAll('.dock-p')[0]));
const commentsBtn = tbtn('Comments');
check('parity: Comments button exists', !!commentsBtn);
if (commentsBtn) {
  clickEl(commentsBtn);
  const pop = container.querySelector('.dock-pop.on');
  check('parity: Comments opens a panel', !!pop);
  const cInput = container.querySelector('.dock-comment-input');
  check('parity: comments panel has an input', !!cInput);
  if (cInput) {
    cInput.value = 'Perbaiki bagian ini.';
    const addBtn = container.querySelectorAll('.dock-pop.on .dock-btn')
      .find((b) => b.textContent === 'Add');
    clickEl(addBtn);
    check('parity: adding a comment stores it',
      (api.document.comments || []).length === 1 &&
      DK.ops.commentText(api.document, api.document.comments[0].id) === 'Perbaiki bagian ini.',
      JSON.stringify((api.document.comments || []).map((c) => DK.ops.commentText(api.document, c.id))));
    clickEl(commentsBtn);
    check('parity: comments panel lists the comment',
      container.querySelectorAll('.dock-comment-item').length === 1 &&
      container.querySelector('.dock-comment-item').textContent.includes('Perbaiki bagian ini.'));
  }
}

// Editing mode: switch Editing / Reviewing (track changes).
const editingBtn = tbtn('Editing');
check('parity: Editing mode button exists', !!editingBtn);
if (editingBtn) {
  clickEl(editingBtn);
  const reviewOpt = container.querySelectorAll('.dock-pop.on button')
    .find((b) => b.textContent.includes('Reviewing'));
  check('parity: mode menu offers Reviewing', !!reviewOpt);
  if (reviewOpt) {
    clickEl(reviewOpt);
    check('parity: Reviewing turns track changes on',
      btnByTitle('Track Changes').getAttribute('aria-pressed') === 'true');
    check('parity: mode button shows Reviewing', editingBtn.textContent === 'Reviewing');
    clickEl(editingBtn);
    const editOpt = container.querySelectorAll('.dock-pop.on button')
      .find((b) => b.textContent.includes('Editing'));
    clickEl(editOpt);
    check('parity: Editing turns track changes off',
      btnByTitle('Track Changes').getAttribute('aria-pressed') === 'false');
  }
}

// Tracked replace: with Reviewing on, Replace marks the insertion and
// keeps the replaced text as a tracked deletion (rendered as <ins>/<del>).
clickEl(editingBtn);
const reviewOpt2 = container.querySelectorAll('.dock-pop.on button')
  .find((b) => b.textContent.includes('Reviewing'));
clickEl(reviewOpt2);
api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Apel merah.' }] }));
api.find();
findInput().value = 'apel';
clickDlg('next');
replInput().value = 'jeruk';
clickDlg('one');
const trackedRuns = DK.ops.allParagraphs(api.document)[0].block.runs;
check('parity: tracked replace stores the insertion with an author',
  trackedRuns.some((r) => r.text === 'jeruk' && r.insAuthor),
  JSON.stringify(trackedRuns.map((r) => [r.text, r.insAuthor, r.delAuthor])));
check('parity: tracked replace stores the deletion with an author',
  trackedRuns.some((r) => r.text === 'Apel' && r.delAuthor),
  JSON.stringify(trackedRuns.map((r) => [r.text, r.insAuthor, r.delAuthor])));
const trackedParaEl = container.querySelectorAll('.dock-p')[0];
// Tracked runs render as spans, not <ins>/<del> elements.
check('parity: tracked replace renders the insertion as .dock-ins',
  !!trackedParaEl.querySelector('.dock-ins') && trackedParaEl.querySelector('.dock-ins').textContent === 'jeruk');
check('parity: tracked replace renders the deletion as .dock-del',
  !!trackedParaEl.querySelector('.dock-del') && trackedParaEl.querySelector('.dock-del').textContent === 'Apel');
clickEl(editingBtn);
const editOpt2 = container.querySelectorAll('.dock-pop.on button')
  .find((b) => b.textContent.includes('Editing'));
clickEl(editOpt2);
check('parity: tracking is off again after the tracked replace',
  btnByTitle('Track Changes').getAttribute('aria-pressed') === 'false');
clickDlg('close');

// Share: copies the link, or shows it when the clipboard is unavailable.
const realLocation = globalThis.location;
globalThis.location = { href: 'https://example.test/dokumen.docx' };
const shareBtn = tbtn('Share');
check('parity: Share button exists', !!shareBtn);
if (shareBtn) {
  clickEl(shareBtn);
  check('parity: Share shows the document link when clipboard is unavailable',
    modalEl().classList.contains('on') &&
    container.querySelector('.dock-modal p').textContent.includes('https://example.test/dokumen.docx'));
  clickEl(modalBtn('OK'));
}
globalThis.location = realLocation;

// Insert footnote (prompt for the text, marker lands in the paragraph).
const footnoteBtn = btnByTitle('Footnote');
check('parity: Footnote button exists', !!footnoteBtn);
if (footnoteBtn) {
  clickEl(footnoteBtn);
  check('parity: Footnote asks for the text', !!promptInputEl() && modalEl().classList.contains('on'));
  promptInputEl().value = 'Catatan kaki tes.';
  clickEl(modalBtn('OK'));
  // addFootnote also creates Word's two special separator footnotes (id 0, 1);
  // only the real one counts here.
  const fns = (api.document.footnotes || []).filter((f) => !f.special);
  check('parity: footnote is stored', fns.length === 1, `${fns.length} footnote(s)`);
  if (fns.length) {
    check('parity: footnote text is kept', DK.ops.footnoteText(api.document, fns[0].id) === 'Catatan kaki tes.');
  }
  check('parity: paragraph carries the footnote marker',
    DK.ops.allParagraphs(api.document)[0].block.runs.some((r) => r.footnoteId !== undefined && r.footnoteId !== null));
}

// Insert hyperlink: selection gets the link; empty paragraph inserts it.
const linkBtn = btnByTitle('Link');
check('parity: Link button exists', !!linkBtn);
if (linkBtn) {
  // Anchor the fake selection on the live paragraph: the test must not
  // depend on whatever selection an earlier test left behind (a stale
  // anchor makes linkCmd find no paragraph at all).
  setFakeSelection(container.querySelectorAll('.dock-p')[0]);
  clickEl(linkBtn);
  promptInputEl().value = 'https://example.test';
  clickEl(modalBtn('OK'));
  check('parity: link is applied to the paragraph runs',
    DK.ops.allParagraphs(api.document)[0].block.runs
      .filter((r) => (r.text || '').length).every((r) => r.link === 'https://example.test'),
    JSON.stringify(DK.ops.allParagraphs(api.document)[0].block.runs.map((r) => r.link)));
  api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: '' }] }));
  // The empty paragraph has no text node: anchor the fake selection on the
  // paragraph element itself.
  setFakeSelection(container.querySelectorAll('.dock-p')[0]);
  clickEl(linkBtn);
  promptInputEl().value = 'https://example.test';
  clickEl(modalBtn('OK'));
  const linkRuns = DK.ops.allParagraphs(api.document)[0].block.runs;
  check('parity: link with no selection inserts a linked run',
    linkRuns.length === 1 && linkRuns[0].text === 'https://example.test' &&
    linkRuns[0].link === 'https://example.test',
    JSON.stringify(linkRuns));

  // Link on an empty paragraph that holds a footnote marker keeps the marker.
  api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: '' }] }));
  setFakeSelection(container.querySelectorAll('.dock-p')[0]);
  clickEl(footnoteBtn);
  promptInputEl().value = 'Catatan untuk tautan.';
  clickEl(modalBtn('OK'));
  check('setup: footnote marker is on the empty paragraph',
    DK.ops.allParagraphs(api.document)[0].block.runs
      .some((r) => r.footnoteId !== undefined && r.footnoteId !== null));
  clickEl(linkBtn);
  promptInputEl().value = 'https://example.test';
  clickEl(modalBtn('OK'));
  const linkRuns2 = DK.ops.allParagraphs(api.document)[0].block.runs;
  check('parity: link on a marked empty paragraph keeps the marker',
    linkRuns2.some((r) => r.text === 'https://example.test' && r.link === 'https://example.test') &&
    linkRuns2.some((r) => r.footnoteId !== undefined && r.footnoteId !== null),
    JSON.stringify(linkRuns2));
}

// Table of Contents: insert, then update after a heading changes.
api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'h1', text: 'Bab Satu' },
  { type: 'paragraph', text: 'Isi bab satu.' },
  { type: 'h2', text: 'Bab Dua' },
  { type: 'paragraph', text: 'Isi bab dua.' },
] }));
const tocBtn = btnByTitle('Table of Contents');
check('parity: Table of Contents button exists', !!tocBtn);
if (tocBtn) {
  clickEl(tocBtn);
  check('parity: TOC is inserted', !!api.document.toc,
    api.document.toc ? `${api.document.toc.entryIds.length} entries` : 'no toc');
  check('parity: TOC lists both headings',
    api.document.toc && api.document.toc.entryIds.length === 2);
  // Rename a heading through the DOM (like a user typing), then update the TOC.
  const headEl = container.querySelectorAll('.dock-p').find((p) => p.textContent === 'Bab Satu');
  check('parity: heading paragraph found for the rename', !!headEl);
  if (headEl) headEl.textContent = 'Bab Satu (Revisi)';
  clickEl(tocBtn);
  const entries = DK.ops.tocEntries(api.document);
  check('parity: TOC updates after a heading is renamed',
    entries.some((e) => e.text === 'Bab Satu (Revisi)'), JSON.stringify(entries.map((e) => e.text)));
}

// --- Audit: every visible button must be wired --------------------------------
// Every ribbon/title-bar button and style chip present in the DOM must have
// a click handler — its own listener, or the Find dialog's delegated one
// (the dialog buttons have no listener of their own). A button with no
// handler is a dead button. Popovers rebuild on open, so their buttons are
// covered once opened (the suite opens the File, Comments, Editing and
// template popovers above).
{
  const hasOwnClick = (b) =>
    (b._listeners && b._listeners.click && b._listeners.click.length > 0) ||
    typeof b.onclick === 'function';
  const insideFindDialog = (b) => {
    let n = b.parentNode;
    while (n) {
      if (n.classList && n.classList.contains('dock-dialog')) return true;
      n = n.parentNode;
    }
    return false;
  };
  const btns = [
    ...container.querySelectorAll('.dock-btn'),
    ...container.querySelectorAll('.dock-tbtn'),
    ...container.querySelectorAll('.dock-stylechip'),
  ];
  const dead = btns.filter((b) => !hasOwnClick(b) && !insideFindDialog(b))
    .map((b) => b.title || b.textContent || b.className);
  check('audit: every button has a click handler', dead.length === 0,
    dead.length ? `dead: ${dead.join(', ')}` : `${btns.length} buttons checked`);
  check('audit: buttons enumerated', btns.length >= 30, `${btns.length} buttons`);
}

const failed = results.filter((r) => !r.ok);
console.log(`=== EDITOR: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
