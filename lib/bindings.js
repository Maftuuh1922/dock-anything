/*
 * DockAnything — data bindings (Fase 3, ticket #7).
 *
 * A Binding maps one Block (a table cell or a paragraph) to a data Source
 * — a JSON/CSV file, a URL, or command output — so the block's content
 * follows its source. `dock bind` creates one; `dock refresh` re-resolves
 * every binding, rewrites the model, and re-runs verification (lib/verify.js).
 *
 * Wire shape (GLOSSARY.md gap, settled here — see docs/adr/0006):
 *
 *   doc.bindings = {
 *     version: 1,
 *     bindings: [{
 *       blockId: "dk5",                    // block id at bind time (display + hint)
 *       target: {                          // stable locator (see below)
 *         kind: "paragraph" | "cell",
 *         index: 4,                        // index in doc.blocks at bind time
 *         style: "Heading1" | null,        // paragraph fingerprint
 *         row: 1, col: 1,                  // cell only, 0-based, header is row 0
 *         header: "Item | Jumlah",         // cell only, table fingerprint
 *         text: "100000"                   // first 80 chars of the block's text
 *       },
 *       source: { kind, ref, path? | row?, column? },
 *       boundAt: "2026-12-02T…",           // ISO timestamp of the bind
 *       lastValue: "100000"                // value written by the last bind/refresh
 *     }]
 *   }
 *
 * Sources:
 *   { kind: "json",    ref: "data.json", path: "total" }        // dot path into JSON
 *   { kind: "csv",     ref: "po.csv", row: 0, column: "Harga" } // data row 0, header name
 *   { kind: "url",     ref: "https://…", path: "status" }       // JSON over HTTP
 *   { kind: "command", ref: "curl …", path: "total" }           // stdout, JSON when path
 * A missing `path` means the whole document: JSON is stringified, a URL or
 * command yields its raw body/stdout trimmed. Relative file refs resolve
 * against the directory holding the .docx. A CSV `column` that looks like a
 * number ("1") is a 0-based column index; anything else is a header name.
 * A CSV `row` is a 0-based index into the data rows (the header is not a row).
 *
 * Why a locator, not just the block id: block ids are NOT persisted in the
 * .docx — a parse assigns fresh sequential ids (see ticket #6, found not
 * fixed). An id alone would silently re-target a binding after a block is
 * inserted or removed above it. The locator therefore carries a fingerprint
 * (index + style/header + the text the block held). Refresh trusts a block
 * only when the fingerprint matches; when it cannot find exactly one match
 * it reports the binding as orphaned instead of guessing — a binding that
 * cannot be placed is a loud error, never a silent rewrite of the wrong block.
 *
 * Storage: the store rides inside the .docx package as the part
 * `dock/bindings.json` (mirroring `dock/proof.json`), read and written
 * through `doc.entries` — the engine needs no change, and every other
 * command preserves the part verbatim because serializeDocx copies all
 * entries. Bindings are stored with the Document, not in a side channel.
 *
 * Provenance (ADR 0003): every bind/refresh records the binding's source
 * in the proof store (lib/proof.js), so a verify report can cite the data
 * source behind a number — `sumber: data.json:total`.
 *
 * Zero runtime dependencies (Node's fetch / child_process only).
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const PROOF = require('./proof');
const VERIFY = require('./verify');
const INDEX = require('./index'); // listDocxFiles: recursive .docx walk (ticket #21)

// Load the browser-style engine into this process (same trick lib/verify.js
// uses) — only for DK.docx.nextId() when a bound cell has no paragraph yet.
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  // eslint-disable-next-line no-new-func
  new Function(fs.readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

const PART = 'dock/bindings.json';
const VERSION = 1;
const FETCH_TIMEOUT_MS = 10000;
const COMMAND_TIMEOUT_MS = 10000;
const MAX_COMMAND_BYTES = 1024 * 1024;
const TEXT_LEN = 80;

const SOURCE_KINDS = ['json', 'csv', 'url', 'command'];

/* ------------------------------------------------------------------ */
/* store shape                                                         */
/* ------------------------------------------------------------------ */

/** A fresh, empty binding store. */
function newStore() {
  return { version: VERSION, bindings: [] };
}

/** Is this a binding store this module understands? */
function isStore(store) {
  return !!store && store.version === VERSION
    && Array.isArray(store.bindings);
}

/**
 * The store riding in a parsed doc model (`dock/bindings.json` part), or a
 * fresh empty store when the document carries none. A malformed part is an
 * error, never a silent empty store — dropping bindings would lose live
 * data without anyone noticing.
 */
function fromDoc(doc) {
  const entry = doc && doc.entries ? doc.entries.get(PART) : null;
  if (!entry) return newStore();
  const text = new TextDecoder().decode(entry.data ? entry.data : entry);
  let store;
  try {
    store = JSON.parse(text);
  } catch (e) {
    throw new Error(`dock/bindings.json rusak: ${e.message}`);
  }
  if (!isStore(store)) throw new Error('dock/bindings.json rusak: version/bindings tidak dikenal');
  return store;
}

/** Write (or remove, when empty) the store part on a doc model. */
function saveToDoc(doc, store) {
  if (!doc.entries) return;
  if (!isStore(store) || !store.bindings.length) {
    doc.entries.delete(PART);
    return;
  }
  doc.entries.set(PART, new TextEncoder().encode(JSON.stringify(store)));
  // A .json part needs a content type, like the proof part does.
  const ctEntry = doc.entries.get('[Content_Types].xml');
  if (ctEntry) {
    try {
      const ct = new TextDecoder().decode(ctEntry.data ? ctEntry.data : ctEntry);
      if (ct.indexOf('Extension="json"') === -1 && ct.indexOf('</Types>') !== -1) {
        doc.entries.set('[Content_Types].xml', { data: new TextEncoder().encode(
          ct.replace('</Types>', '<Default Extension="json" ContentType="application/json"/></Types>')) });
      }
    } catch (e) { /* keep the part even if the content types cannot be updated */ }
  }
}

/* ------------------------------------------------------------------ */
/* targets: parse + fingerprint + lookup                               */
/* ------------------------------------------------------------------ */

/**
 * Resolve an index-based target against a parsed doc: { block_index }
 * for a paragraph, { block_index, row, col } for a table cell. Block ids
 * are not persisted in the .docx, and a long-lived process assigns fresh
 * ids on every parse, so a stateless caller (REST) cannot address a block
 * by id — the block index is stable across parses, and it is the same
 * locator language the binding itself stores (index + fingerprint).
 * Returns the `parsed` shape bindTarget takes (with the block's id now).
 */
function indexTarget(doc, target) {
  const t = target || {};
  const i = t.block_index;
  if (!Number.isInteger(i) || i < 0) {
    throw new Error(`target tidak dikenal: ${JSON.stringify(target)} (pakai {block_index} atau {block_index, row, col})`);
  }
  const block = (doc.blocks || [])[i];
  if (!block) {
    throw new Error(`blok ke-${i} tidak ditemukan (dokumen punya ${(doc.blocks || []).length} blok)`);
  }
  const hasCell = t.row !== undefined || t.col !== undefined;
  if (!hasCell) {
    if (block.type !== 'paragraph') {
      throw new Error(`blok ke-${i} bukan paragraf (tipe: ${block.type}) — pakai {block_index, row, col} untuk sel tabel`);
    }
    return { kind: 'paragraph', blockId: block.id };
  }
  if (!Number.isInteger(t.row) || !Number.isInteger(t.col) || t.row < 0 || t.col < 0) {
    throw new Error(`target tidak dikenal: ${JSON.stringify(target)} (row dan col harus bilangan bulat >= 0)`);
  }
  if (block.type !== 'table') {
    throw new Error(`blok ke-${i} bukan tabel (tipe: ${block.type}) — sel hanya ada di tabel`);
  }
  const cell = (block.rows[t.row] || [])[t.col];
  if (!cell) {
    throw new Error(`sel r${t.row}c${t.col} tidak ada di tabel ke-${i}`);
  }
  return { kind: 'cell', blockId: block.id, row: t.row, col: t.col };
}

/**
 * Parse a CLI target: a paragraph block id ("dk5") or a table cell
 * ("dk9/r1c2" — row 1, col 1, 0-based, header is row 0).
 */
function parseTarget(str) {
  const m = /^([A-Za-z0-9_-]+)(?:\/r(\d+)c(\d+))?$/.exec(String(str || '').trim());
  if (!m) throw new Error(`target tidak dikenal: ${str} (pakai <block-id> atau <table-id>/r<baris>c<kolom>)`);
  if (m[2] === undefined) return { kind: 'paragraph', blockId: m[1] };
  return { kind: 'cell', blockId: m[1], row: Number(m[2]), col: Number(m[3]) };
}

const trunc = (s) => String(s == null ? '' : s).slice(0, TEXT_LEN);

function paraText(p) {
  return (p.runs || []).map((r) => r.text || '').join('');
}

function cellText(cell) {
  return (cell.blocks || []).map((b) => paraText(b)).join('').trim();
}

function tableHeader(t) {
  const header = (t.rows && t.rows[0]) || [];
  return header.map(cellText).join(' | ');
}

/** The fingerprint of a block/cell as it stands now (after a value is set). */
function fingerprint(doc, parsed) {
  if (parsed.kind === 'paragraph') {
    const block = doc.blocks.find((b) => b.id === parsed.blockId);
    if (!block || block.type !== 'paragraph') return null;
    return {
      kind: 'paragraph',
      index: doc.blocks.indexOf(block),
      style: block.style || null,
      text: trunc(paraText(block)),
    };
  }
  const table = doc.blocks.find((b) => b.id === parsed.blockId && b.type === 'table');
  if (!table) return null;
  const cell = (table.rows[parsed.row] || [])[parsed.col];
  if (!cell) return null;
  return {
    kind: 'cell',
    index: doc.blocks.indexOf(table),
    row: parsed.row,
    col: parsed.col,
    header: trunc(tableHeader(table)),
    text: trunc(cellText(cell)),
  };
}

const fingerprintMatches = (binding, text) =>
  trunc(text) === trunc(binding.target.text)
  || (binding.lastValue != null && trunc(text) === trunc(binding.lastValue));

/**
 * Find the block/cell a binding points at. Trusts a candidate only when
 * its fingerprint matches the text the binding last wrote (or held at bind
 * time). Returns { kind, block } or { kind, table, row, col } — or null
 * when the target cannot be placed exactly (orphaned: report, don't guess).
 */
function findTarget(doc, binding) {
  const t = binding.target || {};
  if (t.kind === 'paragraph') {
    const byId = binding.blockId && doc.blocks.find((b) => b.id === binding.blockId);
    if (byId && byId.type === 'paragraph' && fingerprintMatches(binding, paraText(byId))) {
      return { kind: 'paragraph', block: byId };
    }
    const atIndex = doc.blocks[t.index];
    if (atIndex && atIndex.type === 'paragraph' && fingerprintMatches(binding, paraText(atIndex))) {
      return { kind: 'paragraph', block: atIndex };
    }
    const scanned = doc.blocks.filter((b) =>
      b.type === 'paragraph' && (b.style || null) === (t.style || null)
      && fingerprintMatches(binding, paraText(b)));
    if (scanned.length === 1) return { kind: 'paragraph', block: scanned[0] };
    return null;
  }
  if (t.kind === 'cell') {
    const cellAt = (table) => {
      if (!table || table.type !== 'table') return null;
      const cell = (table.rows[t.row] || [])[t.col];
      if (!cell) return null;
      if (trunc(tableHeader(table)) !== trunc(t.header || '')) return null;
      if (!fingerprintMatches(binding, cellText(cell))) return null;
      return { kind: 'cell', table, row: t.row, col: t.col };
    };
    const byId = binding.blockId && doc.blocks.find((b) => b.id === binding.blockId);
    const hit = cellAt(byId) || cellAt(doc.blocks[t.index]);
    if (hit) return hit;
    const scanned = [];
    for (const table of doc.blocks.filter((b) => b.type === 'table')) {
      const c = cellAt(table);
      if (c) scanned.push(c);
    }
    if (scanned.length === 1) return scanned[0];
    return null;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* sources: normalize + resolve                                        */
/* ------------------------------------------------------------------ */

/**
 * Normalize CLI source flags into a source object. Exactly one of
 * --json-file/--csv-file/--url/--command must be given. (--json stays the
 * machine-output flag, so the JSON source flag carries the -file suffix.)
 */
function normalizeSource(opts) {
  const o = opts || {};
  const given = ['json', 'csv', 'url', 'command'].filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== '');
  if (given.length === 0) {
    throw new Error('sumber wajib: --json-file <file> | --csv-file <file> --row <n> --column <c> | --url <url> | --command "<cmd>"');
  }
  if (given.length > 1) {
    throw new Error(`satu sumber saja: ${given.map((k) => '--' + k).join(', ')} diberikan bersamaan`);
  }
  const kind = given[0];
  const ref = String(o[kind]).trim();
  if (!ref) throw new Error(`--${kind} tidak boleh kosong`);
  const source = { kind, ref };
  if (kind === 'json' || kind === 'url' || kind === 'command') {
    if (o.path !== undefined && o.path !== null && String(o.path).trim()) source.path = String(o.path).trim();
  }
  if (kind === 'url' && !/^https?:\/\//i.test(ref)) {
    throw new Error(`--url harus http(s)://, got: ${ref}`);
  }
  if (kind === 'csv') {
    if (o.row === undefined || o.row === null || String(o.row).trim() === '') {
      throw new Error('--csv-file butuh --row <n> (baris data ke-n, mulai dari 0)');
    }
    const row = Number(o.row);
    if (!Number.isInteger(row) || row < 0) throw new Error(`--row harus bilangan bulat >= 0, got: ${o.row}`);
    if (o.column === undefined || o.column === null || String(o.column).trim() === '') {
      throw new Error('--csv-file butuh --column <nama-header|indeks>');
    }
    source.row = row;
    const col = String(o.column).trim();
    source.column = /^\d+$/.test(col) ? Number(col) : col;
  }
  return source;
}

/** Walk a dot path ("items.0.harga", "$.total" tolerated) into parsed JSON. */
function resolveJsonPath(obj, pathStr) {
  const parts = String(pathStr).replace(/^\$\.?/, '').split('.').filter((p) => p !== '');
  let cur = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return { found: false };
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(part) || Number(part) >= cur.length) return { found: false };
      cur = cur[Number(part)];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, part)) return { found: false };
      cur = cur[part];
    }
  }
  return { found: true, value: cur };
}

/** Scalar → string; object/array → JSON; null/undefined is a missing value. */
function formatValue(value) {
  if (value === null || value === undefined) throw new Error('nilai tidak ditemukan (null)');
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/**
 * Minimal CSV parser: quoted fields, "" escapes, CRLF, delimiter auto-detect
 * (semicolon wins when the first line has more of them). Returns
 * { header, rows } — rows are arrays of strings, header excluded.
 */
function parseCsv(text) {
  const src = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = src.split('\n').filter((l) => l.trim() !== '');
  if (!lines.length) return { header: [], rows: [] };
  const delim = (lines[0].split(';').length > lines[0].split(',').length) ? ';' : ',';
  const parseLine = (line) => {
    const cells = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
        } else cur += ch;
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === delim) {
        cells.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  };
  const header = parseLine(lines[0]);
  const rows = lines.slice(1).map((l) => {
    const cells = parseLine(l);
    while (cells.length < header.length) cells.push('');
    return cells;
  });
  return { header, rows };
}

function readSourceFile(cwd, ref) {
  const file = path.resolve(cwd || process.cwd(), ref);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error(`sumber tidak ditemukan: ${ref} (${e.code || e.message})`);
  }
  return text;
}

async function resolveJson(source, cwd) {
  const text = readSourceFile(cwd, source.ref);
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`sumber JSON tidak valid: ${source.ref} (${e.message})`);
  }
  if (!source.path) return formatValue(data);
  const hit = resolveJsonPath(data, source.path);
  if (!hit.found) throw new Error(`path "${source.path}" tidak ditemukan di ${source.ref}`);
  return formatValue(hit.value);
}

async function resolveCsv(source, cwd) {
  const text = readSourceFile(cwd, source.ref);
  const { header, rows } = parseCsv(text);
  if (!header.length) throw new Error(`sumber CSV kosong: ${source.ref}`);
  let colIdx;
  if (typeof source.column === 'number') {
    colIdx = source.column;
    if (colIdx < 0 || colIdx >= header.length) {
      throw new Error(`kolom ${colIdx} di luar jangkauan ${source.ref} (${header.length} kolom)`);
    }
  } else {
    colIdx = header.findIndex((h) => h === source.column);
    if (colIdx === -1) {
      throw new Error(`kolom "${source.column}" tidak ditemukan di ${source.ref} (header: ${header.join(', ')})`);
    }
  }
  if (source.row >= rows.length) {
    throw new Error(`baris ${source.row} di luar jangkauan ${source.ref} (${rows.length} baris data)`);
  }
  return rows[source.row][colIdx];
}

async function resolveUrl(source) {
  let res;
  try {
    res = await fetch(source.ref, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (e) {
    throw new Error(`URL tidak terjangkau: ${source.ref} (${e.name === 'TimeoutError' ? 'timeout' : e.message})`);
  }
  if (!res.ok) throw new Error(`URL ${source.ref} mengembalikan HTTP ${res.status}`);
  const text = await res.text();
  if (!source.path) return text.trim();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`URL ${source.ref} bukan JSON, path "${source.path}" tidak bisa dibaca`);
  }
  const hit = resolveJsonPath(data, source.path);
  if (!hit.found) throw new Error(`path "${source.path}" tidak ditemukan di ${source.ref}`);
  return formatValue(hit.value);
}

function runCommand(source, cwd) {
  return new Promise((resolve, reject) => {
    execFile(source.ref, {
      shell: true,
      cwd: cwd || process.cwd(),
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: MAX_COMMAND_BYTES,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      if (err) {
        const tail = String(stderr || '').trim().slice(0, 200);
        reject(new Error(`command gagal (exit ${err.code != null ? err.code : '?'}): ${source.ref}${tail ? ` — ${tail}` : ''}`));
        return;
      }
      resolve(String(stdout == null ? '' : stdout));
    });
  });
}

async function resolveCommand(source, cwd) {
  const stdout = await runCommand(source, cwd);
  if (!source.path) return stdout.trim();
  let data;
  try {
    data = JSON.parse(stdout);
  } catch (e) {
    throw new Error(`output command bukan JSON, path "${source.path}" tidak bisa dibaca`);
  }
  const hit = resolveJsonPath(data, source.path);
  if (!hit.found) throw new Error(`path "${source.path}" tidak ditemukan di output command`);
  return formatValue(hit.value);
}

/**
 * Resolve a source to its current value (a string). `cwd` is the directory
 * relative file refs and commands resolve against (the .docx directory).
 * Throws a plain-Error message the CLI can print verbatim.
 */
async function resolveSource(source, opts) {
  const cwd = (opts && opts.cwd) || process.cwd();
  if (!source || !SOURCE_KINDS.includes(source.kind)) {
    throw new Error(`sumber tidak dikenal: ${source && source.kind}`);
  }
  if (source.kind === 'json') return resolveJson(source, cwd);
  if (source.kind === 'csv') return resolveCsv(source, cwd);
  if (source.kind === 'url') return resolveUrl(source);
  return resolveCommand(source, cwd);
}

/** Human provenance ref for a source, for the proof store (ADR 0003). */
function proofSourceFor(source) {
  if (source.kind === 'json') return { kind: 'file', ref: source.ref + (source.path ? ':' + source.path : '') };
  if (source.kind === 'csv') {
    return { kind: 'data-row', ref: `${source.ref}:row ${source.row + 1}, kolom ${source.column}` };
  }
  if (source.kind === 'url') return { kind: 'reference', ref: source.ref + (source.path ? '#' + source.path : '') };
  return { kind: 'reference', ref: source.ref + (source.path ? ' #' + source.path : '') };
}

/** One-line human description: `paragraph dk5 ← data.json:harga`. */
function describeBinding(binding) {
  const t = binding.target || {};
  const where = t.kind === 'cell'
    ? `cell ${binding.blockId}/r${t.row}c${t.col}`
    : `paragraph ${binding.blockId}`;
  const src = binding.source.kind === 'json' || binding.source.kind === 'url'
    ? binding.source.ref + (binding.source.path ? ':' + binding.source.path : '')
    : binding.source.kind === 'csv'
      ? `${binding.source.ref}:row ${binding.source.row + 1}, kolom ${binding.source.column}`
      : binding.source.ref;
  return `${where} ← ${src}`;
}

/* ------------------------------------------------------------------ */
/* apply: write a value into a block/cell                              */
/* ------------------------------------------------------------------ */

const RUN_FORMAT_KEYS = ['bold', 'italic', 'underline', 'strike', 'color', 'size'];

/** Replace a paragraph's text, keeping the first run's formatting. */
function setParaText(p, value) {
  const first = (p.runs || [])[0] || {};
  const run = { text: value };
  for (const k of RUN_FORMAT_KEYS) if (first[k] !== undefined) run[k] = first[k];
  p.runs = [run];
}

function applyToTarget(target, value) {
  if (target.kind === 'paragraph') {
    setParaText(target.block, value);
    return;
  }
  const cell = (target.table.rows[target.row] || [])[target.col];
  if (!cell) throw new Error(`sel r${target.row}c${target.col} tidak ditemukan`);
  if (!cell.blocks || !cell.blocks.length) {
    cell.blocks = [{ type: 'paragraph', id: DK.docx.nextId(), style: null, runs: [] }];
  }
  setParaText(cell.blocks[0], value);
}

function recordProof(doc, binding) {
  if (!doc.proof) doc.proof = PROOF.newProof();
  const source = proofSourceFor(binding.source);
  if (binding.target.kind === 'cell') {
    PROOF.addRef(doc.proof, binding.blockId, source, binding.target.row, binding.target.col);
  } else {
    PROOF.addRef(doc.proof, binding.blockId, source);
  }
}

/* ------------------------------------------------------------------ */
/* the two operations: bind one target, refresh all                    */
/* ------------------------------------------------------------------ */

/**
 * Bind one target (already parsed) in a doc to a source whose value was
 * already resolved (resolving first keeps a command/URL source from running
 * twice): write the value into the block/cell, and store the binding
 * (replacing any earlier binding on the same target). Returns the binding.
 * The doc is mutated in memory only — the caller serializes it.
 */
function bindTarget(doc, parsed, source, value) {
  // Find the target by id — ids are valid in this fresh parse.
  let target;
  if (parsed.kind === 'paragraph') {
    const block = doc.blocks.find((b) => b.id === parsed.blockId);
    if (!block || block.type !== 'paragraph') {
      throw new Error(`paragraph ${parsed.blockId} tidak ditemukan (cek dock structure)`);
    }
    target = { kind: 'paragraph', block };
  } else {
    const table = doc.blocks.find((b) => b.id === parsed.blockId && b.type === 'table');
    if (!table) throw new Error(`tabel ${parsed.blockId} tidak ditemukan (cek dock structure)`);
    const cell = (table.rows[parsed.row] || [])[parsed.col];
    if (!cell) throw new Error(`sel r${parsed.row}c${parsed.col} tidak ada di tabel ${parsed.blockId}`);
    target = { kind: 'cell', table, row: parsed.row, col: parsed.col };
  }
  applyToTarget(target, value);
  const fp = fingerprint(doc, parsed);
  const binding = {
    blockId: parsed.blockId,
    target: fp,
    source: { ...source },
    boundAt: new Date().toISOString(),
    lastValue: value,
  };
  const store = fromDoc(doc);
  const key = (b) => `${b.target.kind}:${b.blockId}` +
    (b.target.kind === 'cell' ? `/r${b.target.row}c${b.target.col}` : '');
  const at = store.bindings.findIndex((b) => key(b) === key(binding));
  if (at !== -1) store.bindings[at] = binding;
  else store.bindings.push(binding);
  saveToDoc(doc, store);
  recordProof(doc, binding);
  return { binding, value };
}

/**
 * Re-resolve every binding in a doc: resolve the source, find the target
 * by its fingerprint, write the new value, refresh the fingerprint and the
 * provenance. Returns { store, updated, errors } — errors are collected
 * per binding so one bad source does not hide the others; the caller
 * decides whether anything is written (on any error: nothing).
 */
async function refreshDoc(doc, opts) {
  const cwd = (opts && opts.cwd) || process.cwd();
  const store = fromDoc(doc);
  const updated = [];
  const errors = [];
  for (const binding of store.bindings) {
    let value;
    try {
      value = await resolveSource(binding.source, { cwd });
    } catch (e) {
      errors.push({ binding: describeBinding(binding), error: e.message });
      continue;
    }
    const target = findTarget(doc, binding);
    if (!target) {
      errors.push({
        binding: describeBinding(binding),
        error: `target tidak ditemukan — blok sudah dihapus atau isinya berubah di luar refresh; bind ulang dengan dock bind`,
      });
      continue;
    }
    const oldValue = binding.lastValue;
    try {
      applyToTarget(target, value);
    } catch (e) {
      errors.push({ binding: describeBinding(binding), error: e.message });
      continue;
    }
    binding.lastValue = value;
    // Refresh the fingerprint to the text now in the document, so the next
    // refresh finds this block again (its text just changed to the value).
    const parsed = binding.target.kind === 'cell'
      ? { kind: 'cell', blockId: target.table.id, row: target.row, col: target.col }
      : { kind: 'paragraph', blockId: target.block.id };
    binding.blockId = parsed.blockId;
    binding.target = fingerprint(doc, parsed);
    recordProof(doc, binding);
    updated.push({
      binding: describeBinding(binding),
      oldValue: oldValue == null ? null : String(oldValue),
      newValue: value,
      changed: oldValue !== value,
    });
  }
  return { store, updated, errors };
}

/* ------------------------------------------------------------------ */
/* file-level operations: bind/refresh a .docx on disk                 */
/*                                                                     */
/* The MCP tools (dock_bind/dock_refresh) and the REST endpoints       */
/* (POST /api/v1/bind, /refresh) are thin adapters over these two      */
/* functions — the same operations `dock bind` / `dock refresh` run,   */
/* composed from the same seams above (resolveSource, bindTarget,      */
/* refreshDoc) plus the same re-verification (lib/verify.js). The CLI  */
/* keeps its own handlers (project association, --out, --dry-run,      */
/* snapshots); these file-level functions are the shared core the      */
/* other surfaces call, so a fix here is a fix everywhere.             */
/* ------------------------------------------------------------------ */

/** Read a .docx file into a doc model; a missing file is a plain error. */
async function readFileDoc(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (e) {
    throw new Error(`file tidak ditemukan: ${file} (${e.code || e.message})`);
  }
  return DK.docx.parseDocx(new Uint8Array(bytes));
}

/** Serialize a doc model and write it to `file`; returns the bytes. */
async function writeFileDoc(doc, file) {
  const bytes = await DK.docx.serializeDocx(doc);
  fs.writeFileSync(file, Buffer.from(bytes));
  return bytes;
}

/**
 * Bind one target in a .docx on disk to an already-normalized source:
 * resolve the source first (a bad source writes nothing), bind, write.
 * Returns { file, bytes, binding, value } — the CLI --json shape.
 */
async function bindFile({ file, target, source }) {
  const doc = await readFileDoc(file);
  // A string target is the CLI grammar ("dk5", "dk9/r1c2"); an object
  // target is the index grammar ({block_index, row?, col?}) for callers
  // that cannot address a block by id (REST — see indexTarget).
  const parsed = typeof target === 'string' ? parseTarget(target) : indexTarget(doc, target);
  const cwd = path.dirname(path.resolve(file));
  const value = await resolveSource(source, { cwd });
  const { binding } = bindTarget(doc, parsed, source, value);
  const bytes = await writeFileDoc(doc, file);
  return { file, bytes: bytes.length, binding, value };
}

/**
 * Refresh every binding in a .docx on disk, re-verify, and write only
 * when the refresh is clean: no binding errors and verify PASS. The
 * shapes are the CLI --json shapes, so every surface reports the same:
 *
 *   no bindings:    { file, ok: true, bindings: 0, updated: [] }
 *   binding errors: { file, ok: false, errors, updated }   (not written)
 *   verify FAIL:    { file, ok: false, updated, verify }   (not written)
 *   success:        { file, bytes, ok: true, updated, verify }
 */
async function refreshFile({ file }) {
  const doc = await readFileDoc(file);
  const cwd = path.dirname(path.resolve(file));
  const { store, updated, errors } = await refreshDoc(doc, { cwd });
  if (!store.bindings.length) {
    return { file, ok: true, bindings: 0, updated: [] };
  }
  if (errors.length) {
    // A binding that cannot resolve or cannot be placed: report loudly,
    // write nothing — a stale document is better than a wrong one.
    return { file, ok: false, errors, updated };
  }
  const verify = VERIFY.verifyDoc(doc, file);
  if (!verify.ok) {
    // Re-verification failed: report the failing checks with their
    // evidence and do NOT write the refreshed document.
    return { file, ok: false, updated, verify };
  }
  saveToDoc(doc, store);
  const bytes = await writeFileDoc(doc, file);
  return { file, bytes: bytes.length, ok: true, updated, verify };
}

/**
 * Refresh every document in a directory (spec story 17, ticket #21):
 * each .docx (recursive, same walk as `dock index`) is refreshed on its
 * own — a failure in one file never aborts the rest, and a file that
 * cannot even be read is reported with ok:false instead of throwing.
 * Returns { dir, ok, files: [refreshFile result per file, file relative] }.
 */
async function refreshAll({ dir }) {
  const results = [];
  for (const rel of INDEX.listDocxFiles(dir)) {
    const file = path.join(dir, rel);
    try {
      const r = await refreshFile({ file });
      results.push({ ...r, file: rel });
    } catch (e) {
      results.push({
        file: rel, ok: false, updated: [],
        errors: [{ binding: '(file)', error: String((e && e.message) || e) }],
      });
    }
  }
  return { dir, ok: results.every((r) => r.ok), files: results };
}

module.exports = {
  PART,
  VERSION,
  SOURCE_KINDS,
  newStore,
  isStore,
  fromDoc,
  saveToDoc,
  parseTarget,
  indexTarget,
  normalizeSource,
  resolveJsonPath,
  formatValue,
  parseCsv,
  resolveSource,
  proofSourceFor,
  describeBinding,
  findTarget,
  bindTarget,
  refreshDoc,
  bindFile,
  refreshFile,
  refreshAll,
};
