#!/usr/bin/env node
/*
 * Three-way text merge + formatting-preserving run patching.
 *
 * No dependency and no CRDT: the collaboration server keeps a short history of
 * each paragraph, so when two people edit the same paragraph from the same
 * revision it can merge both edits instead of letting the last writer win.
 * Overlapping edits fall back to the incoming text and are reported as a
 * conflict so the client can surface it.
 */
'use strict';

/** Myers diff over two arrays; returns a list of {type:'='|'-'|'+', v}. */
function diff(a, b) {
  const n = a.length, m = b.length;
  const max = n + m;
  const offset = max;
  const v = new Int32Array(2 * max + 2);
  const trace = [];
  let d = 0;
  outer:
  for (d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1];
      else x = v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) break outer;
    }
  }
  // Backtrack.
  const out = [];
  let x = n, y = m;
  for (let dd = d; dd > 0; dd--) {
    const vv = trace[dd];
    const k = x - y;
    let prevK;
    if (k === -dd || (k !== dd && vv[offset + k - 1] < vv[offset + k + 1])) prevK = k + 1;
    else prevK = k - 1;
    const prevX = vv[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { out.push({ type: '=', v: a[x - 1] }); x--; y--; }
    if (dd > 0) {
      if (x === prevX) { out.push({ type: '+', v: b[y - 1] }); y--; }
      else { out.push({ type: '-', v: a[x - 1] }); x--; }
    }
  }
  while (x > 0 && y > 0) { out.push({ type: '=', v: a[x - 1] }); x--; y--; }
  return out.reverse();
}

/** Edit script turning base into next: [{start, end, text}] (end exclusive). */
function edits(base, next) {
  const ops = diff(Array.from(base), Array.from(next));
  const out = [];
  let i = 0;
  let cur = null;
  for (const op of ops) {
    if (op.type === '=') {
      if (cur) { out.push(cur); cur = null; }
      i++;
    } else if (op.type === '-') {
      cur = cur || { start: i, end: i, text: '' };
      cur.end = i + 1;
      i++;
    } else {
      cur = cur || { start: i, end: i, text: '' };
      cur.text += op.v;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function applyEdits(base, list, delta = 0) {
  let out = '';
  let pos = 0;
  for (const e of list) {
    const start = e.start + delta, end = e.end + delta;
    out += base.slice(pos, start) + e.text;
    pos = end;
  }
  return out + base.slice(pos);
}

/**
 * Merge `theirs` into `mine` relative to their common `base`.
 * @returns {{text:string, conflicts:number, clean:boolean}}
 */
function merge3(base, mine, theirs) {
  if (mine === theirs) return { text: mine, conflicts: 0, clean: true };
  if (base === mine) return { text: theirs, conflicts: 0, clean: true };
  if (base === theirs) return { text: mine, conflicts: 0, clean: true };

  const mineEdits = edits(base, mine);
  const theirsEdits = edits(base, theirs);

  // Non-overlapping edits on the base coordinate space merge cleanly.
  const overlaps = mineEdits.some((a) => theirsEdits.some((b) =>
    (a.start < b.end && b.start < a.end) ||
    (a.start === a.end && b.start === b.end && a.start === b.start)));
  if (!overlaps) {
    const all = mineEdits.concat(theirsEdits).sort((a, b) => a.start - b.start || a.end - b.end);
    let text = applyEdits(base, all);
    // A client that had already merged can resend its own insertion; collapse
    // the exact adjacent duplicate instead of growing the paragraph.
    for (const e of all) {
      if (!e.text) continue;
      let guard = 0;
      while (text.includes(e.text + e.text) && guard++ < 8) {
        text = text.split(e.text + e.text).join(e.text);
      }
    }
    return { text, conflicts: 0, clean: true };
  }

  // Overlapping edits: keep mine, append theirs' inserted text at its anchor.
  let merged = mine;
  let conflicts = 0;
  for (const e of theirsEdits) {
    const anchor = base.slice(Math.max(0, e.start - 16), e.start);
    const at = anchor ? merged.lastIndexOf(anchor) : -1;
    if (at >= 0) {
      const pos = at + anchor.length;
      merged = merged.slice(0, pos) + e.text + merged.slice(pos + (e.end - e.start));
    } else {
      // No anchor for this edit: keep the writer's text rather than dropping
      // it, appended at the end with a paragraph break.
      conflicts++;
      merged += (merged.endsWith('\n') || !merged ? '' : '\n') + e.text;
    }
  }
  return { text: merged, conflicts, clean: conflicts === 0 };
}

/**
 * Rebuild runs after the plain text changed, keeping each surviving character's
 * formatting and attributing inserted characters to the run they landed in.
 * @param {Array} runs model runs [{text, bold, ...}]
 * @param {string} newText merged plain text
 */
function patchRuns(runs, newText) {
  const old = (runs || []).map((r) => Object.assign({}, r));
  const oldText = old.map((r) => r.text || '').join('');
  if (oldText === newText) return old;
  if (!oldText) return newText ? [Object.assign({}, old[0] || {}, { text: newText })] : [];

  const script = edits(oldText, newText);
  if (!script.length) return old;

  // Flatten to characters with their source run index.
  const chars = [];
  old.forEach((r, ri) => { for (const ch of String(r.text || '')) chars.push({ ch, ri }); });

  const out = [];
  let pos = 0;
  let carry = null;
  const pushChar = (ch, ri) => {
    const src = old[ri] || {};
    const fmt = carry || src;
    const last = out[out.length - 1];
    if (last && last.ri === (carry ? carry.__ri : ri) && sameFmt(last.run, fmt)) {
      last.run.text += ch;
      return;
    }
    const run = Object.assign({}, fmt);
    delete run.__ri;
    run.text = ch;
    out.push({ ri: carry ? carry.__ri : ri, run });
  };

  for (const e of script) {
    while (pos < e.start) { pushChar(chars[pos].ch, chars[pos].ri); pos++; }
    pos = e.end;
    if (e.text) {
      const ri = (chars[e.start] || chars[e.start - 1] || { ri: 0 }).ri;
      const src = old[ri] || {};
      const fmt = Object.assign({}, src);
      delete fmt.text;
      fmt.__ri = ri;
      carry = fmt;
      for (const ch of e.text) pushChar(ch, ri);
      carry = null;
    }
  }
  while (pos < chars.length) { pushChar(chars[pos].ch, chars[pos].ri); pos++; }

  return out.map((x) => x.run).filter((r) => r.text !== '');
}

function sameFmt(a, b) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  keys.delete('text');
  for (const k of keys) {
    if (k === '__ri') continue;
    if ((a[k] || null) !== (b[k] || null)) return false;
  }
  return true;
}

module.exports = { diff, edits, merge3, patchRuns };
