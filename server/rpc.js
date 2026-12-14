#!/usr/bin/env node
/*
 * DockAnything — Universal Language-Agnostic JSON-RPC 2.0 Engine Bridge (`dock rpc`).
 *
 * Container-free, port-free, zero-dependency bridge over newline-delimited
 * JSON-RPC 2.0 on stdin/stdout. Any programming language (Python, PHP, Go,
 * Ruby, Java, Rust, C#, Elixir, Bash) spawns `dock rpc` once and invokes the
 * full canonical Document API with millisecond latency and ~25 MB RAM.
 *
 * The exact same dispatcher (`dispatchRpc`) also backs `POST /api/v1/doc-api`
 * over HTTP, so stdio and HTTP speak one identical contract.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { DockClient } = require('../index.js');

const METHODS = [
  'system.ping', 'system.methods', 'system.capabilities',
  'doc.create', 'doc.open', 'doc.close', 'doc.list', 'doc.save', 'doc.export',
  'doc.stats', 'doc.setMode', 'doc.setAuthor',
  'doc.query.match', 'doc.replace', 'doc.insert', 'doc.delete', 'doc.format',
  'doc.plan', 'doc.applyPlan',
  'doc.trackChanges.list', 'doc.trackChanges.get', 'doc.trackChanges.decide',
  'doc.trackChanges.acceptAll', 'doc.trackChanges.rejectAll',
  'doc.comments.list', 'doc.comments.add', 'doc.comments.reply',
  'doc.comments.resolve', 'doc.comments.delete',
  'doc.fields.list', 'doc.fields.get', 'doc.fields.set', 'doc.fields.create', 'doc.fields.lock',
  'doc.tables.list', 'doc.tables.getCell', 'doc.tables.setCell',
  'doc.tables.addRow', 'doc.tables.deleteRow', 'doc.tables.addColumn', 'doc.tables.deleteColumn',
  'doc.tables.applyStyle', 'doc.tables.mergeCells', 'doc.tables.splitCell', 'doc.tables.setColumnWidths',
  'doc.bookmarks.list', 'doc.bookmarks.add', 'doc.bookmarks.remove',
  'doc.watermark.get', 'doc.watermark.set', 'doc.watermark.remove',
  'doc.compare', 'doc.renderTemplate', 'doc.seal.sign', 'doc.seal.verify', 'doc.seal.get',
  'doc.history.beginGroup', 'doc.history.endGroup', 'doc.history.undo', 'doc.history.redo', 'doc.history.status',
];

function createDispatcher(opts = {}) {
  const workspace = opts.workspace ? path.resolve(opts.workspace) : null;
  const client = new DockClient({ author: opts.author || 'DockAnything' });
  const sessions = new Map();
  let nextHandle = 1;

  function resolveSafePath(p) {
    if (!p) return null;
    if (!workspace) return path.resolve(p);
    if (path.isAbsolute(p)) {
      const rel = path.relative(workspace, p);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        const e = new Error('path escapes workspace: ' + p);
        e.code = 'PATH_FORBIDDEN';
        throw e;
      }
      return p;
    }
    const abs = path.resolve(workspace, p);
    const rel = path.relative(workspace, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      const e = new Error('path escapes workspace: ' + p);
      e.code = 'PATH_FORBIDDEN';
      throw e;
    }
    return abs;
  }

  function getDoc(params) {
    const id = params && (params.docId || params.handle || params.id);
    const doc = sessions.get(id);
    if (!doc) {
      const e = new Error('unknown document handle: ' + id);
      e.code = 'UNKNOWN_DOC';
      throw e;
    }
    return doc;
  }

  async function dispatch(method, params = {}) {
    params = params || {};
    switch (method) {
      case 'system.ping':
        return { ok: true, pong: true, pid: process.pid, engine: 'dock-anything' };
      case 'system.methods':
        return { ok: true, methods: METHODS };
      case 'system.capabilities':
        return client.capabilities();

      case 'doc.create': {
        const doc = await client.create(params);
        const docId = 'doc-' + (nextHandle++);
        sessions.set(docId, doc);
        return { ok: true, docId, revision: doc.revision, mode: doc.mode, stats: doc.stats() };
      }
      case 'doc.open': {
        let input;
        if (params.bytesBase64) input = Buffer.from(String(params.bytesBase64), 'base64');
        else if (params.file) input = resolveSafePath(params.file);
        else throw Object.assign(new Error('doc.open requires { file } or { bytesBase64 }'), { code: 'INVALID_ARGUMENT' });
        const doc = await client.open(input, {
          author: params.author,
          documentMode: params.documentMode || params.mode,
        });
        const docId = 'doc-' + (nextHandle++);
        sessions.set(docId, doc);
        return { ok: true, docId, revision: doc.revision, mode: doc.mode, stats: doc.stats() };
      }
      case 'doc.close': {
        const id = params.docId || params.handle;
        const existed = sessions.delete(id);
        return { ok: true, closed: existed, docId: id };
      }
      case 'doc.list':
        return {
          ok: true,
          docs: Array.from(sessions.entries()).map(([docId, d]) => ({
            docId, filePath: d.filePath, revision: d.revision, mode: d.mode,
          })),
        };
      case 'doc.save': {
        const doc = getDoc(params);
        if (params.out || params.file || (!params.returnBase64 && doc.filePath)) {
          const targetOut = resolveSafePath(params.out || params.file || doc.filePath);
          const res = await doc.save({ out: targetOut });
          if (params.returnBase64) {
            res.bytesBase64 = fs.readFileSync(targetOut).toString('base64');
          }
          return res;
        }
        const buf = await doc.toBuffer();
        return { ok: true, bytes: buf.length, revision: doc.revision, bytesBase64: buf.toString('base64') };
      }
      case 'doc.export': {
        const doc = getDoc(params);
        const fmt = (params.format || 'docx').toLowerCase();
        if (fmt === 'pdf') {
          const pdfBytes = doc.export.toPdf(params);
          return { format: 'pdf', bytesBase64: Buffer.from(pdfBytes).toString('base64'), bytes: pdfBytes.length };
        }
        if (fmt === 'docx') {
          const buf = await doc.toBuffer();
          return { ok: true, format: 'docx', bytes: buf.length, bytesBase64: buf.toString('base64') };
        }
        if (fmt === 'html') return { ok: true, format: 'html', content: doc.export.toHtml() };
        if (fmt === 'markdown' || fmt === 'md') return { ok: true, format: 'markdown', content: doc.export.toMarkdown() };
        if (fmt === 'text' || fmt === 'txt') return { ok: true, format: 'text', content: doc.export.toText() };
        if (fmt === 'json') return { ok: true, format: 'json', content: doc.export.toJson() };
        throw Object.assign(new Error('unsupported export format: ' + fmt), { code: 'INVALID_ARGUMENT' });
      }
      case 'doc.stats': return getDoc(params).stats();
      case 'doc.setMode': return getDoc(params).setMode(params.mode);
      case 'doc.setAuthor': return getDoc(params).setAuthor(params.author);

      case 'doc.query.match': return getDoc(params).query.match(params);
      case 'doc.replace': return getDoc(params).replace(params);
      case 'doc.insert': return getDoc(params).insert(params);
      case 'doc.delete': return getDoc(params).delete(params);
      case 'doc.format': return getDoc(params).format(params);
      case 'doc.plan': return getDoc(params).plan(params.ops || params.operations);
      case 'doc.applyPlan': return getDoc(params).applyPlan(params.ops || params.operations);

      case 'doc.trackChanges.list': return { ok: true, items: getDoc(params).trackChanges.list() };
      case 'doc.trackChanges.get': return { ok: true, item: getDoc(params).trackChanges.get(params.id) };
      case 'doc.trackChanges.decide': return getDoc(params).trackChanges.decide(params);
      case 'doc.trackChanges.acceptAll': return getDoc(params).trackChanges.acceptAll();
      case 'doc.trackChanges.rejectAll': return getDoc(params).trackChanges.rejectAll();

      case 'doc.comments.list': return { ok: true, items: getDoc(params).comments.list(params) };
      case 'doc.comments.add': return getDoc(params).comments.add(params);
      case 'doc.comments.reply': return getDoc(params).comments.reply(params);
      case 'doc.comments.resolve': return getDoc(params).comments.resolve(params);
      case 'doc.comments.delete': return getDoc(params).comments.delete(params);

      case 'doc.fields.list': return { ok: true, items: getDoc(params).fields.list() };
      case 'doc.fields.get': return { ok: true, field: getDoc(params).fields.get(params.tag) };
      case 'doc.fields.set': return getDoc(params).fields.set(params.tag, params.value, params);
      case 'doc.fields.create': return getDoc(params).fields.create(params);
      case 'doc.fields.lock': return getDoc(params).fields.lock(params.tag, params.lock);

      case 'doc.tables.list': return { ok: true, items: getDoc(params).tables.list() };
      case 'doc.tables.getCell': return getDoc(params).tables.getCell(params);
      case 'doc.tables.setCell': return getDoc(params).tables.setCell(params);
      case 'doc.tables.addRow': return getDoc(params).tables.addRow(params);
      case 'doc.tables.deleteRow': return getDoc(params).tables.deleteRow(params);
      case 'doc.tables.addColumn': return getDoc(params).tables.addColumn(params);
      case 'doc.tables.deleteColumn': return getDoc(params).tables.deleteColumn(params);
      case 'doc.tables.applyStyle': return getDoc(params).tables.applyStyle(params);
      case 'doc.tables.mergeCells': return getDoc(params).tables.mergeCells(params);
      case 'doc.tables.splitCell': return getDoc(params).tables.splitCell(params);
      case 'doc.tables.setColumnWidths': return getDoc(params).tables.setColumnWidths(params);

      case 'doc.bookmarks.list': return { ok: true, items: getDoc(params).bookmarks.list() };
      case 'doc.bookmarks.add': return getDoc(params).bookmarks.add(params);
      case 'doc.bookmarks.remove': return getDoc(params).bookmarks.remove(params);

      case 'doc.watermark.get': return { ok: true, watermark: getDoc(params).watermark.get() };
      case 'doc.watermark.set': return getDoc(params).watermark.set(params);
      case 'doc.watermark.remove': return getDoc(params).watermark.remove();
      case 'doc.renderTemplate': return getDoc(params).renderTemplate(params.data || {}, params);
      case 'doc.seal.sign': return getDoc(params).seal.sign(params);
      case 'doc.seal.verify': return getDoc(params).seal.verify();
      case 'doc.seal.get': return { seal: getDoc(params).seal.get() };

      case 'doc.compare': {
        const doc = getDoc(params);
        let other;
        if (params.otherDocId) other = sessions.get(params.otherDocId);
        else if (params.otherBytesBase64) other = Buffer.from(String(params.otherBytesBase64), 'base64');
        else if (params.otherFile) other = resolveSafePath(params.otherFile);
        else throw Object.assign(new Error('doc.compare requires otherDocId, otherFile, or otherBytesBase64'), { code: 'INVALID_ARGUMENT' });
        return await doc.compareWith(other, { author: params.author });
      }

      case 'doc.history.beginGroup': return getDoc(params).history.beginGroup();
      case 'doc.history.endGroup': return getDoc(params).history.endGroup(params);
      case 'doc.history.undo': return getDoc(params).history.undo();
      case 'doc.history.redo': return getDoc(params).history.redo();
      case 'doc.history.status': return getDoc(params).history.status();

      default:
        throw Object.assign(new Error('Method not found: ' + method), { code: 'METHOD_NOT_FOUND', rpcCode: -32601 });
    }
  }

  async function handleRequest(req) {
    const id = req && req.id !== undefined ? req.id : null;
    try {
      if (!req || typeof req !== 'object' || typeof req.method !== 'string') {
        throw Object.assign(new Error('Invalid JSON-RPC request'), { code: 'INVALID_REQUEST', rpcCode: -32600 });
      }
      const result = await dispatch(req.method, req.params || {});
      return { jsonrpc: '2.0', id, result };
    } catch (e) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: e.rpcCode || -32000,
          message: e.message || String(e),
          data: { code: e.code || 'ERROR' },
        },
      };
    }
  }

  return { dispatch, handleRequest, sessions, METHODS };
}

function runStdio(opts = {}) {
  const rpc = createDispatcher(opts);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (e) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: null,
        error: { code: -32700, message: 'Parse error: ' + e.message },
      }) + '\n');
      return;
    }
    const resp = await rpc.handleRequest(parsed);
    process.stdout.write(JSON.stringify(resp) + '\n');
  });
}

if (require.main === module) {
  const wsArg = process.argv[2] && !process.argv[2].startsWith('-') ? process.argv[2] : null;
  runStdio({ workspace: wsArg || process.env.DOCK_WORKSPACE || null });
}

module.exports = { createDispatcher, runStdio, METHODS };
