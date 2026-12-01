/*
 * DockAnything — proof store (Fase 2, ticket #5).
 *
 * Provenance is data, not prose (docs/adr/0003-proof-is-data-not-prose.md):
 * every number in a table points at its Source and every clause at its
 * reference. This module is the single place that knows the shape of that
 * data:
 *
 *   doc.proof = {
 *     version: 1,
 *     refs: {
 *       "<blockId>":            { blockId, source: { kind, ref } },           // paragraph/clause
 *       "<tableId>/r<row>c<col>": { blockId, row, col, source: { kind, ref } } // table cell
 *     },
 *     anchors: { "<w14:paraId>": "<blockId>", ... } // ticket #23, optional
 *   }
 *
 * `anchors` is the stable-identity map (docs/adr/0008-*.md): serialize
 * stamps a w14:paraId on every top-level paragraph (<w:p>) and on the
 * first row of every top-level table (<w:tr>) — the paraId is what
 * survives a round-trip and a Word edit, because Word preserves it and
 * the fidelity work preserves it — and records paraId -> build-time block
 * id here. On parse, the engine restores those ids, so refsForBlock (and
 * everything keyed off block ids: verify evidence, docToSpec) matches a
 * loaded document exactly as it matched the built one. The map is the
 * source of truth; the paraId VALUE is only a stable generator (dkN ->
 * N as 8 hex digits, anything else a djb2 hash in the same shape), so a
 * re-save stamps the same value again. A proof store without `anchors`
 * (saved before ticket #23) still parses: its blocks simply keep fresh
 * counter ids and its refs stay unmatched, as before. A document without
 * proof carries no anchors at all.
 *
 * Source kinds (GLOSSARY.md "Source"): a data row, a file, user input, a
 * law, a prior agreement, or a template. Anything else normalizes to
 * kind "reference" so a source is never lost for a typo in the kind.
 *
 * Durability: the store rides inside the .docx package as the part
 * `dock/proof.json` (engine/docx.js reads/writes it alongside
 * word/document.xml), so it survives save/load round-trips without
 * touching the visible text. `server/blocks.js` fills the store from a
 * spec; `lib/verify.js` reads it to cite Evidence.
 *
 * Zero runtime dependencies.
 */
'use strict';

const PART = 'dock/proof.json';
const VERSION = 1;

const SOURCE_KINDS = [
  'data-row', // one row of a data file (ref: "po.csv:row 3")
  'file', // a whole file (ref: "po.csv")
  'user-input', // typed in by a human (ref: who/what, e.g. "owner, 2026-12-01")
  'law', // a law or regulation (ref: "UU 11/2020 Pasal 5")
  'agreement', // a prior agreement (ref: "Perjanjian 12/2025")
  'template', // the document template itself (ref: "invoice")
  'reference', // anything else identifiable by a ref string
];

const SOURCE_KIND_SET = new Set(SOURCE_KINDS);

/**
 * Normalize a spec-level source into { kind, ref } (plus `detail` when
 * given), or null when it carries no usable reference. Accepts a plain
 * string ("Perjanjian 12/2025") or an object { kind, ref, detail? }.
 */
function normalizeSource(source) {
  if (typeof source === 'string') {
    const ref = source.trim();
    return ref ? { kind: 'reference', ref } : null;
  }
  if (!source || typeof source !== 'object') return null;
  const ref = typeof source.ref === 'string' ? source.ref.trim() : '';
  if (!ref) return null;
  const kind = SOURCE_KIND_SET.has(source.kind) ? source.kind : 'reference';
  const out = { kind, ref };
  if (typeof source.detail === 'string' && source.detail.trim()) out.detail = source.detail.trim();
  return out;
}

/** A fresh, empty proof store. */
function newProof() {
  return { version: VERSION, refs: {} };
}

/** Is this a proof store this module understands? */
function isProof(proof) {
  return !!proof && proof.version === VERSION
    && !!proof.refs && typeof proof.refs === 'object' && !Array.isArray(proof.refs);
}

/** Parse proof JSON from the `dock/proof.json` part; null when absent/invalid. */
function fromPart(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    const proof = JSON.parse(text);
    return isProof(proof) ? proof : null;
  } catch (e) {
    return null;
  }
}

/** Serialize a proof store for the `dock/proof.json` part; null when empty. */
function toPart(proof) {
  if (!isProof(proof) || Object.keys(proof.refs).length === 0) return null;
  return JSON.stringify(proof);
}

/** Key for a block-level ref, or a table-cell ref at (row, col). */
function refKey(blockId, row, col) {
  return row == null || col == null ? String(blockId) : `${blockId}/r${row}c${col}`;
}

/** Record a source for a block (or one of its table cells). No-op for null sources. */
function addRef(proof, blockId, source, row, col) {
  if (!isProof(proof) || !blockId) return false;
  const norm = normalizeSource(source);
  if (!norm) return false;
  const key = refKey(blockId, row, col);
  proof.refs[key] = row == null || col == null
    ? { blockId: String(blockId), source: norm }
    : { blockId: String(blockId), row, col, source: norm };
  return true;
}

/** All refs attached to one block (paragraph ref + its table-cell refs). */
function refsForBlock(proof, blockId) {
  if (!isProof(proof) || !blockId) return [];
  const id = String(blockId);
  return Object.keys(proof.refs)
    .filter((k) => k === id || k.startsWith(id + '/'))
    .map((k) => proof.refs[k]);
}

/** The source of one table cell, or null. */
function cellSource(proof, blockId, row, col) {
  if (!isProof(proof)) return null;
  const ref = proof.refs[refKey(blockId, row, col)];
  return ref ? ref.source : null;
}

/** The source of a paragraph/clause block, or null. */
function blockSource(proof, blockId) {
  if (!isProof(proof)) return null;
  const ref = proof.refs[String(blockId)];
  return ref ? ref.source : null;
}

/**
 * Split a spec table cell into { text, source }: a plain string stays a
 * string; { value, source } carries provenance alongside its value.
 */
function cellValue(cell) {
  if (cell && typeof cell === 'object' && !Array.isArray(cell)) {
    return {
      text: cell.value == null ? '' : String(cell.value),
      source: normalizeSource(cell.source),
    };
  }
  return { text: cell == null ? '' : String(cell), source: null };
}

module.exports = {
  PART,
  VERSION,
  SOURCE_KINDS,
  normalizeSource,
  newProof,
  isProof,
  fromPart,
  toPart,
  refKey,
  addRef,
  refsForBlock,
  cellSource,
  blockSource,
  cellValue,
};
