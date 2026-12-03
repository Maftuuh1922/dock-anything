#!/usr/bin/env node
/*
 * Dependency-free character-level RGA (replicated growable array) CRDT.
 *
 * A document is a tree of characters. Every character carries a stable id
 * {site, seq}; an insert op names the id it was typed after (its anchor), or
 * null for the start of the document. Deletes never remove nodes: the node
 * stays as a tombstone so anchors that still point at it remain valid.
 *
 * Invariants that make replicas converge without coordination:
 *  - An insert id is allocated once per site and never reused, so duplicate
 *    deliveries are detected and ignored.
 *  - Siblings (children of the same anchor) are sorted by descending Lamport
 *    seq, then by descending site id. A local insert gets seq one above every
 *    insert the replica has seen, so it sorts ahead of older siblings and
 *    lands at the requested position. Concurrent inserts whose clocks tie are
 *    ordered deterministically, higher site id first (code-unit comparison).
 *  - Document order is the preorder traversal of that tree. The tree and the
 *    sibling order are functions of the op set alone, not of arrival order.
 *  - Deletes are a grow-only tombstone set. An id deleted before its insert
 *    arrives is remembered and hidden when the insert shows up.
 *
 * Ops for a missing anchor are kept as unreachable nodes and become visible
 * when the anchor arrives, so a batch may be applied in any order. Characters
 * are iterated as Unicode code points, never UTF-16 halves.
 */
'use strict';

const { randomUUID } = require('node:crypto');

/** Unambiguous map key for an id. */
function idKey(id) {
  return JSON.stringify([id.site, id.seq]);
}

/** Validate/normalise an id without trusting caller-owned objects. */
function normalizeId(value, label) {
  if (!value || typeof value !== 'object') {
    throw new TypeError(`${label} must be an object {site, seq}`);
  }
  const site = String(value.site == null ? '' : value.site);
  if (!site) throw new TypeError(`${label}.site must be a non-empty string`);
  const seq = value.seq;
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new TypeError(`${label}.seq must be a non-negative integer`);
  }
  return { site, seq };
}

/**
 * Sibling order: newer Lamport seq first, then higher site id.
 * seq breaks causality (a locally inserted character must precede the older
 * sibling it was typed in front of); site id breaks ties between concurrent
 * inserts at the same anchor.
 */
function compareIds(a, b) {
  if (a.seq !== b.seq) return b.seq - a.seq;
  if (a.site === b.site) return 0;
  return a.site < b.site ? 1 : -1;
}

class Replica {
  constructor(options = {}) {
    const site = typeof options === 'string' ? options : options && options.site;
    this.site = site == null ? `site-${randomUUID().slice(0, 8)}` : String(site);
    if (!this.site) throw new TypeError('site must be a non-empty string');
    // Lamport clock and seq allocator: every observed insert advances it.
    this.clock = 0;
    this.nodes = new Map(); // idKey -> { id, key, parent, ch, deleted }
    this.tombstones = new Set(); // ids deleted, even if insert not seen yet
    this.ops = []; // accepted ops in arrival order, for exportOps()
  }

  get opCount() {
    return this.ops.length;
  }

  get length() {
    return this._visibleNodes().length;
  }

  /**
   * Apply one op. Returns true only when it changed this replica; duplicate
   * inserts and duplicate deletes return false and are not logged again.
   */
  apply(op) {
    if (!op || typeof op !== 'object') throw new TypeError('op must be an object');
    if (op.type === 'insert') return this._applyInsert(op);
    if (op.type === 'delete') return this._applyDelete(op);
    throw new TypeError(`unknown op type: ${String(op.type)}`);
  }

  _applyInsert(op) {
    const id = normalizeId(op.id, 'insert.id');
    const anchor = op.anchor == null ? null : normalizeId(op.anchor, 'insert.anchor');
    if (typeof op.ch !== 'string' || Array.from(op.ch).length !== 1) {
      throw new TypeError('insert.ch must be exactly one Unicode character');
    }
    // Any observed insert advances logical time, which keeps a later local
    // insert ahead of every sibling this replica can currently see.
    if (id.seq > this.clock) this.clock = id.seq;

    const key = idKey(id);
    const parent = anchor ? idKey(anchor) : null;
    const existing = this.nodes.get(key);
    if (existing) {
      // Same id means the same character; a different payload is a broken
      // producer (ids are unique per site), so fail loudly rather than let
      // replicas silently pick different winners.
      if (existing.ch !== op.ch || existing.parent !== parent) {
        throw new Error(`conflicting insert for id ${key}`);
      }
      return false;
    }

    this.nodes.set(key, {
      id,
      key,
      parent,
      ch: op.ch,
      deleted: this.tombstones.has(key),
    });
    this.ops.push({ type: 'insert', id: { site: id.site, seq: id.seq }, anchor, ch: op.ch });
    return true;
  }

  _applyDelete(op) {
    const id = normalizeId(op.id, 'delete.id');
    const key = idKey(id);
    const node = this.nodes.get(key);
    if (node) {
      if (node.deleted) return false;
      node.deleted = true;
      this.tombstones.add(key);
      this.ops.push({ type: 'delete', id: { site: id.site, seq: id.seq } });
      return true;
    }
    if (this.tombstones.has(key)) return false;
    // Delete arrived before the insert it targets: remember it, and the node
    // will be born deleted when the insert eventually arrives.
    this.tombstones.add(key);
    this.ops.push({ type: 'delete', id: { site: id.site, seq: id.seq } });
    return true;
  }

  applyMany(ops) {
    if (!Array.isArray(ops)) throw new TypeError('ops must be an array');
    let changed = 0;
    for (const op of ops) if (this.apply(op)) changed++;
    return changed;
  }

  /** Export the full accepted op log as a JSON array string. */
  exportOps() {
    return JSON.stringify(this.ops);
  }

  /** Import a JSON string (or an already-parsed array); returns changed count. */
  importOps(input) {
    let ops = input;
    if (typeof input === 'string') ops = JSON.parse(input);
    if (!Array.isArray(ops)) throw new TypeError('expected a JSON array of ops');
    return this.applyMany(ops);
  }

  /**
   * Visible nodes in document order. Iterative preorder because a document
   * typed character by character is one deep chain and recursion would blow
   * the stack. Nodes whose anchor has not arrived are unreachable and skipped.
   */
  _visibleNodes() {
    const children = new Map();
    for (const node of this.nodes.values()) {
      let list = children.get(node.parent);
      if (!list) children.set(node.parent, (list = []));
      list.push(node);
    }
    for (const list of children.values()) list.sort((a, b) => compareIds(a.id, b.id));

    const out = [];
    const stack = [];
    const roots = children.get(null);
    if (roots) for (let i = roots.length - 1; i >= 0; i--) stack.push(roots[i]);
    while (stack.length) {
      const node = stack.pop();
      if (!node.deleted) out.push(node);
      const kids = children.get(node.key);
      if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
    return out;
  }

  /** Materialised visible text. */
  text() {
    return this._visibleNodes().map((node) => node.ch).join('');
  }

  /** Snapshot semantics: the current text, independent of op history. */
  snapshot() {
    return this.text();
  }

  toString() {
    return this.text();
  }

  /**
   * Insert text at a visible character index. Returns the generated ops so a
   * caller can queue them for an offline peer.
   */
  insert(index, text) {
    const visible = this._visibleNodes();
    if (!Number.isInteger(index) || index < 0 || index > visible.length) {
      throw new RangeError(`insert index ${index} outside 0..${visible.length}`);
    }
    const chars = Array.from(text == null ? '' : String(text));
    const out = [];
    if (!chars.length) return out;

    const prev = index === 0 ? null : visible[index - 1].id;
    let anchor = prev ? { site: prev.site, seq: prev.seq } : null;
    for (const ch of chars) {
      const id = { site: this.site, seq: ++this.clock };
      if (!this.apply({ type: 'insert', id, anchor, ch })) {
        throw new Error(`seq collision for ${this.site}:${id.seq}`);
      }
      out.push(this.ops[this.ops.length - 1]);
      // Chain the run: the next character is anchored to this one, which
      // keeps a multi-character paste contiguous under concurrent edits.
      anchor = id;
    }
    return out;
  }

  /** Delete count visible characters starting at index; returns delete ops. */
  delete(index, count = 1) {
    const visible = this._visibleNodes();
    if (!Number.isInteger(index) || index < 0 || index > visible.length) {
      throw new RangeError(`delete index ${index} outside 0..${visible.length}`);
    }
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError('delete count must be a non-negative integer');
    }
    if (index + count > visible.length) {
      throw new RangeError(`delete range ${index}..${index + count} outside 0..${visible.length}`);
    }

    const out = [];
    for (let i = 0; i < count; i++) {
      const node = visible[index + i];
      this.apply({ type: 'delete', id: { site: node.id.site, seq: node.id.seq } });
      out.push(this.ops[this.ops.length - 1]);
    }
    return out;
  }
}

module.exports = { Replica, compareIds, idKey };
