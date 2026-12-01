/*
 * DockAnything — organisational memory index (Fase 5, ticket #11).
 *
 * The Index (GLOSSARY.md) is the local store of facts extracted from every
 * Document in a workspace — content, parties, dates, clauses, verify
 * results, past problems — rebuilt by `dock index`. Precedent warnings and
 * cross-document audit (ticket #12) are queries over this store, never
 * scans of raw files at query time.
 *
 * Store schema (settled here; see docs/adr/0005-index-store.md):
 *
 *   {
 *     "version": 1,
 *     "tool": "dock-anything",
 *     "workspace": "<absolute workspace path>",
 *     "indexedAt": "<ISO timestamp of this build>",
 *     "documents": [ <entry>, ... ]          // sorted by path
 *   }
 *
 *   entry = {
 *     "path": "kontrak.docx",                // relative to workspace, / separators
 *     "bytes": 1234, "sha256": "<hex>", "mtimeMs": 1234567890,
 *     "indexedAt": "<ISO timestamp this entry was (re)built>",
 *     "title": "Kontrak Kerja Sama",         // Title style, else first heading/paragraph
 *     "content": "<full effective text>",     // tracked deletions excluded, like verify
 *     "blocks": 12, "paragraphs": 10, "tables": 1, "words": 100,
 *     "parties": [{ "name": "PT Senja", "mentions": 2, "blocks": ["dk1"] }],
 *     "dates": [{ "date": "2026-12-01", "raw": "1 Desember 2026",
 *                 "label": "issue"|"due"|null, "blockId": "dk1",
 *                 "text": "Tanggal terbit: 1 Desember 2026" }],
 *     "clauses": [{ "number": "1", "kind": "pasal",
 *                   "text": "Pasal 1 ...", "blockId": "dk2" }],
 *     "references": [{ "value": "KTR/2026/001", "blocks": ["dk3"] }],
 *     "verify": { "ok": true, "checks": [ ... ] },   // full verifyDoc result
 *     "problems": [{ "check": "...", "detail": "...", "blocks": [...] }]
 *   }
 *
 * A document that cannot be parsed is still recorded, honestly, with
 * `verify: null`, a `parseError`, and one `problems` entry
 * ({ check: "parse" }) — the index never silently drops a file it saw.
 * `problems` are the failing checks of the latest verify run: the
 * document's past problems, as recorded by the index.
 *
 * Incremental update: a file whose SHA-256 matches the stored entry is
 * kept verbatim (same `indexedAt`, same facts); changed and new files are
 * re-indexed; files gone from the workspace drop out, so no stale entries
 * survive a re-index. `--force` rebuilds every entry. The store is written
 * atomically (tmp file + rename), like the project store in lib/session.js.
 *
 * Zero runtime dependencies.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERIFY = require('./verify');

// Load the browser-style engine into this process.
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  // eslint-disable-next-line no-new-func
  new Function(fs.readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

const INDEX_VERSION = 1;
const DEFAULT_FILENAME = '.dock-index.json';
const MAX_CLAUSE_TEXT = 500;
const MAX_DATE_TEXT = 120;

/** Date-shaped substrings worth feeding to VERIFY.parseDate. */
const DATE_CANDIDATE = /(\d{4}-\d{2}-\d{2})|(\d{1,2}\s+[A-Za-zÀ-ÿ]+\s+\d{4})|(\d{1,2}[/-]\d{1,2}[/-]\d{4})/g;
/** Same label words verify.js uses to find the issue/due date pair. */
const ISSUE_LABEL = /\b(tanggal terbit|issue date|tanggal faktur|tanggal\s*:|diterbitkan)/i;
const DUE_LABEL = /\b(jatuh tempo|due date|tenggat|batas pembayaran|batas waktu)/i;
/** A clause is a paragraph that STARTS with its number — same rule as verify.js. */
const CLAUSE_START = /^\s*(pasal|clause)\s+(\d+[a-z]?)\b/i;

function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/** Text of a paragraph as it will read once tracked changes are accepted. */
function paraText(block) {
  return (block.runs || []).filter((r) => !r.delAuthor).map((r) => r.text || '').join('');
}

function lastMatchPos(re, text) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  let pos = -1;
  let m;
  while ((m = g.exec(text))) pos = m.index;
  return pos;
}

/** Classify a date found in `text` at `at`: issue / due by the label before it. */
function dateLabel(text, at) {
  const before = text.slice(0, at);
  const issueAt = lastMatchPos(ISSUE_LABEL, before);
  const dueAt = lastMatchPos(DUE_LABEL, before);
  if (dueAt > issueAt) return 'due';
  if (issueAt >= 0) return 'issue';
  return null;
}

/**
 * Extract the index facts from an already-parsed doc model. Pure: no I/O,
 * no verify run — the caller pairs this with VERIFY.verifyDoc.
 */
function extractFacts(doc) {
  const allParas = DK.ops.allParagraphs(doc);
  const tables = doc.blocks.filter((b) => b.type === 'table');
  const content = allParas.map((e) => paraText(e.block)).join('\n').trim();

  let title = null;
  for (const { block } of allParas) {
    const text = paraText(block).trim();
    if (!text) continue;
    if (block.style === 'Title') { title = text; break; }
    if (title === null && block.style === 'Heading1') title = text;
  }
  if (title === null) {
    const first = allParas.map((e) => paraText(e.block).trim()).find((t) => t);
    title = first ? first.slice(0, MAX_DATE_TEXT) : null;
  }

  // Parties: the canonical party matcher lives in verify.js, so the index
  // and the party-consistency check can never disagree about a name. The
  // raw match can carry end-of-sentence punctuation ("PT Maju.") — strip
  // it for the display name, the way verify.js strips it for matching.
  const partyByNorm = new Map();
  for (const m of VERIFY.collectPartyMentions(doc)) {
    if (!partyByNorm.has(m.norm)) {
      partyByNorm.set(m.norm, {
        name: m.name.replace(/[.,;:!?)\]"'’]+$/g, '').trim(),
        mentions: 0,
        blocks: [],
      });
    }
    const p = partyByNorm.get(m.norm);
    p.mentions++;
    if (!p.blocks.includes(m.blockId)) p.blocks.push(m.blockId);
  }

  const dates = [];
  const seenDates = new Set();
  for (const { block } of allParas) {
    const text = paraText(block);
    if (!text.trim()) continue;
    DATE_CANDIDATE.lastIndex = 0;
    let m;
    while ((m = DATE_CANDIDATE.exec(text))) {
      const date = VERIFY.parseDate(m[0]);
      if (!date) continue;
      const iso = date.toISOString().slice(0, 10);
      const key = iso + '@' + block.id;
      if (seenDates.has(key)) continue;
      seenDates.add(key);
      dates.push({
        date: iso,
        raw: m[0],
        label: dateLabel(text, m.index),
        blockId: block.id,
        text: text.trim().slice(0, MAX_DATE_TEXT),
      });
    }
  }

  const clauses = [];
  for (const { block } of allParas) {
    const text = paraText(block);
    const m = CLAUSE_START.exec(text);
    if (!m) continue;
    clauses.push({
      number: m[2],
      kind: m[1].toLowerCase(),
      text: text.trim().slice(0, MAX_CLAUSE_TEXT),
      blockId: block.id,
    });
  }

  // References: same collector verify.js uses for the duplicate check.
  const refByValue = new Map();
  for (const r of VERIFY.collectReferences(doc)) {
    if (!refByValue.has(r.value)) refByValue.set(r.value, { value: r.value, blocks: [] });
    const entry = refByValue.get(r.value);
    if (!entry.blocks.includes(r.blockId)) entry.blocks.push(r.blockId);
  }

  return {
    title,
    content,
    blocks: doc.blocks.length,
    paragraphs: allParas.length,
    tables: tables.length,
    words: DK.ops.wordCount(doc).words,
    parties: [...partyByNorm.values()],
    dates,
    clauses,
    references: [...refByValue.values()],
  };
}

/** Index one .docx file: parse, extract facts, run verify. Never throws. */
async function indexDocument(absFile, relPath) {
  const bytes = fs.readFileSync(absFile);
  const stat = fs.statSync(absFile);
  const now = new Date().toISOString();
  const base = {
    path: relPath,
    bytes: bytes.length,
    sha256: sha256(bytes),
    mtimeMs: stat.mtimeMs,
    indexedAt: now,
  };
  let doc;
  try {
    doc = await DK.docx.parseDocx(new Uint8Array(bytes));
  } catch (e) {
    return Object.assign(base, {
      title: path.basename(relPath, '.docx'),
      content: '',
      blocks: 0, paragraphs: 0, tables: 0, words: 0,
      parties: [], dates: [], clauses: [], references: [],
      verify: null,
      parseError: e.message,
      problems: [{ check: 'parse', detail: e.message, blocks: [] }],
    });
  }
  // The parse itself is check 1 of verifyFile; it passed, so the stored
  // verify result carries it — same shape `dock verify` reports.
  const verified = VERIFY.verifyDoc(doc, relPath);
  verified.checks.unshift({
    name: 'zip + document.xml parse', ok: true, evidence: { blocks: [], sources: [] },
  });
  const problems = verified.checks.filter((c) => !c.ok).map((c) => ({
    check: c.name,
    detail: c.detail || '',
    blocks: (c.evidence && c.evidence.blocks) || [],
  }));
  const facts = extractFacts(doc);
  return Object.assign(base, facts, {
    title: facts.title || path.basename(relPath, '.docx'),
    verify: verified,
    problems,
  });
}

/** Every .docx under `dir`, recursively, as workspace-relative / paths. */
function listDocxFiles(dir) {
  const out = [];
  const skip = (name) => name.startsWith('.') || name === 'node_modules';
  const walk = (d, rel) => {
    for (const name of fs.readdirSync(d).sort()) {
      if (skip(name)) continue;
      const abs = path.join(d, name);
      const st = fs.statSync(abs);
      const relPath = rel ? `${rel}/${name}` : name;
      if (st.isDirectory()) walk(abs, relPath);
      else if (st.isFile() && /\.docx$/i.test(name)) out.push(relPath);
    }
  };
  walk(dir, '');
  return out.sort();
}

/** Read and validate an index store file. Throws on missing/invalid/wrong version. */
function loadIndex(file) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`index not found: ${file}`);
  let store;
  try {
    store = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (e) {
    throw new Error(`index is not valid JSON: ${file} (${e.message})`);
  }
  if (!store || typeof store !== 'object' || store.version !== INDEX_VERSION) {
    throw new Error(`index version ${store && store.version} not supported (expected ${INDEX_VERSION}): ${file}`);
  }
  if (!Array.isArray(store.documents)) throw new Error(`index is missing its documents: ${file}`);
  return store;
}

function saveIndex(store, file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  writeAtomic(path.resolve(file), JSON.stringify(store, null, 2) + '\n');
}

/**
 * Build (or rebuild) the index for a workspace directory.
 * `opts`: { out (store path, default <workspace>/.dock-index.json),
 *           force (re-index every file, ignore stored hashes) }.
 * Returns { store, summary }.
 */
async function buildIndex(workspace, opts) {
  const o = opts || {};
  const wsAbs = path.resolve(workspace);
  if (!fs.existsSync(wsAbs) || !fs.statSync(wsAbs).isDirectory()) {
    throw new Error(`workspace is not a directory: ${workspace}`);
  }
  const outAbs = o.out ? path.resolve(o.out) : path.join(wsAbs, DEFAULT_FILENAME);

  let previous = null;
  try {
    const old = loadIndex(outAbs);
    if (old.workspace === wsAbs) previous = old;
  } catch (e) { /* no usable previous store — full index */ }
  const prevByPath = new Map((previous ? previous.documents : []).map((d) => [d.path, d]));

  const files = listDocxFiles(wsAbs);
  const documents = [];
  let indexed = 0;
  let unchanged = 0;
  let errors = 0;
  for (const rel of files) {
    const abs = path.join(wsAbs, ...rel.split('/'));
    const prev = prevByPath.get(rel);
    if (!o.force && prev && prev.sha256) {
      const hash = sha256(fs.readFileSync(abs));
      if (hash === prev.sha256) { documents.push(prev); unchanged++; continue; }
    }
    const entry = await indexDocument(abs, rel);
    if (entry.parseError) errors++;
    documents.push(entry);
    indexed++;
  }
  documents.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const removed = [...prevByPath.keys()].filter((p) => !files.includes(p)).length;

  const store = {
    version: INDEX_VERSION,
    tool: 'dock-anything',
    workspace: wsAbs,
    indexedAt: new Date().toISOString(),
    documents,
  };
  saveIndex(store, outAbs);
  return {
    store,
    summary: {
      workspace: wsAbs,
      out: outAbs,
      total: documents.length,
      indexed,
      unchanged,
      removed,
      errors,
      indexedAt: store.indexedAt,
    },
  };
}

module.exports = {
  INDEX_VERSION,
  DEFAULT_FILENAME,
  buildIndex,
  loadIndex,
  saveIndex,
  listDocxFiles,
  extractFacts,
  indexDocument,
};
