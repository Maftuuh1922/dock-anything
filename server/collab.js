#!/usr/bin/env node
/*
 * Block-level live collaboration without a dependency.
 *
 * Each open document gets a room holding the latest accepted runs per block
 * (last-write-wins on a client revision stamp). Clients stream the room over
 * SSE and post the block they just edited; the server rebroadcasts only the
 * blocks that won, so two people typing in different paragraphs never clobber
 * the whole document.
 */
'use strict';

const DM = require('../lib/diffmerge');

const MAX_ROOMS = 500;
const MAX_BLOCKS = 5000;
const MAX_RUNS = 4000;
const rooms = new Map();

function roomFor(doc) {
  let room = rooms.get(doc);
  if (!room) {
    if (rooms.size >= MAX_ROOMS) rooms.delete(rooms.keys().next().value);
    room = { blocks: new Map(), clients: new Set(), touched: Date.now() };
    rooms.set(doc, room);
  }
  room.touched = Date.now();
  return room;
}

function snapshot(doc) {
  const room = roomFor(doc);
  return [...room.blocks.values()].map((b) => ({ id: b.id, runs: b.runs, text: b.text, rev: b.rev }));
}

function runsText(runs) {
  return (runs || []).map((r) => (r && r.text != null ? String(r.text) : '')).join('');
}

function writeEvent(res, event, data) {
  try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch (e) { /* client gone */ }
}

function broadcast(doc, event, data, except) {
  const room = roomFor(doc);
  for (const res of room.clients) {
    if (res === except) continue;
    writeEvent(res, event, data);
  }
}

function sse(req, res, doc, query) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const room = roomFor(doc);
  room.clients.add(res);
  writeEvent(res, 'init', { doc, blocks: snapshot(doc), peers: room.clients.size });
  broadcast(doc, 'peers', { count: room.clients.size }, res);
  const ping = setInterval(() => writeEvent(res, 'ping', { t: Date.now() }), 15000);
  const drop = () => {
    clearInterval(ping);
    room.clients.delete(res);
    broadcast(doc, 'peers', { count: room.clients.size });
    try { res.end(); } catch (e) { /* already closed */ }
  };
  req.on('close', drop);
  req.on('error', drop);
  return true;
}

function sanitizeRuns(runs) {
  if (!Array.isArray(runs)) throw new Error('runs must be an array');
  if (runs.length > MAX_RUNS) throw new Error('too many runs');
  return runs.map((r) => {
    if (!r || typeof r !== 'object') throw new Error('bad run');
    const out = { text: String(r.text == null ? '' : r.text).slice(0, 20000) };
    for (const k of ['bold', 'italic', 'underline', 'strike', 'superscript', 'subscript',
      'color', 'size', 'font', 'highlight', 'link', 'linkAnchor']) {
      if (r[k] != null) out[k] = typeof r[k] === 'string' ? r[k].slice(0, 500) : r[k];
    }
    return out;
  });
}

function update(doc, body) {
  const room = roomFor(doc);
  const by = body && body.id ? String(body.id).slice(0, 80) : null;
  const incoming = body && Array.isArray(body.blocks) ? body.blocks : null;
  if (!by) { const e = new Error('id is required'); e.code = 'NO_ID'; throw e; }
  if (!incoming) { const e = new Error('blocks must be an array'); e.code = 'NO_BLOCKS'; throw e; }
  if (incoming.length > 400) { const e = new Error('too many blocks in one update'); e.code = 'TOO_MANY'; throw e; }

  const accepted = [];
  for (const rec of incoming) {
    if (!rec || typeof rec.id !== 'string' || !rec.id) continue;
    const rev = Number(rec.rev) || 0;
    const prev = room.blocks.get(rec.id);
    if (prev && prev.rev >= rev) continue;        // stale write loses
    if (room.blocks.size >= MAX_BLOCKS && !prev) continue;

    let runs = sanitizeRuns(rec.runs);
    let text = rec.text != null ? String(rec.text).slice(0, 200000) : runsText(runs);
    let merged = false;
    let conflicts = 0;

    if (prev) {
      const baseRev = Number(rec.baseRev) || 0;
      const base = (prev.history || []).find((h) => h.rev === baseRev) ||
        (prev.history && prev.history.length ? prev.history[0] : null);
      // Both sides changed the paragraph since the revision the writer saw:
      // three-way merge instead of dropping one of the two edits.
      if (base && base.text !== prev.text && text !== prev.text) {
        const result = DM.merge3(base.text, prev.text, text);
        text = result.text;
        conflicts = result.conflicts;
        merged = result.clean;
        if (merged) runs = DM.patchRuns(prev.runs, text);
      }
    }

    const entry = { id: rec.id, runs, text, rev, merged, conflicts };
    entry.history = (prev && prev.history ? prev.history.slice(-29) : []);
    if (prev) entry.history.push({ rev: prev.rev, text: prev.text });
    else entry.history.push({ rev: 0, text: rec.baseText != null ? String(rec.baseText).slice(0, 200000) : '' });
    room.blocks.set(rec.id, entry);
    accepted.push(entry);
  }
  if (accepted.length) broadcast(doc, 'update', { by, blocks: accepted });
  const last = accepted[accepted.length - 1] || null;
  return {
    accepted: accepted.length,
    rev: last ? last.rev : 0,
    block: last ? { id: last.id, text: last.text, runs: last.runs, rev: last.rev, merged: !!last.merged, conflicts: last.conflicts || 0 } : null,
  };
}

function block(doc, id) {
  const room = roomFor(doc);
  const b = room.blocks.get(id);
  return b ? { id: b.id, text: b.text, runs: b.runs, rev: b.rev } : null;
}

function stats() {
  return [...rooms.entries()].map(([doc, r]) => ({ doc, blocks: r.blocks.size, clients: r.clients.size }));
}

module.exports = { sse, update, snapshot, block, stats };
