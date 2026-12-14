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
const { Replica } = require('../lib/crdt');

function seedReplica(text) {
  const r = new Replica({ site: 'srv' });
  let anchor = null;
  for (const ch of Array.from(String(text || ''))) {
    const seq = ++r.clock;
    r.apply({ type: 'insert', id: { site: r.site, seq }, anchor, ch });
    anchor = { site: r.site, seq };
  }
  return r;
}

function offsetMap(base, current) {
  const script = DM.edits(base, current);
  const map = new Array(base.length + 1).fill(0);
  let b = 0, c = 0;
  for (const e of script) {
    while (b < e.start) { map[b] = c; b++; c++; }
    const removed = e.end - e.start;
    const added = Array.from(e.text || '').length;
    for (let k = 0; k <= removed; k++) map[b + k] = c;
    b = e.end; c += added;
  }
  while (b <= base.length) { map[b] = c; b++; c++; }
  return map;
}

function applyClientEdit(replica, baseText, nextText, currentText) {
  const map = offsetMap(baseText, currentText);
  const edits = DM.edits(baseText, nextText);
  for (let i = edits.length - 1; i >= 0; i--) {
    const e = edits[i];
    const start = Math.max(0, Math.min(map[e.start], replica.length));
    const end = Math.max(start, Math.min(map[e.end], replica.length));
    const vis = replica._visibleNodes();
    for (let k = end - 1; k >= start; k--) replica.apply({ type: 'delete', id: vis[k].id });
    const vis2 = replica._visibleNodes();
    let anchor = start > 0 ? vis2[start - 1].id : null;
    for (const ch of Array.from(e.text || '')) {
      const seq = ++replica.clock;
      const id = { site: replica.site, seq };
      replica.apply({ type: 'insert', id, anchor, ch });
      anchor = id;
    }
  }
  return replica.text();
}

const MAX_ROOMS = 500;
const MAX_BLOCKS = 5000;
const MAX_RUNS = 4000;
const rooms = new Map();

function roomFor(doc) {
  let room = rooms.get(doc);
  if (!room) {
    if (rooms.size >= MAX_ROOMS) rooms.delete(rooms.keys().next().value);
    room = { blocks: new Map(), clients: new Set(), peers: new Map(), events: [], touched: Date.now() };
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
  const activePeers = listPeers(doc);
  writeEvent(res, 'init', { doc, blocks: snapshot(doc), peers: room.clients.size, presence: activePeers, recentEvents: room.events.slice(-25) });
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

    let replica = null;
    if (prev) {
      const baseRev = Number(rec.baseRev) || 0;
      const base = (prev.history || []).find((h) => h.rev === baseRev) ||
        (prev.history && prev.history.length ? prev.history[0] : null);
      replica = prev.replica || seedReplica(prev.text);
      const baseText = rec.baseText != null ? String(rec.baseText) : (base ? base.text : null);
      if (baseText != null && text !== prev.text) {
        const before = replica.text();
        text = applyClientEdit(replica, baseText, text, prev.text);
        merged = text !== before;
        if (merged) runs = DM.patchRuns(prev.runs, text);
      }
    } else {
      replica = seedReplica(text);
    }

    const entry = { id: rec.id, runs, text, rev, merged, conflicts, replica };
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

function listPeers(doc) {
  const room = roomFor(doc);
  const now = Date.now();
  for (const [cid, info] of room.peers.entries()) {
    if (now - info.seen > 45000) room.peers.delete(cid);
  }
  return [...room.peers.values()];
}

function presence(doc, payload = {}) {
  const room = roomFor(doc);
  const clientId = String(payload.clientId || '').trim();
  if (!clientId) return { ok: false, error: 'clientId required' };
  if (payload.leave) {
    room.peers.delete(clientId);
    broadcast(doc, 'presence', { peers: listPeers(doc) });
    return { ok: true, peers: listPeers(doc) };
  }
  const entry = {
    clientId,
    name: String(payload.name || 'Anonymous').slice(0, 60),
    color: String(payload.color || '#2563eb').slice(0, 20),
    blockId: payload.blockId ? String(payload.blockId) : null,
    offset: Number.isFinite(Number(payload.offset)) ? Number(payload.offset) : 0,
    selectionEnd: Number.isFinite(Number(payload.selectionEnd)) ? Number(payload.selectionEnd) : null,
    mode: String(payload.mode || 'editing'),
    seen: Date.now(),
  };
  room.peers.set(clientId, entry);
  const peers = listPeers(doc);
  broadcast(doc, 'presence', { peers });
  return { ok: true, peer: entry, peers };
}

function roomEvent(doc, payload = {}) {
  const room = roomFor(doc);
  const kind = String(payload.kind || 'sync');
  const allowed = ['comment', 'field', 'redline', 'watermark', 'mode', 'table', 'sync'];
  if (!allowed.includes(kind)) return { ok: false, error: 'unsupported event kind: ' + kind };
  const evt = {
    id: 'ev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
    kind,
    by: String(payload.by || 'peer').slice(0, 60),
    data: payload.data || {},
    at: new Date().toISOString(),
  };
  room.events.push(evt);
  if (room.events.length > 100) room.events.shift();
  broadcast(doc, kind, evt);
  return { ok: true, event: evt };
}

module.exports = { sse, update, snapshot, block, stats, presence, listPeers, roomEvent };
