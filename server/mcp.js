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
 *       DOCK_TENANT_KEY (or DOCK_API_KEY)  confine the server to one
 *       tenant's workspace; invalid/revoked keys refuse to start (#17)
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

// --- load engine (browser-style globals) ------------------------------------
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js', 'pdf-writer.js', 'doc-api.js']) {
  // eslint-disable-next-line no-new-func
  new Function(require('node:fs').readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;
const BLOCKS = require('./blocks');
const CHAT = require('./chat');
const GOAL = require('../lib/goal');
const BINDINGS = require('../lib/bindings');
const IMPORT = require('../lib/import');
const NEGOTIATE = require('../lib/negotiate');
const BOARD = require('../lib/board');
const TENANT = require('../lib/tenant');

let WORKSPACE = path.resolve(process.env.DOCK_WORKSPACE || process.cwd());
// Per-tenant keys (ticket #17): when the MCP server runs with a tenant
// key (DOCK_TENANT_KEY, or DOCK_API_KEY), every tool is confined to that
// tenant's workspace — the same workspacePath rule below, just a different
// root. An invalid or revoked key refuses to start: fail fast, loudly,
// rather than serving the wrong tenant's files.
const MCP_TENANT_KEY = process.env.DOCK_TENANT_KEY || process.env.DOCK_API_KEY || '';
let MCP_TENANT = null;
if (MCP_TENANT_KEY) {
  MCP_TENANT = TENANT.resolveKey(MCP_TENANT_KEY);
  if (!MCP_TENANT) {
    console.error('dock mcp: DOCK_TENANT_KEY is invalid or revoked — refusing to start');
    process.exit(1);
  }
  WORKSPACE = MCP_TENANT.workspace;
  console.error(`dock mcp: tenant '${MCP_TENANT.tenant}' — workspace ${WORKSPACE}`);
}
const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'dock-anything', version: require('../package.json').version };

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
    parts: {
      headers: (entry.doc.headers || []).map((h) => ({ type: h.type, part: h.part, text: DK.ops.headerFooterText(entry.doc, 'header', h.type) })),
      footers: (entry.doc.footers || []).map((h) => ({ type: h.type, part: h.part, text: DK.ops.headerFooterText(entry.doc, 'footer', h.type) })),
      footnotes: (entry.doc.footnotes || []).filter((f) => !f.special).map((f) => ({
        id: f.id, number: DK.ops.footnoteNumbers(entry.doc)[f.id] || null, text: DK.ops.footnoteText(entry.doc, f.id),
      })),
      comments: (entry.doc.comments || []).map((c) => ({
        id: c.id, number: DK.ops.commentNumbers(entry.doc)[c.id] || null, author: c.author, text: DK.ops.commentText(entry.doc, c.id),
      })),
      toc: entry.doc.toc ? { field: entry.doc.toc.field, entries: DK.ops.tocEntries(entry.doc) } : null,
    },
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

/** The open entry for a file, if one exists (opened or generated). */
function entryForFile(abs) {
  for (const entry of open.values()) if (entry.file === abs) return entry;
  return null;
}

/** Drop cached open entries for a file changed on disk (bind/refresh) —
 * the next dock_open re-reads the current bytes. */
function dropOpenForFile(abs) {
  for (const [key, entry] of [...open.entries()]) {
    if (entry.file === abs) open.delete(key);
  }
}

// --- tool definitions --------------------------------------------------------

const TOOLS = [
  {
    name: 'dock_generate',
    description: 'Create a new DOCX from a JSON block spec — the "document hand" of an agent. Blocks: title, heading {level}, paragraph {align,bold,footnote,comment}, list {ordered,items}, table {header,rows}, image {src data URL, alt, width, height}, header {text}, footer {text,pageNumber}, toc, pagebreak, spacer. Returns a document id that every other dock_* tool accepts. With a goal instead of blocks, runs the generate → verify → fix → verify loop (same loop as `dock goal`) and returns the loop result + final report: verify verdict, remaining placeholders, human decisions, assumptions.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Output .docx path relative to the workspace' },
        title: { type: 'string', description: 'Document title (rendered with the Title style)' },
        blocks: {
          type: 'array',
          description: 'Document blocks in reading order (required unless goal is given)',
          items: { type: 'object', properties: { type: { type: 'string' } } },
        },
        goal: { type: 'string', description: 'Plain-language goal, e.g. "buatkan faktur untuk PT Senja, jatuh tempo 14 hari" — runs the goal loop instead of building from blocks' },
        max_iterations: { type: 'number', description: 'Iteration limit for the goal loop (default 3, max 10). Only used with goal.' },
      },
      required: ['file'],
    },
  },
  {
    name: 'dock_import',
    description: 'Import any supported file from the workspace into one clean, verified .docx — the same universal import as `dock import` and POST /api/v1/import. Accepts ' + IMPORT.SUPPORTED_FORMATS.join(', ') + '. PDF/ODT/RTF/DOC go through LibreOffice headless (install it, or the tool fails with a clear error naming it); md/csv/html/txt are parsed by the engine; docx passes through byte-identical. The output is written only when verify passes (or force is set), and it opens for further tools like a generated document. Returns the document id plus format, converter, verify report and structure.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Source file path relative to the workspace' },
        out: { type: 'string', description: 'Output .docx path relative to the workspace (default: same name as .docx, or <base>-imported.docx for a .docx source)' },
        from: { type: 'string', description: 'Explicit format, overrides sniffing (' + IMPORT.SUPPORTED_FORMATS.join(', ') + ')' },
        force: { type: 'boolean', description: 'Write the output even when verify FAILs (default false)' },
      },
      required: ['file'],
    },
  },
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
  {
    name: 'dock_set_paragraph',
    description: 'Set paragraph formatting: alignment, style (Heading1/Heading2/Title...), indent, line spacing, shading.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        block_id: { type: 'string' },
        align: { type: 'string', enum: ['left', 'center', 'right', 'both'] },
        style: { type: 'string', description: 'Normal | Heading1 | Heading2 | Heading3 | Title | NoSpacing' },
        indent_left: { type: 'number', description: 'Left indent in twips (720 = 0.5 inch)' },
        line_spacing: { type: 'number', description: 'Line spacing as a multiple (1.0, 1.15, 1.5, 2.0)' },
        space_before: { type: 'number', description: 'Space before in twips' },
        space_after: { type: 'number', description: 'Space after in twips' },
        shading: { type: 'string', description: 'Hex fill like FFF2CC' },
      },
      required: ['id', 'block_id'],
    },
  },
  {
    name: 'dock_set_list',
    description: 'Turn a paragraph into a bullet or numbered list item, or remove list formatting.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        block_id: { type: 'string' },
        kind: { type: 'string', enum: ['bullet', 'number', 'none'] },
      },
      required: ['id', 'block_id', 'kind'],
    },
  },
  {
    name: 'dock_insert_table',
    description: 'Insert a table after a block (or at the end) with the given rows and columns.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        after_block_id: { type: 'string' },
        rows: { type: 'number' },
        cols: { type: 'number' },
      },
      required: ['id', 'rows', 'cols'],
    },
  },
  {
    name: 'dock_image_insert',
    description: 'Insert an image after a block (or at the top) as a real OOXML picture: the bytes are stored in word/media with a relationship, so the image survives round-trip and renders in the editor. Width/height are display pixels (default: the image native size); the result reports width/height in EMU (914400 per inch). Same operation as `dock image insert` and the editor Insert > Pictures button.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        after_block_id: { type: 'string', description: 'Block id to insert after; omit to insert at top' },
        image_base64: { type: 'string', description: 'Image bytes as base64 (png, jpg, gif, bmp)' },
        name: { type: 'string', description: 'File name, e.g. photo.png — sets the media part name' },
        alt: { type: 'string', description: 'Alt text for the picture' },
        width: { type: 'number', description: 'Display width in pixels (default: native size)' },
        height: { type: 'number', description: 'Display height in pixels' },
      },
      required: ['id', 'image_base64', 'name'],
    },
  },
  {
    name: 'dock_header_set',
    description: 'Set the header text of an open document (default, first-page, or even-pages header). Creates the header part (word/headerN.xml + relationship + content type + sectPr reference) when the document has none. Same operation as `dock header set`.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        text: { type: 'string', description: 'Header text (replaces the header content)' },
        type: { type: 'string', enum: ['default', 'first', 'even'], description: 'Which header (default: default)' },
      },
      required: ['id', 'text'],
    },
  },
  {
    name: 'dock_footer_set',
    description: 'Set the footer text of an open document (default, first-page, or even-pages footer). Creates the footer part when the document has none. With page_number=true a real PAGE field ("Page N", recomputed per page by Word) is appended. Same operation as `dock footer set`.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        text: { type: 'string', description: 'Footer text (replaces the footer content)' },
        type: { type: 'string', enum: ['default', 'first', 'even'], description: 'Which footer (default: default)' },
        page_number: { type: 'boolean', description: 'Append a PAGE field after the text' },
      },
      required: ['id', 'text'],
    },
  },
  {
    name: 'dock_footnote_add',
    description: 'Add a footnote anchored at the end of a paragraph: a marker run in the paragraph and a footnote entry in word/footnotes.xml. Returns the footnote id and its display number. Same operation as `dock footnote add`.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        block_id: { type: 'string', description: 'Paragraph block id to anchor the footnote to' },
        text: { type: 'string', description: 'Footnote text' },
      },
      required: ['id', 'block_id', 'text'],
    },
  },
  {
    name: 'dock_comment_add',
    description: 'Add a comment anchored to a paragraph: a comment range over the paragraph, a marker run, and a comment entry in word/comments.xml. Returns the comment id and its display number. Same operation as `dock comment add`.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        block_id: { type: 'string', description: 'Paragraph block id to anchor the comment to' },
        text: { type: 'string', description: 'Comment text' },
        author: { type: 'string', description: 'Comment author (default: DockAnything)' },
      },
      required: ['id', 'block_id', 'text'],
    },
  },
  {
    name: 'dock_toc_update',
    description: 'Rebuild the table of contents from the document\'s current headings: entry labels are rewritten, entries are added or removed to match the heading count, and hyperlinks/PAGEREF fields are re-linked. Inserts a Word field TOC at the top when the document has none. Same operation as `dock toc update`.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        after_block_id: { type: 'string', description: 'Block id to insert a new TOC after; omit to insert at the top (only used when no TOC exists yet)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'dock_set_page',
    description: 'Page setup: margins (twips), orientation (portrait/landscape), page size (letter/a4).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        margins: {
          type: 'object',
          properties: {
            top: { type: 'number' }, right: { type: 'number' },
            bottom: { type: 'number' }, left: { type: 'number' },
          },
        },
        orientation: { type: 'string', enum: ['portrait', 'landscape'] },
        size: { type: 'string', enum: ['letter', 'a4'] },
      },
      required: ['id'],
    },
  },
  {
    name: 'dock_negotiate',
    description: 'Negotiate two conflicting contract drafts toward the middle inside explicit human-set bounds (Fase 4). Two agents (one per party) exchange redline proposals turn by turn; every proposal is validated against the bounds before it is applied, and a proposal outside the bounds is rejected and logged. Refuses to start without bounds. The output .docx carries the final diff as tracked changes (author dock-negotiate) — nothing is agreed until a human runs dock_review accept|reject. Returns the full report: status, agreed values, turn log, verify verdict.',
    inputSchema: {
      type: 'object',
      properties: {
        draft_a: { type: 'string', description: 'Path to party A\'s draft .docx, relative to the workspace' },
        draft_b: { type: 'string', description: 'Path to party B\'s draft .docx, relative to the workspace' },
        bounds: {
          type: 'object',
          description: 'Human-set bounds: {ranges: {price: {min, max}, deadlineDays: {min, max}, durationMonths: {min, max}, penaltyPercent: {min, max}}, immutable?: ["clause text that must survive verbatim"], maxRounds?: 1-20}. Every term both drafts share needs a range.',
        },
        out: { type: 'string', description: 'Output .docx path relative to the workspace (default: <draft_a>.negotiated.docx)' },
        max_rounds: { type: 'number', description: 'Round limit override (default 6, max 20)' },
      },
      required: ['draft_a', 'draft_b', 'bounds'],
    },
  },
  {
    name: 'dock_board',
    description: 'Review one document with the editorial board (Fase 4): a drafter, a fact checker, a legal checker, and a style checker review the same document. Every finding is a block + reason + evidence. Findings with a safe mechanical fix (a wrong table total, double spaces, a repeated word) are written as tracked changes (author dock-board-<role>) — nothing is agreed until a human runs dock_review accept|reject. Local deterministic rules run offline; with DOCK_AI_API_KEY set each role also asks the provider for additional findings. Returns the full board report: findings per role, fixes, verify before/after.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Path to the .docx to review, relative to the workspace' },
        out: { type: 'string', description: 'Output .docx path relative to the workspace (default: <file>.board.docx)' },
      },
      required: ['file'],
    },
  },
  {
    name: 'dock_chat',
    description: 'Chat with a DOCX file while editing it. Local offline intents (summary, word count, structure, find, tracked replace, add paragraph) work without any key; with DOCK_AI_API_KEY set it uses an OpenAI-compatible provider. Edits are applied as tracked changes (author dock-chat) and saved only after verify PASS — on FAIL nothing is written.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Path to the .docx, relative to the workspace' },
        message: { type: 'string', description: 'What to ask or do, e.g. "ringkas dokumen ini" or "ganti \\"lama\\" dengan \\"baru\\""' },
        history: { type: 'array', description: 'Optional prior turns: [{role, content}]', items: { type: 'object', properties: { role: { type: 'string' }, content: { type: 'string' } } } },
      },
      required: ['file', 'message'],
    },
  },
  {
    name: 'dock_bind',
    description: 'Bind a paragraph or table cell of an open DOCX to a data source (JSON/CSV file, URL, or command output), so the block follows its source. Same operation as `dock bind`: resolves the source, writes the value into the block, stores the binding inside the .docx (dock/bindings.json), and saves the file immediately. Takes the open document id (from dock_open/dock_generate) because block ids are only meaningful against the open document — ids are not persisted in the .docx, a fresh parse assigns new ones. The target is a paragraph block id ("dk5") or a table cell ("dk9/r1c2" — row 1, col 1, 0-based, header is row 0). Exactly one source: json_file (+path), csv_file (+row +column), url (+path), or command (+path).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Document id from dock_open or dock_generate' },
        target: { type: 'string', description: 'Paragraph block id or table cell, e.g. "dk5" or "dk9/r1c2"' },
        json_file: { type: 'string', description: 'JSON source file, relative to the .docx directory' },
        csv_file: { type: 'string', description: 'CSV source file, relative to the .docx directory' },
        url: { type: 'string', description: 'HTTP(S) URL returning JSON (with path) or raw text' },
        command: { type: 'string', description: 'Shell command whose stdout is the value (JSON when path is given)' },
        path: { type: 'string', description: 'Dot path into JSON (json/url/command sources), e.g. "total"' },
        row: { type: 'number', description: 'CSV data row, 0-based (the header is not a row)' },
        column: { type: 'string', description: 'CSV column: header name, or a 0-based index as a string' },
      },
      required: ['id', 'target'],
    },
  },
  {
    name: 'dock_refresh',
    description: 'Re-resolve every binding of a DOCX from its sources, rewrite the model, and re-run verification automatically. Same operation as `dock refresh`: a refresh that fails verification — or has a binding whose source is missing or whose target cannot be placed — is reported with ok:false and the failing checks/errors, and the document is NOT written.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Path to the .docx, relative to the workspace' },
      },
      required: ['file'],
    },
  },
  {
    name: 'dock_doc_api',
    description: 'Invoke the canonical SuperDoc-class Document API on an open DOCX (Query -> Target -> Mutate -> Receipt, modes editing/suggesting/viewing, per-change trackChanges.decide, threaded comments, OOXML Content Control fields + locking, tables & styles, bookmarks, watermarks, atomic mutation plans, grouped undo/redo).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Open document id returned by dock_open or dock_generate' },
        op: { type: 'string', description: 'Document API operation, e.g. query.match, replace, insert, delete, setMode, trackChanges.list, trackChanges.decide, comments.list, comments.add, comments.reply, comments.resolve, fields.list, fields.create, fields.set, fields.lock, tables.list, tables.setCell, tables.addRow, tables.applyStyle, bookmarks.list, bookmarks.add, watermark.get, watermark.set, watermark.remove, plan, applyPlan, stats, export.markdown' },
        args: { type: 'object', description: 'Operation-specific arguments object' },
        mode: { type: 'string', enum: ['editing', 'suggesting', 'viewing'], description: 'Optional initial/override document mode' },
        author: { type: 'string', description: 'Optional author attribution for tracked changes and comments' },
      },
      required: ['id', 'op'],
    },
  },
  {
    name: 'dock_mail_merge',
    description: 'Run Mail-Merge template rendering ({{var}}, {{#each items}}...{{/each}}, {{#if cond}}...{{/if}}) on an open document or workspace DOCX file.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Open document id (provide either id or file)' },
        file: { type: 'string', description: 'Path to template DOCX inside workspace (if not already open)' },
        data: { type: 'object', description: 'JSON object with template values, arrays, and conditionals' },
        out: { type: 'string', description: 'Optional output DOCX path inside workspace (saves merged result)' },
        keep_unresolved: { type: 'boolean', description: 'Keep unmatched {{tags}} instead of blanking them (default false)' },
      },
      required: ['data'],
    },
  },
  {
    name: 'dock_seal_sign',
    description: 'Apply a tamper-evident Ed25519 + SHA-256 cryptographic audit seal inside a DOCX (customXml/dock-seal.json).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Open document id (provide either id or file)' },
        file: { type: 'string', description: 'Path to DOCX inside workspace' },
        signer: { type: 'string', description: 'Signer identity (e.g. "Hermes Legal Agent" or "PT Nusantara Legal")' },
        note: { type: 'string', description: 'Optional audit note recorded in the seal' },
        out: { type: 'string', description: 'Optional output DOCX path (defaults to saving file in place when file is passed)' },
      },
    },
  },
  {
    name: 'dock_seal_verify',
    description: 'Verify the Ed25519 + SHA-256 cryptographic audit seal of a DOCX to confirm whether content is intact or tampered.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Open document id (provide either id or file)' },
        file: { type: 'string', description: 'Path to DOCX inside workspace' },
      },
    },
  },
  {
    name: 'dock_export_pdf',
    description: 'Export a DOCX to a real PDF 1.4 file completely offline using DockAnything Pure-JS PDF engine (zero LibreOffice, zero Docker).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Open document id (provide either id or file)' },
        file: { type: 'string', description: 'Path to DOCX inside workspace' },
        out: { type: 'string', description: 'Output PDF path inside workspace (default: replaces .docx with .pdf)' },
        title: { type: 'string', description: 'Optional PDF metadata title' },
        author: { type: 'string', description: 'Optional PDF metadata author' },
      },
    },
  },
  {
    name: 'dock_watermark',
    description: 'Set or remove a Word-compatible OOXML page watermark (e.g. CONFIDENTIAL, DRAFT, APPROVED) on an open document.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Open document id' },
        text: { type: 'string', description: 'Watermark text (required unless remove=true)' },
        remove: { type: 'boolean', description: 'Set true to remove the watermark' },
        color: { type: 'string', description: 'Hex color (default #94a3b8)' },
        opacity: { type: 'number', description: 'Opacity 0.05..0.9 (default 0.22)' },
        diagonal: { type: 'boolean', description: 'Diagonal angle (default true)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'dock_field',
    description: 'Manage interactive OOXML Content Control (SDT) form fields: text, checkbox, dropdown, date, and signature blocks.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Open document id' },
        action: { type: 'string', enum: ['list', 'create', 'set', 'lock'], description: 'Operation to perform on fields' },
        tag: { type: 'string', description: 'Field tag identifier (required for create/set/lock)' },
        alias: { type: 'string', description: 'Human-readable field label' },
        field_type: { type: 'string', enum: ['text', 'checkbox', 'dropdown', 'date', 'signature'], description: 'Field type (for create)' },
        block_id: { type: 'string', description: 'Target paragraph block id (defaults to last paragraph for create)' },
        value: { type: 'string', description: 'Field text/date/dropdown value' },
        checked: { type: 'boolean', description: 'Checkbox checked state' },
        options: { type: 'array', items: { type: 'string' }, description: 'Dropdown choices' },
        signer: { type: 'string', description: 'Signer name for signature fields' },
        locked: { type: 'boolean', description: 'Lock state (for action=lock, default true)' },
      },
      required: ['id', 'action'],
    },
  },
  {
    name: 'dock_compare',
    description: 'Compare two DOCX files and generate a real Word Redline DOCX with native <w:ins> / <w:del> tracked changes.',
    inputSchema: {
      type: 'object',
      properties: {
        base_file: { type: 'string', description: 'Original/base DOCX path inside workspace' },
        revised_file: { type: 'string', description: 'Revised DOCX path inside workspace' },
        out: { type: 'string', description: 'Output redline DOCX path inside workspace' },
        author: { type: 'string', description: 'Author attribution for redline marks (default: DockAnything Compare)' },
      },
      required: ['base_file', 'revised_file', 'out'],
    },
  },
];

// --- tool execution ----------------------------------------------------------

async function callTool(name, args) {
  switch (name) {
    case 'dock_generate': {
      if (!args.file || typeof args.file !== 'string') {
        throw new Error('dock_generate needs {file, ...}');
      }
      const file = workspacePath(args.file);
      // Goal path (Fase 1, ticket #4): the same runGoal loop the CLI runs —
      // generate → verify → fix → verify until PASS or the iteration
      // limit — and the same final report, plus the open-document id.
      if (typeof args.goal === 'string' && args.goal.trim()) {
        const result = await GOAL.runGoal({
          goal: args.goal,
          out: file,
          maxIterations: args.max_iterations,
        });
        const id = `doc${++seq}`;
        open.set(id, { id, file, doc: BLOCKS.build(result.spec), dirty: false });
        return {
          ...result,
          id,
          file: path.relative(WORKSPACE, file),
          tool: 'dock_generate',
        };
      }
      if (!Array.isArray(args.blocks)) {
        throw new Error('dock_generate needs {file, blocks} — or {file, goal} to run the goal loop');
      }
      const doc = BLOCKS.build({ title: args.title, blocks: args.blocks });
      const bytes = await BLOCKS.toDocx(doc);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(bytes));
      const id = `doc${++seq}`;
      open.set(id, { id, file, doc, dirty: false });
      return {
        id,
        file: path.relative(WORKSPACE, file),
        bytes: bytes.length,
        blocks: doc.blocks.length,
        tool: 'dock_generate',
      };
    }
    case 'dock_import': {
      if (!args.file || typeof args.file !== 'string') {
        throw new Error('dock_import needs {file, ...}');
      }
      const input = workspacePath(args.file);
      const out = args.out ? workspacePath(args.out) : IMPORT.defaultOut(input);
      const result = await IMPORT.importFile(input, out, {
        force: !!args.force,
        from: args.from,
      });
      // The imported document opens for further tools, like a generated
      // one. Drop any stale open entry for the output file first (it was
      // just rewritten on disk).
      dropOpenForFile(result.out);
      const doc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(result.out)));
      const id = `doc${++seq}`;
      open.set(id, { id, file: result.out, doc, dirty: false });
      return {
        id,
        file: path.relative(WORKSPACE, result.out),
        format: result.format,
        via: result.via,
        bytes: result.bytes,
        verify: result.verify,
        structure: result.structure,
        tool: 'dock_import',
      };
    }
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
            const row = {
              index: i, id: b.id, type: 'paragraph', style: b.style || 'Normal',
              text: DK.ops.paragraphText(b).slice(0, 200),
            };
            const images = (b.runs || []).filter((r) => r.image).map((r) => ({
              rel_id: r.image.relId, target: r.image.target, name: r.image.name,
              alt: r.image.alt || '', width: r.image.width, height: r.image.height,
            }));
            if (images.length) row.images = images;
            return row;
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
    case 'dock_set_paragraph': {
      const entry = requireDoc(args.id);
      const attrs = {};
      if (args.align) attrs.jc = args.align;
      if (args.style !== undefined) attrs.style = args.style === 'Normal' ? null : args.style;
      if (args.shading !== undefined) attrs.shading = args.shading;
      if (args.indent_left !== undefined) attrs.ind = { left: args.indent_left };
      if (args.line_spacing !== undefined) {
        attrs.spacing = { line: Math.round(args.line_spacing * 240), lineRule: 'auto' };
      }
      if (args.space_before !== undefined || args.space_after !== undefined) {
        attrs.spacing = Object.assign(attrs.spacing || {}, {
          ...(args.space_before !== undefined ? { before: args.space_before } : {}),
          ...(args.space_after !== undefined ? { after: args.space_after } : {}),
        });
      }
      DK.ops.setParagraphFormat(entry.doc, args.block_id, attrs);
      entry.dirty = true;
      return { block_id: args.block_id, applied: attrs, dirty: true };
    }
    case 'dock_set_list': {
      const entry = requireDoc(args.id);
      const numId = DK.ops.toggleList(entry.doc, args.block_id,
        args.kind === 'none' ? null : args.kind);
      entry.dirty = true;
      return { block_id: args.block_id, num_id: numId, kind: args.kind, dirty: true };
    }
    case 'dock_insert_table': {
      const entry = requireDoc(args.id);
      const table = DK.ops.insertTable(entry.doc, args.after_block_id || null,
        Math.max(1, Math.min(50, args.rows)), Math.max(1, Math.min(20, args.cols)));
      entry.dirty = true;
      return { table_id: table.id, rows: table.rows.length, dirty: true };
    }
    case 'dock_image_insert': {
      const entry = requireDoc(args.id);
      if (typeof args.image_base64 !== 'string' || !args.image_base64) {
        throw new Error('dock_image_insert needs {id, image_base64, name}');
      }
      if (typeof args.name !== 'string' || !args.name) {
        throw new Error('dock_image_insert needs a file name (name), e.g. photo.png');
      }
      const clean = args.image_base64.replace(/\s/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) {
        throw new Error('dock_image_insert: image_base64 is not valid base64');
      }
      const p = DK.ops.insertImage(entry.doc, args.after_block_id || null, {
        bytes: new Uint8Array(Buffer.from(clean, 'base64')),
        name: args.name,
        alt: args.alt || '',
        width: args.width != null ? Number(args.width) : undefined,
        height: args.height != null ? Number(args.height) : undefined,
      });
      entry.dirty = true;
      const img = p.runs[0].image;
      return {
        inserted_block_id: p.id,
        image: {
          rel_id: img.relId, target: img.target, name: img.name, alt: img.alt,
          width: img.width, height: img.height, content_type: img.contentType,
        },
        dirty: true,
      };
    }
    case 'dock_header_set': {
      const entry = requireDoc(args.id);
      if (typeof args.text !== 'string') throw new Error('dock_header_set needs {id, text}');
      const hf = DK.ops.setHeader(entry.doc, args.text, { type: args.type || 'default' });
      entry.dirty = true;
      return {
        part: hf.part, type: hf.type, rel_id: hf.relId,
        text: DK.ops.headerFooterText(entry.doc, 'header', hf.type), dirty: true,
      };
    }
    case 'dock_footer_set': {
      const entry = requireDoc(args.id);
      if (typeof args.text !== 'string') throw new Error('dock_footer_set needs {id, text}');
      const hf = DK.ops.setFooter(entry.doc, args.text, { type: args.type || 'default' });
      if (args.page_number) DK.ops.addPageNumber(entry.doc, 'footer', { type: args.type || 'default' });
      entry.dirty = true;
      return {
        part: hf.part, type: hf.type, rel_id: hf.relId,
        text: DK.ops.headerFooterText(entry.doc, 'footer', hf.type),
        page_number: !!args.page_number, dirty: true,
      };
    }
    case 'dock_footnote_add': {
      const entry = requireDoc(args.id);
      if (typeof args.block_id !== 'string' || typeof args.text !== 'string') {
        throw new Error('dock_footnote_add needs {id, block_id, text}');
      }
      const added = DK.ops.addFootnote(entry.doc, args.block_id, args.text);
      entry.dirty = true;
      return {
        footnote_id: added.id, number: DK.ops.footnoteNumbers(entry.doc)[added.id],
        block_id: args.block_id, text: args.text, dirty: true,
      };
    }
    case 'dock_comment_add': {
      const entry = requireDoc(args.id);
      if (typeof args.block_id !== 'string' || typeof args.text !== 'string') {
        throw new Error('dock_comment_add needs {id, block_id, text}');
      }
      const added = DK.ops.addComment(entry.doc, args.block_id, args.text, args.author || 'DockAnything');
      entry.dirty = true;
      return {
        comment_id: added.id, number: DK.ops.commentNumbers(entry.doc)[added.id],
        block_id: args.block_id, author: added.comment.author, text: args.text, dirty: true,
      };
    }
    case 'dock_toc_update': {
      const entry = requireDoc(args.id);
      const res = DK.ops.updateToc(entry.doc, args.after_block_id || null);
      entry.dirty = true;
      return { updated: res.updated, entries: res.entries, headings: res.headings, dirty: true };
    }
    case 'dock_set_page': {
      const entry = requireDoc(args.id);
      const patch = {};
      if (args.margins) Object.assign(patch, args.margins);
      if (args.orientation) patch.orientation = args.orientation;
      if (args.size === 'letter') { patch.w = 12240; patch.h = 15840; }
      if (args.size === 'a4') { patch.w = 11906; patch.h = 16838; }
      const page = DK.ops.setPage(entry.doc, patch);
      entry.dirty = true;
      return { page: { w: page.w, h: page.h, orient: page.orient, top: page.top, left: page.left }, dirty: true };
    }
    case 'dock_negotiate': {
      if (!args.draft_a || !args.draft_b || !args.bounds) {
        throw new Error('dock_negotiate needs {draft_a, draft_b, bounds} — bounds is required, negotiation never runs unbounded');
      }
      const draftA = workspacePath(args.draft_a);
      const draftB = workspacePath(args.draft_b);
      const out = args.out ? workspacePath(args.out)
        : draftA.replace(/\.docx$/i, '') + '.negotiated.docx';
      const result = await NEGOTIATE.runNegotiation({
        draftA, draftB,
        bounds: args.bounds,
        out,
        maxRounds: args.max_rounds,
      });
      return {
        ...result,
        file: path.relative(WORKSPACE, result.file),
        logFile: path.relative(WORKSPACE, result.logFile),
        tool: 'dock_negotiate',
      };
    }
    case 'dock_board': {
      if (!args.file || typeof args.file !== 'string') {
        throw new Error('dock_board needs {file}');
      }
      const file = workspacePath(args.file);
      const out = args.out ? workspacePath(args.out)
        : file.replace(/\.docx$/i, '') + '.board.docx';
      const result = await BOARD.runBoard({ file, out });
      return {
        ...result,
        file: path.relative(WORKSPACE, result.file),
        out: path.relative(WORKSPACE, result.out),
        reportFile: path.relative(WORKSPACE, result.reportFile),
        tool: 'dock_board',
      };
    }
    case 'dock_chat': {
      if (!args.file || typeof args.message !== 'string' || !args.message.trim()) {
        throw new Error('dock_chat needs {file, message}');
      }
      const abs = workspacePath(args.file); // confinement: escapes throw here
      const result = await CHAT.handleChat({
        file: abs,
        message: args.message,
        history: Array.isArray(args.history) ? args.history : [],
      });
      // The on-disk file changed (or was refused); drop any cached open entry
      // so the next dock_open/dock_read re-reads the current bytes.
      if (result.saved) {
        for (const [key, entry] of [...open.entries()]) {
          if (entry.file === abs) open.delete(key);
        }
      }
      return {
        reply: result.reply,
        actions_applied: result.actions_applied,
        verify: result.verify,
        saved: !!result.saved,
        file: path.relative(WORKSPACE, abs),
        ...(result.ok ? {} : { ok: false, error: result.error }),
      };
    }
    case 'dock_bind': {
      if (!args.id || typeof args.id !== 'string') {
        throw new Error('dock_bind needs {id, target, <one source>} (open the document with dock_open first)');
      }
      if (!args.target || typeof args.target !== 'string') {
        throw new Error('dock_bind needs {id, target, <one source>}');
      }
      const entry = requireDoc(args.id);
      // Same source validation as `dock bind`: exactly one source flag.
      const source = BINDINGS.normalizeSource({
        json: args.json_file, csv: args.csv_file, url: args.url, command: args.command,
        path: args.path, row: args.row, column: args.column,
      });
      // Bind into the open document — its block ids are the ones
      // dock_structure showed (ids are not persisted in the .docx, so a
      // fresh parse would assign different ones). Resolve the source
      // first, so a bad source writes nothing, then save immediately.
      const cwd = path.dirname(entry.file);
      const value = await BINDINGS.resolveSource(source, { cwd });
      const { binding } = BINDINGS.bindTarget(entry.doc, BINDINGS.parseTarget(args.target), source, value);
      const saved = await saveDoc(entry);
      return {
        file: saved.file,
        bytes: saved.bytes,
        binding,
        value,
        tool: 'dock_bind',
      };
    }
    case 'dock_refresh': {
      if (!args.file || typeof args.file !== 'string') {
        throw new Error('dock_refresh needs {file}');
      }
      const abs = workspacePath(args.file); // confinement: escapes throw here
      // Refresh reads the file on disk: refuse while the open document has
      // unsaved changes rather than silently discarding them (a successful
      // refresh drops the cached entry below, a failed one writes nothing).
      const openEntry = entryForFile(abs);
      if (openEntry && openEntry.dirty) {
        throw new Error('dock_refresh: document has unsaved changes — dock_save first, then refresh');
      }
      const result = await BINDINGS.refreshFile({ file: abs });
      // The structured result carries ok:false (like the goal loop's
      // limit stop) instead of throwing, so the report survives.
      if (result.ok && result.bytes) dropOpenForFile(abs);
      return {
        ...result,
        file: path.relative(WORKSPACE, abs),
        tool: 'dock_refresh',
      };
    }
    case 'dock_doc_api': {
      const entry = open.get(args.id);
      if (!entry) throw new Error('unknown document id: ' + args.id);
      if (!args.op || typeof args.op !== 'string') throw new Error('dock_doc_api requires { id, op }');
      if (!entry.apiSession) {
        entry.apiSession = DK.api.wrap(entry.doc, {
          mode: args.mode || 'editing',
          author: args.author || 'DockAnything',
        });
      }
      const s = entry.apiSession;
      if (args.mode && args.op !== 'setMode') s.setMode(args.mode);
      if (args.author) s.setAuthor(args.author);
      const a = args.args || {};
      const op = args.op;
      const beforeRev = s.revision;
      let res;
      if (op === 'stats') res = s.stats();
      else if (op === 'setMode') res = s.setMode(a.mode || args.mode);
      else if (op === 'query.match') res = s.query.match(a);
      else if (op === 'replace') res = s.replace(a);
      else if (op === 'insert') res = s.insert(a);
      else if (op === 'delete') res = s.delete(a);
      else if (op === 'format') res = s.format(a);
      else if (op === 'plan') res = s.plan(a.operations || a.ops || []);
      else if (op === 'applyPlan') res = s.applyPlan(a.operations || a.ops || []);
      else if (op === 'trackChanges.list') res = { changes: s.trackChanges.list() };
      else if (op === 'trackChanges.get') res = s.trackChanges.get(a.changeId || a.id);
      else if (op === 'trackChanges.decide') res = s.trackChanges.decide(a);
      else if (op === 'trackChanges.acceptAll') res = s.trackChanges.acceptAll();
      else if (op === 'trackChanges.rejectAll') res = s.trackChanges.rejectAll();
      else if (op === 'comments.list') res = { comments: s.comments.list(a) };
      else if (op === 'comments.add') res = s.comments.add(a);
      else if (op === 'comments.reply') res = s.comments.reply(a);
      else if (op === 'comments.resolve') res = s.comments.resolve(a);
      else if (op === 'comments.delete') res = s.comments.delete(a);
      else if (op === 'fields.list') res = { fields: s.fields.list() };
      else if (op === 'fields.get') res = s.fields.get(a.tag);
      else if (op === 'fields.set') res = s.fields.set(a.tag, a.value, a);
      else if (op === 'fields.create') res = s.fields.create(a);
      else if (op === 'fields.lock') res = s.fields.lock(a.tag, a.lock);
      else if (op === 'tables.list') res = { tables: s.tables.list() };
      else if (op === 'tables.getCell') res = s.tables.getCell(a);
      else if (op === 'tables.setCell') res = s.tables.setCell(a);
      else if (op === 'tables.addRow') res = s.tables.addRow(a);
      else if (op === 'tables.deleteRow') res = s.tables.deleteRow(a);
      else if (op === 'tables.addColumn') res = s.tables.addColumn(a);
      else if (op === 'tables.deleteColumn') res = s.tables.deleteColumn(a);
      else if (op === 'tables.applyStyle') res = s.tables.applyStyle(a);
      else if (op === 'tables.mergeCells') res = s.tables.mergeCells(a);
      else if (op === 'tables.splitCell') res = s.tables.splitCell(a);
      else if (op === 'tables.setColumnWidths') res = s.tables.setColumnWidths(a);
      else if (op === 'bookmarks.list') res = { bookmarks: s.bookmarks.list() };
      else if (op === 'bookmarks.add') res = s.bookmarks.add(a);
      else if (op === 'bookmarks.remove') res = s.bookmarks.remove(a);
      else if (op === 'watermark.get') res = { watermark: s.watermark.get() };
      else if (op === 'watermark.set') res = s.watermark.set(a);
      else if (op === 'watermark.remove') res = s.watermark.remove();
      else if (op === 'history.undo') res = s.history.undo();
      else if (op === 'history.redo') res = s.history.redo();
      else if (op === 'history.status') res = s.history.status();
      else if (op === 'export.markdown') res = { markdown: s.export.toMarkdown() };
      else if (op === 'export.html') res = { html: s.export.toHtml() };
      else if (op === 'export.text') res = { text: s.export.toText() };
      else if (op === 'export.json') res = s.export.toJson();
      else if (op === 'export.pdf') { const pb = s.export.toPdf(a); res = { format: 'pdf', bytes: pb.length, bytesBase64: Buffer.from(pb).toString('base64') }; }
      else if (op === 'renderTemplate') res = s.renderTemplate(a.data || a, a);
      else if (op === 'seal.sign') res = s.seal.sign(a);
      else if (op === 'seal.verify') res = s.seal.verify();
      else throw new Error('unknown dock_doc_api op: ' + op);
      if (s.revision !== beforeRev) entry.dirty = true;
      return res;
    }
    case 'dock_mail_merge': {
      let entry = null;
      let doc = null;
      if (args.id) {
        entry = requireDoc(args.id);
        doc = entry.doc;
      } else if (args.file) {
        const abs = workspacePath(args.file);
        doc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(abs)));
      } else {
        throw new Error('dock_mail_merge requires either id or file');
      }
      const sess = DK.api.wrap(doc, { author: 'hermes-mcp' });
      const rep = sess.renderTemplate(args.data || {}, { keepUnresolved: Boolean(args.keep_unresolved) });
      if (entry) entry.dirty = true;
      let savedTo = null;
      if (args.out) {
        const outAbs = workspacePath(args.out);
        fs.mkdirSync(path.dirname(outAbs), { recursive: true });
        const bytes = await DK.docx.serializeDocx(doc);
        fs.writeFileSync(outAbs, Buffer.from(bytes));
        dropOpenForFile(outAbs);
        savedTo = path.relative(WORKSPACE, outAbs).replace(/\\/g, '/');
      } else if (!entry && args.file) {
        const abs = workspacePath(args.file);
        const bytes = await DK.docx.serializeDocx(doc);
        fs.writeFileSync(abs, Buffer.from(bytes));
        dropOpenForFile(abs);
        savedTo = path.relative(WORKSPACE, abs).replace(/\\/g, '/');
      }
      return {
        ok: true,
        id: entry ? entry.id : undefined,
        replacements: rep.replacements,
        expanded_loops: rep.expandedLoops,
        unresolved_tags: rep.unresolvedTags || [],
        saved_to: savedTo,
      };
    }
    case 'dock_seal_sign': {
      let entry = null;
      let doc = null;
      if (args.id) {
        entry = requireDoc(args.id);
        doc = entry.doc;
      } else if (args.file) {
        const abs = workspacePath(args.file);
        doc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(abs)));
      } else {
        throw new Error('dock_seal_sign requires either id or file');
      }
      const signer = String(args.signer || 'Hermes Agent').trim();
      const note = String(args.note || 'Sealed via DockAnything MCP').trim();
      const sess = DK.api.wrap(doc, { author: signer });
      const res = sess.seal.sign({ signer, note });
      if (entry) entry.dirty = true;
      let savedTo = null;
      if (args.out) {
        const outAbs = workspacePath(args.out);
        fs.mkdirSync(path.dirname(outAbs), { recursive: true });
        const bytes = await DK.docx.serializeDocx(doc);
        fs.writeFileSync(outAbs, Buffer.from(bytes));
        dropOpenForFile(outAbs);
        savedTo = path.relative(WORKSPACE, outAbs).replace(/\\/g, '/');
      } else if (!entry && args.file) {
        const abs = workspacePath(args.file);
        const bytes = await DK.docx.serializeDocx(doc);
        fs.writeFileSync(abs, Buffer.from(bytes));
        dropOpenForFile(abs);
        savedTo = path.relative(WORKSPACE, abs).replace(/\\/g, '/');
      }
      return {
        ok: true,
        sealed: true,
        id: entry ? entry.id : undefined,
        signer: res.seal.signer,
        algorithm: res.seal.algorithm,
        digest: res.seal.digest,
        signed_at: res.seal.signedAt,
        saved_to: savedTo,
      };
    }
    case 'dock_seal_verify': {
      let doc = null;
      if (args.id) {
        doc = requireDoc(args.id).doc;
      } else if (args.file) {
        const abs = workspacePath(args.file);
        doc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(abs)));
      } else {
        throw new Error('dock_seal_verify requires either id or file');
      }
      const ver = DK.api.wrap(doc).seal.verify();
      return {
        sealed: Boolean(ver.sealed),
        valid: Boolean(ver.valid),
        intact: Boolean(ver.intact),
        signature_valid: ver.signatureValid !== undefined ? Boolean(ver.signatureValid) : null,
        signer: ver.signer || null,
        algorithm: ver.algorithm || null,
        expected_digest: ver.expectedDigest || null,
        actual_digest: ver.actualDigest || null,
        summary: ver.summary || (ver.valid ? 'Seal valid' : (ver.reason || 'Unsealed')),
      };
    }
    case 'dock_export_pdf': {
      let doc = null;
      let defaultOut = 'export.pdf';
      if (args.id) {
        const entry = requireDoc(args.id);
        doc = entry.doc;
        defaultOut = path.relative(WORKSPACE, entry.file).replace(/\.docx$/i, '.pdf');
      } else if (args.file) {
        const abs = workspacePath(args.file);
        doc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(abs)));
        defaultOut = path.relative(WORKSPACE, abs).replace(/\.docx$/i, '.pdf');
      } else {
        throw new Error('dock_export_pdf requires either id or file');
      }
      const outRel = args.out || defaultOut;
      const outAbs = workspacePath(outRel);
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      const pdfBytes = DK.api.wrap(doc).export.toPdf({
        title: args.title || path.basename(outAbs, '.pdf'),
        author: args.author || 'DockAnything',
      });
      fs.writeFileSync(outAbs, Buffer.from(pdfBytes));
      return {
        ok: true,
        file: path.relative(WORKSPACE, outAbs).replace(/\\/g, '/'),
        bytes: pdfBytes.length,
        format: 'pdf-1.4',
        offline: true,
      };
    }
    case 'dock_watermark': {
      const entry = requireDoc(args.id);
      const sess = DK.api.wrap(entry.doc, { author: 'hermes-mcp' });
      if (args.remove) {
        const res = sess.watermark.remove();
        entry.dirty = true;
        return { ok: true, id: entry.id, watermark: null, revision: res.revision };
      }
      if (!args.text || !String(args.text).trim()) {
        throw new Error('dock_watermark needs {text} or {remove: true}');
      }
      const res = sess.watermark.set({
        text: String(args.text).trim(),
        color: args.color || '#94a3b8',
        opacity: typeof args.opacity === 'number' ? args.opacity : 0.22,
        diagonal: args.diagonal !== false,
      });
      entry.dirty = true;
      return { ok: true, id: entry.id, watermark: res.watermark, revision: res.revision };
    }
    case 'dock_field': {
      const entry = requireDoc(args.id);
      const sess = DK.api.wrap(entry.doc, { author: 'hermes-mcp' });
      const action = String(args.action || 'list');
      if (action === 'list') {
        return { id: entry.id, fields: sess.fields.list() };
      }
      if (action === 'create') {
        const paras = DK.ops.allParagraphs(entry.doc);
        const targetId = args.block_id || (paras[paras.length - 1] && paras[paras.length - 1].block.id);
        if (!targetId) throw new Error('dock_field create: document has no paragraphs');
        const tag = String(args.tag || ('fld_' + Date.now().toString(36)));
        const ft = args.field_type || 'text';
        const res = sess.fields.create({
          blockId: targetId,
          tag,
          alias: args.alias || tag,
          fieldType: ft,
          value: args.value,
          checked: args.checked,
          options: args.options,
        });
        if (ft === 'signature' && args.signer) sess.fields.set(tag, { signer: args.signer });
        entry.dirty = true;
        return { ok: true, id: entry.id, tag, field_type: ft, revision: res.revision };
      }
      if (action === 'set') {
        if (!args.tag) throw new Error('dock_field set requires {tag}');
        const val = args.signer ? { signer: args.signer } : (args.checked !== undefined ? Boolean(args.checked) : args.value);
        const res = sess.fields.set(args.tag, val);
        entry.dirty = true;
        return { ok: true, id: entry.id, tag: args.tag, revision: res.revision };
      }
      if (action === 'lock') {
        if (!args.tag) throw new Error('dock_field lock requires {tag}');
        const res = sess.fields.lock(args.tag, args.locked !== false);
        entry.dirty = true;
        return { ok: true, id: entry.id, tag: args.tag, locked: args.locked !== false, revision: res.revision };
      }
      throw new Error('dock_field: unknown action ' + action);
    }
    case 'dock_compare': {
      if (!args.base_file || !args.revised_file || !args.out) {
        throw new Error('dock_compare requires {base_file, revised_file, out}');
      }
      const baseAbs = workspacePath(args.base_file);
      const revAbs = workspacePath(args.revised_file);
      const outAbs = workspacePath(args.out);
      const baseDoc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(baseAbs)));
      const revDoc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(revAbs)));
      const sess = DK.api.wrap(baseDoc, { author: args.author || 'DockAnything Compare' });
      const res = await sess.compareWith(revDoc, { author: args.author || 'DockAnything Compare' });
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      const bytes = await DK.docx.serializeDocx(baseDoc);
      fs.writeFileSync(outAbs, Buffer.from(bytes));
      dropOpenForFile(outAbs);
      return {
        ok: true,
        file: path.relative(WORKSPACE, outAbs).replace(/\\/g, '/'),
        bytes: bytes.length,
        stats: res.stats,
        tracked_changes: res.trackedChanges,
      };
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
      capabilities: { tools: {}, resources: {}, prompts: {} },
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

  if (method === 'resources/list') {
    const items = [];
    try {
      const files = fs.readdirSync(WORKSPACE, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.docx'))
        .map((d) => d.name);
      for (const f of files) {
        items.push({
          uri: 'dock://file/' + encodeURIComponent(f),
          name: f,
          description: 'DOCX document in workspace (' + f + ')',
          mimeType: 'application/json',
        });
      }
    } catch { /* ignore unreadable dir */ }
    items.unshift({
      uri: 'dock://workspace',
      name: 'DockAnything Workspace Index',
      description: 'Overview of workspace DOCX files, open sessions, and server capabilities',
      mimeType: 'application/json',
    });
    reply(id, { resources: items });
    return;
  }

  if (method === 'resources/read') {
    const uri = String((params && params.uri) || '');
    if (uri === 'dock://workspace') {
      const files = fs.readdirSync(WORKSPACE, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.docx'))
        .map((d) => d.name);
      const openDocs = [...new Set(open.values())].map((e) => ({
        id: e.id,
        file: path.relative(WORKSPACE, e.file).replace(/\\/g, '/'),
        dirty: e.dirty,
      }));
      reply(id, {
        contents: [{
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({ server: SERVER_INFO, workspace: WORKSPACE, tools: TOOLS.length, files, open: openDocs }, null, 2),
        }],
      });
      return;
    }
    if (uri.startsWith('dock://file/')) {
      try {
        const rel = decodeURIComponent(uri.slice('dock://file/'.length));
        const abs = workspacePath(rel);
        const doc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(abs)));
        const sess = DK.api.wrap(doc);
        const payload = {
          file: rel,
          stats: sess.stats(),
          seal: sess.seal.verify(),
          watermark: sess.watermark.get(),
          fields: sess.fields.list(),
          text: DK.ops.docText(doc),
        };
        reply(id, {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) }],
        });
      } catch (err) {
        replyError(id, -32602, err.message);
      }
      return;
    }
    replyError(id, -32602, 'unknown resource uri: ' + uri);
    return;
  }

  if (method === 'prompts/list') {
    reply(id, {
      prompts: [
        {
          name: 'contract_review',
          description: 'Audit a DOCX contract for risks, placeholders, and missing clauses, leaving tracked changes and comments.',
          arguments: [{ name: 'file', description: 'Workspace DOCX filename', required: true }],
        },
        {
          name: 'mail_merge_and_seal',
          description: 'Populate template tags via Mail-Merge, apply Ed25519 cryptographic seal, and export Pure-JS offline PDF.',
          arguments: [
            { name: 'file', description: 'Template DOCX filename', required: true },
            { name: 'signer', description: 'Signer identity for cryptographic seal', required: false },
          ],
        },
        {
          name: 'redline_compare',
          description: 'Compare two contract versions into a tracked-changes redline DOCX and summarize material differences.',
          arguments: [
            { name: 'base_file', description: 'Original DOCX filename', required: true },
            { name: 'revised_file', description: 'Revised DOCX filename', required: true },
          ],
        },
      ],
    });
    return;
  }

  if (method === 'prompts/get') {
    const pname = params && params.name;
    const pargs = (params && params.arguments) || {};
    if (pname === 'contract_review') {
      const f = pargs.file || '<file.docx>';
      reply(id, {
        description: 'Contract review workflow using DockAnything MCP',
        messages: [{
          role: 'user',
          content: {
            type: 'text',
            text: `Review the DOCX contract "${f}" in the workspace:
1. Call dock_open on "${f}", then dock_structure and dock_read.
2. Check for unresolved placeholders (___, {{tag}}), ambiguous liability/payment clauses, and seal status via dock_seal_verify.
3. Add targeted review comments with dock_comment_add and propose edits as tracked changes with dock_replace (track=true).
4. Save with dock_save and summarize all findings.`,
          },
        }],
      });
      return;
    }
    if (pname === 'mail_merge_and_seal') {
      const f = pargs.file || '<template.docx>';
      const signer = pargs.signer || 'Authorized Legal Officer';
      reply(id, {
        description: 'Mail-Merge -> Seal -> Offline PDF pipeline',
        messages: [{
          role: 'user',
          content: {
            type: 'text',
            text: `Run the full document issuance pipeline on "${f}":
1. Inspect template placeholders with dock_open + dock_read.
2. Populate values using dock_mail_merge into a new output DOCX.
3. Sign the output DOCX cryptographically with dock_seal_sign (signer: "${signer}") and verify via dock_seal_verify.
4. Export a clean offline PDF via dock_export_pdf.`,
          },
        }],
      });
      return;
    }
    if (pname === 'redline_compare') {
      const a = pargs.base_file || '<base.docx>';
      const b = pargs.revised_file || '<revised.docx>';
      reply(id, {
        description: 'Redline comparison workflow',
        messages: [{
          role: 'user',
          content: {
            type: 'text',
            text: `Compare "${a}" against "${b}":
1. Run dock_compare with base_file="${a}", revised_file="${b}", out="redline-diff.docx".
2. Open "redline-diff.docx" with dock_open and inspect changes.
3. Provide an executive summary of insertions, deletions, and risk impact.`,
          },
        }],
      });
      return;
    }
    replyError(id, -32602, 'unknown prompt: ' + pname);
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
