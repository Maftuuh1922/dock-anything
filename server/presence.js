#!/usr/bin/env node
/*
 * Presence for shared documents — who is here, and where their caret is.
 *
 * Server-sent events, no dependencies and no sticky state on disk: one room per
 * document held in memory. Clients GET /api/v1/presence/<doc> to subscribe and
 * POST /api/v1/presence/<doc> to announce themselves or move their cursor.
 */
'use strict';

const rooms = new Map(); // doc -> Set<client>

const COLORS = ['#b00020', '#185abd', '#0f7b3f', '#8a4b00', '#6b2fb3', '#00707a', '#a3006b', '#3b4b00'];

function colorFor(id) {
  let h = 0;
  for (let i = 0; i < String(id).length; i++) h = (h * 31 + String(id).charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length];
}

function room(doc) {
  const key = String(doc);
  if (!rooms.has(key)) rooms.set(key, new Map());
  return rooms.get(key);
}

function snapshot(doc) {
  return {
    doc: String(doc),
    people: [...room(doc).values()].map((c) => ({ id: c.id, name: c.name, color: c.color, cursor: c.cursor || null, lastSeen: c.lastSeen })),
  };
}

function broadcast(doc, event, data) {
  const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of room(doc).values()) {
    try { client.res.write(line); } catch (e) { /* client gone; close handler cleans it */ }
  }
}

function sse(req, res, url) {
  const doc = decodeURIComponent(url.pathname.replace('/api/v1/presence/', ''));
  const id = url.searchParams.get('id') || 'anon-' + Math.random().toString(36).slice(2, 8);
  const name = (url.searchParams.get('name') || 'Tamu').slice(0, 60);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');

  const client = { id, name, color: colorFor(id), res, lastSeen: new Date().toISOString(), cursor: null };
  const peers = room(doc);
  // Replace an older connection for the same client id.
  const previous = peers.get(id);
  if (previous) { try { previous.res.end(); } catch (e) { /* ignore */ } }
  peers.set(id, client);

  res.write(`event: presence\ndata: ${JSON.stringify(snapshot(doc))}\n\n`);
  broadcast(doc, 'join', snapshot(doc));

  const heartbeat = setInterval(() => {
    client.lastSeen = new Date().toISOString();
    try { res.write(': ping ' + Date.now() + '\n\n'); } catch (e) { /* close handler cleans up */ }
  }, 15000);

  const close = () => {
    clearInterval(heartbeat);
    peers.delete(id);
    broadcast(doc, 'leave', { id, name, people: peers.size });
    try { res.end(); } catch (e) { /* ignore */ }
  };
  req.on('close', close);
  req.on('aborted', close);
}

function update(doc, body) {
  const key = String(doc);
  const id = body && body.id;
  if (!id) throw Object.assign(new Error('id is required'), { code: 'NO_ID' });
  let client = room(key).get(id);
  if (!client) {
    // Announcement without an open SSE stream: keep it as a short-lived entry so
    // SSE subscribers still learn the person is editing.
    client = { id, name: (body.name || 'Tamu').slice(0, 60), color: colorFor(id), res: { write() {} }, cursor: null };
    room(key).set(id, client);
  }
  if (body.name) client.name = String(body.name).slice(0, 60);
  if (body.cursor !== undefined) client.cursor = body.cursor;
  client.lastSeen = new Date().toISOString();
  const state = { id: client.id, name: client.name, color: client.color, cursor: client.cursor, lastSeen: client.lastSeen };
  broadcast(key, 'cursor', state);
  return state;
}

module.exports = { sse, update, snapshot, colorFor, rooms };
