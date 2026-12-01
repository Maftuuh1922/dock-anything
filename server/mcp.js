#!/usr/bin/env node
/*
 * DockAnything MCP server — Model Context Protocol over stdio.
 * Lets any MCP client (Hermes, opencode, Claude Code, Cursor, ...) open, read,
 * edit and save DOCX files through the DockAnything engine.
 *
 * Zero dependencies: hand-rolled JSON-RPC 2.0 framing (newline-delimited).
 *
 * Run:  node server/mcp.js            (stdio transport)
 * Env:  DOCK_WORKSPACE  directory documents must live in (default: cwd)
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

// --- load engine (browser-style globals) ------------------------------------
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  // eslint-disable-next-line no-new-func
  new Function(require('node:fs').readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

const WORKSPACE = path.resolve(process.env.DOCK_WORKSPACE || process.cwd());
const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'dock-anything', version: '1.0.0' };

/** @type {Map<string, {id:string, file:string, doc:any, dirty:boolean}>} */
const open = new Map();
let seq = 0;

function workspacePath(p) {
  const abs = path.resolve(WORKSPACE, p);
  const rel = path.relative(WORKSPACE, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`path escapes workspace: ${p} (workspace is ${WORKSPACE})`);
  }
  return abs;
}

function docSummary(entry) {
  const paras = DK.ops.allParagraphs(entry.doc);
  const tables = entry.doc.blocks.filter((b) => b.type === 'table').length;
  const tracked = paras.reduce((n, e) =>
    n + e.block.runs.filter((r) => r.insAuthor || r.delAuthor).length, 0);
  return {
    id: entry.id,
    file: path.relative(WORKSPACE, entry.file),
    blocks: entry.doc.blocks.length,
    paragraphs: paras.length,
    tables,
    tracked_runs: tracked,
    dirty: entry.dirty,
    preview: DK.ops.docText(entry.doc).slice(0, 400),
  };
}

async function openDoc(file) {
  const abs = workspacePath(file);
  const key = abs;
  if (open.has(key)) return open.get(key);
  const bytes = new Uint8Array(fs.readFileSync(abs));
  const doc = await DK.docx.parseDocx(bytes);
  const entry = { id: 'doc' + (++seq), file: abs, doc, dirty: false };
  open.set(key, entry);
  open.set(entry.id, entry);
  return entry;
}

function requireDoc(id) {
  const entry = open.get(id);
  if (!entry) throw new Error(`unknown document id: ${id} (use dock_open first)`);
  return entry;
}

async function saveDoc(entry) {
  const out = await DK.docx.serializeDocx(entry.doc);
  fs.writeFileSync(entry.file, Buffer.from(out));
  entry.dirty = false;
  return { file: path.relative(WORKSPACE, entry.file), bytes: out.length };
}

// --- tool definitions --------------------------------------------------------

const TOOLS = [
  {
    name: 'dock_open',
    description: 'Open a DOCX file from the workspace and return its structure (block ids, paragraph count, preview). Returns a document id for further tools.',
    inputSchema: {
      type: 'object',
      properties: { file: { type: 'string', description: 'Path to the .docx, relative to the workspace' } },
      required: ['file'],
    },
  },
  {
    name: 'dock_read',
    description: 'Read the full plain text of an open document, or a single paragraph by id.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Document id from dock_open' },
        paragraph_id: { type: 'string', description: 'Optional: read only this paragraph' },
      },
      required: ['id'],
    },
  },
  {
    name: 'dock_structure',
    description: 'List every block of an open document with its id, type, style and text — use this to find paragraph ids to edit.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'dock_replace',
    description: 'Find and replace text in an open document. With tracked=true the change is recorded as a Word tracked change (w:ins/w:del) that a human can accept/reject.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        find: { type: 'string' },
        replace: { type: 'string' },
        all: { type: 'boolean', description: 'Replace every occurrence (default false = first only)' },
        tracked: { type: 'boolean', description: 'Record as a tracked change (default false)' },
        author: { type: 'string', description: 'Author shown in Word review pane for tracked changes' },
      },
      required: ['id', 'find', 'replace'],
    },
  },
  {
    name: 'dock_insert_paragraph',
    description: 'Insert a new paragraph after an existing block (or at the top).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        after_block_id: { type: 'string', description: 'Block id to insert after; omit to insert at top' },
        text: { type: 'string' },
        style: { type: 'string', description: 'Optional paragraph style, e.g. Heading1' },
      },
      required: ['id', 'text'],
    },
  },
  {
    name: 'dock_delete_block',
    description: 'Delete a top-level block (paragraph or table) by id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, block_id: { type: 'string' } },
      required: ['id', 'block_id'],
    },
  },
  {
    name: 'dock_format',
    description: 'Apply character formatting (bold, italic, underline, strike, color, size) to a character range of one paragraph.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        paragraph_id: { type: 'string' },
        start: { type: 'number', description: 'Start character offset (0-based)' },
        end: { type: 'number', description: 'End character offset (exclusive)' },
        bold: { type: 'boolean' },
        italic: { type: 'boolean' },
        underline: { type: 'boolean' },
        strike: { type: 'boolean' },
        color: { type: 'string', description: 'Hex color without #, e.g. FF0000' },
        size: { type: 'number', description: 'Font size in points' },
      },
      required: ['id', 'paragraph_id', 'start', 'end'],
    },
  },
  {
    name: 'dock_review',
    description: 'Accept or reject all tracked changes in the document.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        action: { type: 'string', enum: ['accept', 'reject'] },
      },
      required: ['id', 'action'],
    },
  },
  {
    name: 'dock_save',
    description: 'Write the edited document back to its .docx file on disk.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'dock_list',
    description: 'List .docx files in the workspace.',
    inputSchema: {
      type: 'object',
      properties: { dir: { type: 'string', description: 'Subdirectory of the workspace (default: root)' } },
    },
  },
];

// --- tool execution ----------------------------------------------------------

async function callTool(name, args) {
  switch (name) {
    case 'dock_open': {
      const entry = await openDoc(args.file);
      return docSummary(entry);
    }
    case 'dock_read': {
      const entry = requireDoc(args.id);
      if (args.paragraph_id) {
        const hit = DK.ops.allParagraphs(entry.doc).find((e) => e.block.id === args.paragraph_id);
        if (!hit) throw new Error(`paragraph not found: ${args.paragraph_id}`);
        return { paragraph_id: args.paragraph_id, text: DK.ops.paragraphText(hit.block) };
      }
      return { id: entry.id, text: DK.ops.docText(entry.doc) };
    }
    case 'dock_structure': {
      const entry = requireDoc(args.id);
      return {
        id: entry.id,
        blocks: entry.doc.blocks.map((b, i) => {
          if (b.type === 'paragraph') {
            return { index: i, id: b.id, type: 'paragraph', style: b.style || 'Normal',
              text: DK.ops.paragraphText(b).slice(0, 200) };
          }
          if (b.type === 'table') return { index: i, id: b.id, type: 'table', rows: b.rows.length };
          return { index: i, id: b.id, type: 'raw' };
        }),
      };
    }
    case 'dock_replace': {
      const entry = requireDoc(args.id);
      const n = DK.ops.replaceInDoc(entry.doc, args.find, args.replace, {
        all: !!args.all,
        trackInsert: !!args.tracked,
        trackDelete: !!args.tracked,
        author: args.author || 'DockAnything MCP',
      });
      if (n) entry.dirty = true;
      return { replacements: n, dirty: entry.dirty, tracked: !!args.tracked };
    }
    case 'dock_insert_paragraph': {
      const entry = requireDoc(args.id);
      const p = DK.ops.insertParagraph(entry.doc, args.after_block_id || null, args.text, args.style);
      entry.dirty = true;
      return { inserted_block_id: p.id, dirty: true };
    }
    case 'dock_delete_block': {
      const entry = requireDoc(args.id);
      DK.ops.deleteBlock(entry.doc, args.block_id);
      entry.dirty = true;
      return { deleted: args.block_id, dirty: true };
    }
    case 'dock_format': {
      const entry = requireDoc(args.id);
      const hit = DK.ops.allParagraphs(entry.doc).find((e) => e.block.id === args.paragraph_id);
      if (!hit) throw new Error(`paragraph not found: ${args.paragraph_id}`);
      const attrs = {};
      for (const k of ['bold', 'italic', 'underline', 'strike', 'color', 'size']) {
        if (args[k] !== undefined) attrs[k] = args[k];
      }
      DK.ops.formatRange(hit.block, args.start, args.end, attrs);
      entry.dirty = true;
      return { formatted: args.paragraph_id, range: [args.start, args.end], dirty: true };
    }
    case 'dock_review': {
      const entry = requireDoc(args.id);
      if (args.action === 'accept') DK.ops.acceptChanges(entry.doc);
      else if (args.action === 'reject') DK.ops.rejectChanges(entry.doc);
      else throw new Error(`unknown action: ${args.action}`);
      entry.dirty = true;
      return { action: args.action, dirty: true };
    }
    case 'dock_save': {
      const entry = requireDoc(args.id);
      return saveDoc(entry);
    }
    case 'dock_list': {
      const dir = path.resolve(WORKSPACE, args.dir || '.');
      const rel = path.relative(WORKSPACE, dir);
      if (rel.startsWith('..')) throw new Error('dir escapes workspace');
      const items = fs.readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.docx'))
        .map((d) => path.join(args.dir || '.', d.name).replace(/\\/g, '/'));
      return { workspace: WORKSPACE, files: items };
    }
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

// --- JSON-RPC over stdio -----------------------------------------------------

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handle(msg) {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
  if (method === 'ping') { reply(id, {}); return; }

  if (method === 'tools/list') {
    reply(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    try {
      const result = await callTool(name, args);
      reply(id, {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        isError: false,
      });
    } catch (err) {
      reply(id, {
        content: [{ type: 'text', text: `Error: ${err.message}` }],
        isError: true,
      });
    }
    return;
  }

  if (id !== undefined) replyError(id, -32601, `method not found: ${method}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
    return;
  }
  handle(msg).catch((err) => {
    if (msg.id !== undefined) replyError(msg.id, -32603, err.message);
  });
});
rl.on('close', () => process.exit(0));

process.stderr.write(`dock-anything MCP ready (workspace: ${WORKSPACE})\n`);
