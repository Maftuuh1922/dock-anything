#!/usr/bin/env node
/*
 * DockAnything AI chat — chat while editing (provider pluggable + local fallback).
 *
 *   handleChat({ spec | file | docx | docx_base64, message, history })
 *     -> { ok, mode, reply, actions_applied, verify, spec, docx_base64,
 *           saved, file, bytes }
 *
 * Modes:
 *   - provider: a chat endpoint. Which provider, base URL, model and key
 *     come from lib/ai-providers.js (presets: openai, hermes, opencode,
 *     custom, claude; resolution env > config file > preset default).
 *     The key is NEVER logged, printed or committed — it only ever
 *     travels in the Authorization (or x-api-key) header of the provider
 *     request itself. Two wire shapes, chosen by the preset's `api`:
 *       - 'openai': OpenAI-compatible chat completions
 *         (POST {baseUrl}/chat/completions). Providers whose jsonMode is
 *         false (Hermes, OpenCode Bridge) get no response_format and a
 *         lenient envelope parse: a JSON object found inside prose is
 *         used, and plain text becomes the reply with no actions.
 *       - 'anthropic': Anthropic's Messages API (POST {baseUrl}/messages,
 *         x-api-key + anthropic-version headers, the system prompt as a
 *         top-level field, content blocks in the reply). Claude has no
 *         response_format, so — like Hermes — the system prompt asks for
 *         JSON and the reply is parsed leniently.
 *   - local: deterministic Indonesian + English intents, no network, no key:
 *     summary, wordcount, structure, find, replace (tracked), insert
 *     paragraph (tracked). Works fully offline.
 *
 * Safety contract (same as `dock verify`):
 *   - Actions are validated against an allowlist BEFORE anything is applied.
 *   - Edits are applied ONLY through engine ops, as tracked changes
 *     (author 'dock-chat').
 *   - verify() runs before any save. On FAIL nothing is written to disk and
 *     no updated spec/docx is returned.
 *
 * Zero runtime dependencies: Node http/fetch + the in-repo OOXML engine.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const BLOCKS = require('./blocks');
const DK = BLOCKS.DK;
function ensureDocApi() {
  if (!DK.api) {
    try { require('../index.js'); } catch (e) { /* ignore */ }
  }
  return DK.api;
}
const VERIFY = require(path.join(__dirname, '..', 'lib', 'verify.js'));
const REPORT = require(path.join(__dirname, '..', 'lib', 'verify-report.js'));
const PROOF = require(path.join(__dirname, '..', 'lib', 'proof.js'));
const AI = require(path.join(__dirname, '..', 'lib', 'ai-providers.js'));

const AUTHOR = 'dock-chat';

const ALLOWED_OPS = [
  'replace',
  'insert_paragraph',
  'format',
  'clear_formatting',
  'set_paragraph',
  'set_list',
  'insert_table',
  'style_table',
  'update_table_cell',
  'add_table_row',
  'delete_table_row',
  'add_table_column',
  'delete_block',
  'insert_page_break',
  'add_comment',
  'reply_comment',
  'resolve_comment',
  'add_footnote',
  'add_bookmark',
  'update_toc',
  'set_page_setup',
  'set_watermark',
  'remove_watermark',
  'create_field',
  'set_field',
  'render_template',
  'seal_document',
  'accept_changes',
  'reject_changes',
  'set_header',
  'set_footer',
];

/* ------------------------------------------------------------------ */
/* provider config — lib/ai-providers.js owns presets, resolution and  */
/* the config file; the key never leaves this module except in the     */
/* Authorization header (via AI.getApiKey, internal only).             */
/* ------------------------------------------------------------------ */

/** Resolve provider settings. The returned object never contains the key. */
function getProviderConfig() {
  return AI.resolveProviderConfig();
}

/** Capability probe — safe to expose: mode + model only, never key detail. */
function getCapabilities() {
  return AI.getCapabilities();
}

/* ------------------------------------------------------------------ */
/* verify — delegates to lib/verify.js, the single source of truth     */
/* ------------------------------------------------------------------ */

// Unification (Fase 2, ticket #5): chat used to run its own copy of the
// checks over the EFFECTIVE text (tracked deletions excluded) while
// `dock verify` ran the same checks over the RAW text — so a tracked
// replace of a `___` passed in chat and failed on the CLI. Both now run
// lib/verify.js, which verifies effective text everywhere and reports
// pending tracked changes as an informational check (never FAIL) instead
// of hiding them.
function verifyDoc(doc) {
  const result = VERIFY.verifyDoc(doc);
  // The in-memory doc is already parsed, so the parse check holds by
  // construction; it is kept first so the report shape matches
  // `dock verify` on disk.
  return {
    ok: result.ok,
    checks: [{ name: 'zip + document.xml parse', ok: true, evidence: { blocks: [], sources: [] } }, ...result.checks],
  };
}

// One-line verify summary: lib/verify-report.js owns the rendering, so
// the chat error string cites the same evidence as `dock verify`.
const verifySummary = REPORT.verifySummary;

/* ------------------------------------------------------------------ */
/* doc <-> spec                                                        */
/* ------------------------------------------------------------------ */

function docToSpec(doc) {
  const blocks = [];
  let pendingList = null;
  const flushList = () => {
    if (pendingList && pendingList.items.length) blocks.push(pendingList);
    pendingList = null;
  };
  // Provenance round-trips with the spec: a block that carries a source in
  // doc.proof gets its `source` back, and a table cell with a source is
  // emitted as { value, source } (see server/blocks.js).
  const withSource = (block, specBlock) => {
    const source = PROOF.blockSource(doc.proof, block.id);
    if (source) specBlock.source = source;
    return specBlock;
  };
  for (const b of doc.blocks) {
    if (b.type === 'table') {
      flushList();
      const rows = (b.rows || []).map((row, ri) => row.map((cell, ci) => {
        const text = (cell.blocks || []).map((pb) => DK.ops.paragraphText(pb)).join(' ').trim();
        const source = PROOF.cellSource(doc.proof, b.id, ri, ci);
        return source ? { value: text, source } : text;
      }));
      const specBlock = { type: 'table', header: rows[0] || [], rows: rows.slice(1) };
      const tableSource = PROOF.blockSource(doc.proof, b.id);
      if (tableSource) specBlock.source = tableSource;
      blocks.push(specBlock);
      continue;
    }
    if (b.type !== 'paragraph') { flushList(); continue; }
    const text = DK.ops.paragraphText(b);
    if (b.numId != null) {
      if (!pendingList) pendingList = { type: 'list', ordered: false, items: [] };
      pendingList.items.push(text);
      continue;
    }
    flushList();
    if (b.style === 'Title') blocks.push(withSource(b, { type: 'title', text }));
    else if (b.style === 'Subtitle') blocks.push(withSource(b, { type: 'subtitle', text }));
    else if (/^Heading([1-3])$/.test(b.style || '')) blocks.push(withSource(b, { type: 'heading', level: Number(b.style.slice(-1)), text }));
    else if (b.pageBreakBefore && !text) blocks.push({ type: 'pagebreak' });
    else blocks.push(withSource(b, { type: 'paragraph', text, ...(b.jc ? { align: b.jc === 'both' ? 'justify' : b.jc } : {}) }));
  }
  flushList();
  return { title: '', blocks };
}

function docSummary(doc) {
  const wc = DK.ops.wordCount(doc);
  const paras = DK.ops.allParagraphs(doc);
  const headings = paras
    .filter((e) => /^Heading[1-3]$/.test(e.block.style || '') || e.block.style === 'Title')
    .map((e) => ({ level: e.block.style === 'Title' ? 0 : Number(e.block.style.slice(-1)), text: DK.ops.paragraphText(e.block) }));
  return { words: wc.words, chars: wc.chars, paragraphs: paras.length, blocks: doc.blocks.length, headings };
}

/* ------------------------------------------------------------------ */
/* actions — validated first, applied only via engine ops              */
/* ------------------------------------------------------------------ */

function validateActions(actions) {
  if (!Array.isArray(actions)) throw new Error('provider envelope: actions must be an array');
  for (const a of actions) {
    if (!a || typeof a !== 'object' || typeof a.op !== 'string') {
      throw new Error('provider envelope: each action needs {op, args}');
    }
    if (!ALLOWED_OPS.includes(a.op)) throw new Error(`unknown action op: ${a.op}`);
    if (a.args != null && typeof a.args !== 'object') throw new Error(`action ${a.op}: args must be an object`);
  }
  return actions;
}

function applyActions(doc, actions) {
  const applied = [];
  for (const a of validateActions(actions)) {
    const args = Object.assign({}, a, (a.args && typeof a.args === "object") ? a.args : {});
    switch (a.op) {
      case 'replace': {
        if (typeof args.find !== 'string' || typeof args.replace !== 'string') {
          throw new Error('replace needs {find, replace} strings');
        }
        const n = DK.ops.replaceInDoc(doc, args.find, args.replace, {
          all: !!args.all,
          trackInsert: true,
          trackDelete: true,
          author: AUTHOR,
        });
        applied.push({ op: 'replace', find: args.find, replace: args.replace, replacements: n });
        break;
      }
      case 'insert_paragraph': {
        if (typeof args.text !== 'string') throw new Error('insert_paragraph needs {text}');
        const p = DK.ops.insertParagraph(doc, args.after_block_id || null, args.text, args.style || null);
        // Tracked insert: mark the new runs as inserted by dock-chat.
        (p.runs || []).forEach((r) => {
          r.insAuthor = AUTHOR;
          r.insDate = new Date().toISOString();
        });
        applied.push({ op: 'insert_paragraph', inserted_block_id: p.id, text: args.text });
        break;
      }
      case 'format': {
        const hit = DK.ops.allParagraphs(doc).find((e) => e.block.id === args.paragraph_id);
        if (!hit) throw new Error(`format: paragraph not found: ${args.paragraph_id}`);
        const attrs = {};
        for (const k of ['bold', 'italic', 'underline', 'strike', 'color', 'size']) {
          if (args[k] !== undefined) attrs[k] = args[k];
        }
        DK.ops.formatRange(hit.block, Number(args.start), Number(args.end), attrs);
        applied.push({ op: 'format', paragraph_id: args.paragraph_id, range: [args.start, args.end] });
        break;
      }
      case 'set_paragraph': {
        const attrs = {};
        if (args.align) attrs.jc = args.align;
        if (args.style !== undefined) attrs.style = args.style === 'Normal' ? null : args.style;
        if (args.shading !== undefined) attrs.shading = args.shading;
        if (args.indent_left !== undefined) attrs.ind = { left: args.indent_left };
        if (args.line_spacing !== undefined) attrs.spacing = { line: Math.round(args.line_spacing * 240), lineRule: 'auto' };
        if (args.space_before !== undefined || args.space_after !== undefined) {
          attrs.spacing = Object.assign(attrs.spacing || {}, {
            ...(args.space_before !== undefined ? { before: args.space_before } : {}),
            ...(args.space_after !== undefined ? { after: args.space_after } : {}),
          });
        }
        DK.ops.setParagraphFormat(doc, args.block_id, attrs);
        applied.push({ op: 'set_paragraph', block_id: args.block_id });
        break;
      }
      case 'set_list': {
        if (!['bullet', 'number', 'none'].includes(args.kind)) throw new Error('set_list needs kind bullet|number|none');
        const numId = DK.ops.toggleList(doc, args.block_id, args.kind === 'none' ? null : args.kind);
        applied.push({ op: 'set_list', block_id: args.block_id, kind: args.kind, num_id: numId });
        break;
      }
      case 'insert_table': {
        // Decision (Fase 2, ticket #5): a chat-inserted table used to be
        // born with empty cells, so verify ("no empty table cells") failed
        // and chat refused to save — the action could never succeed. Fix,
        // not a documented limitation: when the caller supplies no cell
        // content, every cell is filled with the visible "[isi sel]"
        // placeholder for the user to replace. Trade-off, stated plainly:
        // "[isi sel]" is content, not the canonical "___" placeholder, so
        // it passes verify — but lib/verify.js reports it in the
        // informational "table placeholders pending" check, so unfinished
        // cells are visible in every verify report instead of hidden.
        // Callers that know the content pass cells (rows×cols of strings)
        // and get a finished table with no placeholders at all.
        const cells = Array.isArray(args.cells) && args.cells.length ? args.cells : null;
        const rows = cells ? cells.length : Math.max(1, Math.min(50, Number(args.rows) || 1));
        const cols = cells
          ? Math.max(1, Math.min(20, Math.max(...cells.map((r) => (Array.isArray(r) ? r.length : 0)))))
          : Math.max(1, Math.min(20, Number(args.cols) || 1));
        const table = DK.ops.insertTable(doc, args.after_block_id || null, rows, cols,
          cells || VERIFY.TABLE_PLACEHOLDER);
        applied.push({ op: 'insert_table', table_id: table.id, rows: table.rows.length });
        break;
      }
      case 'delete_block': {
        DK.ops.deleteBlock(doc, args.block_id);
        applied.push({ op: 'delete_block', block_id: args.block_id });
        break;
      }
      case 'add_comment': {
        const paras = DK.ops.allParagraphs(doc);
        const targetId = args.block_id || (paras[0] && paras[0].block.id);
        if (!targetId) throw new Error('add_comment: document has no paragraphs');
        if (typeof args.text !== 'string' || !args.text.trim()) throw new Error('add_comment needs {text}');
        const api = ensureDocApi();
        if (api) {
          const sess = api.wrap(doc, { author: args.author || AUTHOR });
          const res = sess.comments.add({ blockId: targetId, text: args.text.trim(), author: args.author || AUTHOR });
          applied.push({ op: 'add_comment', comment_id: res.commentId, block_id: targetId });
        } else {
          const res = DK.ops.addComment(doc, targetId, args.text.trim(), args.author || AUTHOR);
          applied.push({ op: 'add_comment', comment_id: res.id, block_id: targetId });
        }
        break;
      }
      case 'set_watermark': {
        const api = ensureDocApi();
        const wmText = String(args.text || '').trim();
        if (!wmText) throw new Error('set_watermark needs {text}');
        if (api) {
          api.wrap(doc, { author: AUTHOR }).watermark.set({
            text: wmText,
            color: args.color || '#94a3b8',
            opacity: typeof args.opacity === 'number' ? args.opacity : 0.22,
            diagonal: args.diagonal !== false,
          });
        } else {
          doc.watermark = { text: wmText, color: args.color || '#94a3b8', opacity: 0.22, diagonal: true };
        }
        applied.push({ op: 'set_watermark', text: wmText });
        break;
      }
      case 'remove_watermark': {
        const api = ensureDocApi();
        if (api) api.wrap(doc, { author: AUTHOR }).watermark.remove();
        else delete doc.watermark;
        applied.push({ op: 'remove_watermark' });
        break;
      }
      case 'create_field': {
        const api = ensureDocApi();
        if (!api) throw new Error('create_field requires doc-api');
        const sess = api.wrap(doc, { author: AUTHOR });
        const paras = DK.ops.allParagraphs(doc);
        const targetId = args.block_id || (paras[paras.length - 1] && paras[paras.length - 1].block.id);
        const fieldType = args.field_type || args.fieldType || 'text';
        const tag = String(args.tag || ('field_' + Math.random().toString(36).slice(2, 7)));
        const res = sess.fields.create({
          blockId: targetId,
          tag,
          alias: args.alias || tag,
          fieldType,
          value: args.value,
          checked: args.checked,
          options: args.options,
        });
        if (fieldType === 'signature' && args.signer) {
          sess.fields.set(tag, { signer: args.signer });
        }
        applied.push({ op: 'create_field', tag, field_type: fieldType, revision: res.revision });
        break;
      }
      case 'set_field': {
        const api = ensureDocApi();
        if (!api) throw new Error('set_field requires doc-api');
        if (!args.tag) throw new Error('set_field needs {tag}');
        const sess = api.wrap(doc, { author: AUTHOR });
        const val = args.signer ? { signer: args.signer } : (args.checked !== undefined ? Boolean(args.checked) : args.value);
        sess.fields.set(args.tag, val);
        applied.push({ op: 'set_field', tag: args.tag });
        break;
      }
      case 'render_template': {
        const api = ensureDocApi();
        if (!api) throw new Error('render_template requires doc-api');
        const res = api.wrap(doc, { author: AUTHOR }).renderTemplate(args.data || {});
        applied.push({ op: 'render_template', replacements: res.replacements, expanded_loops: res.expandedLoops });
        break;
      }
      case 'seal_document': {
        const api = ensureDocApi();
        if (!api) throw new Error('seal_document requires doc-api');
        const res = api.wrap(doc, { author: args.signer || AUTHOR }).seal.sign({
          signer: args.signer || AUTHOR,
          note: args.note || 'Sealed via DockAnything AI Chat',
        });
        applied.push({ op: 'seal_document', algorithm: res.seal.algorithm, digest: res.seal.digest.slice(0, 16) });
        break;
      }
      case 'accept_changes': {
        DK.ops.acceptChanges(doc);
        applied.push({ op: 'accept_changes' });
        break;
      }
      case 'reject_changes': {
        DK.ops.rejectChanges(doc);
        applied.push({ op: 'reject_changes' });
        break;
      }
      case 'set_header': {
        if (typeof args.text !== 'string') throw new Error('set_header needs {text}');
        DK.docx.setHeaderFooter(doc, 'header', 'default', args.text);
        applied.push({ op: 'set_header', text: args.text });
        break;
      }
      case 'set_footer': {
        if (typeof args.text !== 'string') throw new Error('set_footer needs {text}');
        DK.docx.setHeaderFooter(doc, 'footer', 'default', args.text, { pageNumber: Boolean(args.page_number) });
        applied.push({ op: 'set_footer', text: args.text });
        break;
      }
      case 'style_table': {
        const api = ensureDocApi();
        if (!api) throw new Error('style_table requires doc-api');
        const sess = api.wrap(doc, { author: AUTHOR });
        const list = sess.tables.list();
        const tid = args.table_id || (list[0] && list[0].id);
        if (!tid) throw new Error('style_table: no table found');
        sess.tables.applyStyle({ tableId: tid, style: args.style || 'executive' });
        applied.push({ op: 'style_table', table_id: tid, style: args.style || 'executive' });
        break;
      }
      case 'clear_formatting': {
        const hit = DK.ops.allParagraphs(doc).find((e) => e.block.id === args.block_id);
        if (!hit) throw new Error(`clear_formatting: block not found: ${args.block_id}`);
        DK.ops.clearFormatting(hit.block);
        applied.push({ op: 'clear_formatting', block_id: args.block_id });
        break;
      }
      case 'update_table_cell': {
        const api = ensureDocApi();
        if (!api) throw new Error('update_table_cell requires doc-api');
        const sess = api.wrap(doc, { author: AUTHOR });
        const list = sess.tables.list();
        const tid = args.table_id || (list[0] && list[0].id);
        if (!tid) throw new Error('update_table_cell: no table found');
        sess.tables.setCell({ tableId: tid, row: Number(args.row) || 0, col: Number(args.col) || 0, text: String(args.text ?? ''), changeMode: 'tracked' });
        applied.push({ op: 'update_table_cell', table_id: tid, row: Number(args.row) || 0, col: Number(args.col) || 0 });
        break;
      }
      case 'add_table_row': {
        const api = ensureDocApi();
        if (!api) throw new Error('add_table_row requires doc-api');
        const sess = api.wrap(doc, { author: AUTHOR });
        const list = sess.tables.list();
        const tid = args.table_id || (list[0] && list[0].id);
        if (!tid) throw new Error('add_table_row: no table found');
        const res = sess.tables.addRow({ tableId: tid, cells: Array.isArray(args.cells) ? args.cells : undefined, afterRow: args.after_row });
        applied.push({ op: 'add_table_row', table_id: tid, row_index: res.rowIndex, rows: res.rows });
        break;
      }
      case 'delete_table_row': {
        const api = ensureDocApi();
        if (!api) throw new Error('delete_table_row requires doc-api');
        const sess = api.wrap(doc, { author: AUTHOR });
        const list = sess.tables.list();
        const tid = args.table_id || (list[0] && list[0].id);
        if (!tid) throw new Error('delete_table_row: no table found');
        const res = sess.tables.deleteRow({ tableId: tid, row: Number(args.row) || 0 });
        applied.push({ op: 'delete_table_row', table_id: tid, rows: res.rows });
        break;
      }
      case 'add_table_column': {
        const api = ensureDocApi();
        if (!api) throw new Error('add_table_column requires doc-api');
        const sess = api.wrap(doc, { author: AUTHOR });
        const list = sess.tables.list();
        const tid = args.table_id || (list[0] && list[0].id);
        if (!tid) throw new Error('add_table_column: no table found');
        const res = sess.tables.addColumn({ tableId: tid, cells: Array.isArray(args.cells) ? args.cells : undefined, afterCol: args.after_col });
        applied.push({ op: 'add_table_column', table_id: tid, cols: res.cols });
        break;
      }
      case 'insert_page_break': {
        DK.ops.insertPageBreak(doc, args.after_block_id || null);
        applied.push({ op: 'insert_page_break', after_block_id: args.after_block_id || null });
        break;
      }
      case 'reply_comment': {
        const api = ensureDocApi();
        if (!api) throw new Error('reply_comment requires doc-api');
        const sess = api.wrap(doc, { author: args.author || AUTHOR });
        const cid = args.comment_id !== undefined ? Number(args.comment_id) : ((doc.comments && doc.comments[0]) ? doc.comments[0].id : 0);
        const res = sess.comments.reply({ commentId: cid, text: String(args.text || '').trim(), author: args.author || AUTHOR });
        applied.push({ op: 'reply_comment', comment_id: res.commentId, parent_id: cid });
        break;
      }
      case 'resolve_comment': {
        const api = ensureDocApi();
        if (!api) throw new Error('resolve_comment requires doc-api');
        const sess = api.wrap(doc, { author: AUTHOR });
        const cid = args.comment_id !== undefined ? Number(args.comment_id) : ((doc.comments && doc.comments[0]) ? doc.comments[0].id : 0);
        sess.comments.resolve({ commentId: cid, resolved: args.resolved !== false });
        applied.push({ op: 'resolve_comment', comment_id: cid, resolved: args.resolved !== false });
        break;
      }
      case 'add_footnote': {
        const paras = DK.ops.allParagraphs(doc);
        const targetId = args.block_id || (paras[0] && paras[0].block.id);
        if (!targetId) throw new Error('add_footnote: no paragraph available');
        if (!args.text || !String(args.text).trim()) throw new Error('add_footnote needs {text}');
        const fn = DK.ops.addFootnote(doc, targetId, String(args.text).trim());
        applied.push({ op: 'add_footnote', footnote_id: fn.id, block_id: targetId });
        break;
      }
      case 'add_bookmark': {
        const api = ensureDocApi();
        if (!api) throw new Error('add_bookmark requires doc-api');
        const paras = DK.ops.allParagraphs(doc);
        const targetId = args.block_id || (paras[0] && paras[0].block.id);
        if (!targetId) throw new Error('add_bookmark: no paragraph available');
        const name = String(args.name || ('bm_' + Date.now().toString(36))).replace(/[^A-Za-z0-9_]/g, '_');
        api.wrap(doc, { author: AUTHOR }).bookmarks.add({ blockId: targetId, name });
        applied.push({ op: 'add_bookmark', name, block_id: targetId });
        break;
      }
      case 'update_toc': {
        const res = doc.toc ? DK.ops.updateToc(doc) : DK.ops.insertToc(doc, args.after_block_id || null);
        applied.push({ op: 'update_toc', entries: res && res.entries !== undefined ? res.entries : 0 });
        break;
      }
      case 'set_page_setup': {
        const opts = {};
        if (args.orientation) opts.orientation = args.orientation;
        if (args.size) opts.size = args.size;
        if (args.margin_top !== undefined) opts.marginTop = Number(args.margin_top);
        if (args.margin_bottom !== undefined) opts.marginBottom = Number(args.margin_bottom);
        if (args.margin_left !== undefined) opts.marginLeft = Number(args.margin_left);
        if (args.margin_right !== undefined) opts.marginRight = Number(args.margin_right);
        DK.ops.setPage(doc, opts);
        applied.push({ op: 'set_page_setup', orientation: opts.orientation || 'unchanged', size: opts.size || 'unchanged' });
        break;
      }
      default:
        throw new Error(`unknown action op: ${a.op}`);
    }
  }
  return applied;
}

/* ------------------------------------------------------------------ */
/* provider mode — OpenAI-compatible chat completions                  */
/* ------------------------------------------------------------------ */

const CHAT_SYSTEM_PROMPT = [
  'You are DockAnything AI, an autonomous document-editing agent (Hermes-class) inside a DOCX editor.',
  'Answer in the language the user writes in (Indonesian or English).',
  'When native tools are available, call them directly to inspect, edit, verify, and seal the document across as many steps as needed before giving a concise final summary.',
  'When tools are NOT called, reply with STRICT JSON only, no markdown fences, no extra text:',
  '{"reply": "<short human-readable reply>", "actions": [{"op": "<op>", "args": {...}}]}',
  'Allowed ops (args in braces):',
  '  replace {find, replace, all?} — tracked find/replace',
  '  insert_paragraph {text, after_block_id?, style?}',
  '  format {paragraph_id, start, end, bold?, italic?, underline?, strike?, color?, size?}',
  '  set_paragraph {block_id, align?, style?, indent_left?, line_spacing?, space_before?, space_after?, shading?}',
  '  set_list {block_id, kind: bullet|number|none}',
  '  insert_table {after_block_id?, rows, cols, cells?} — cells is an optional rows×cols array of cell text; without it every new cell is filled with the "[isi sel]" placeholder for the user to replace',
  '  delete_block {block_id}',
  '  add_comment {block_id?, text, author?} — attach a review comment',
  '  set_watermark {text, color?, opacity?, diagonal?} — add/update page watermark',
  '  remove_watermark {} — remove page watermark',
  '  create_field {block_id?, tag, alias?, field_type: text|checkbox|dropdown|date|signature, value?, options?, signer?}',
  '  set_field {tag, value?, checked?, signer?} — fill or sign an existing content control field',
  '  render_template {data} — run Mail-Merge ({{var}}, {{#each}}, {{#if}})',
  '  seal_document {signer?, note?} — apply tamper-evident cryptographic audit seal',
  '  accept_changes {} / reject_changes {} — accept or reject all tracked changes',
  '  set_header {text} / set_footer {text, page_number?}',
  '  style_table {table_id?, style: executive|minimal|striped|accent}',
  'Use the document structure given in the user message (block ids, styles, text).',
  'Never invent block ids. For read-only questions return actions: [] or answer after inspecting.',
  'Keep final replies crisp and factual.',
].join('\n');

const MAX_AGENT_TURNS = 8;

const BUILTIN_SKILLS = {
  'contract-review': {
    name: 'contract-review',
    title: 'Contract Risk & Clause Audit',
    description: 'Audit legal contracts for missing standard clauses (governing law, liability, termination, confidentiality, payment), unresolved placeholders, and tracked revisions.',
    steps: ['inspect_document', 'editorial_review', 'verify_document'],
  },
  'mail-merge-seal': {
    name: 'mail-merge-seal',
    title: 'Mail-Merge, Seal & PDF Pipeline',
    description: 'Inspect template tags, accept tracked revisions, apply Ed25519+SHA-256 cryptographic seal, and verify integrity.',
    steps: ['inspect_document', 'accept_changes', 'seal_document', 'verify_seal'],
  },
  'executive-polish': {
    name: 'executive-polish',
    title: 'Executive Formatting & TOC',
    description: 'Apply executive table styling, rebuild Table of Contents from headings, set clean header/footer with page numbers, and verify document structure.',
    steps: ['inspect_document', 'style_table', 'update_toc', 'verify_document'],
  },
  'compliance-audit': {
    name: 'compliance-audit',
    title: 'Compliance & Cryptographic Verification',
    description: 'Verify document integrity, Ed25519 cryptographic audit seal, interactive SDT fields, comments, and watermark status.',
    steps: ['inspect_document', 'verify_document', 'verify_seal', 'list_fields', 'list_comments'],
  },
  'table-analytics': {
    name: 'table-analytics',
    title: 'Table Inspection & Verification',
    description: 'Enumerate all tables, check empty cells or numeric inconsistencies, and report clean tabular summaries.',
    steps: ['list_tables', 'verify_document'],
  },
};

const AGENT_TOOLS = [
  // Inspect & Search (9)
  {
    name: 'inspect_document',
    category: 'inspect',
    description: 'Inspect full document metadata: words, paragraphs, headings, tables, fields, comments, footnotes, bookmarks, tracked changes, watermark, seal status, template tags, and verify checks.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'read_document',
    category: 'inspect',
    description: 'Read full text of a specific block by block_id, or a paginated slice of paragraphs (offset/limit).',
    parameters: {
      type: 'object',
      properties: {
        block_id: { type: 'string', description: 'Optional specific paragraph block id' },
        offset: { type: 'number', description: '0-based paragraph offset (default 0)' },
        limit: { type: 'number', description: 'Max paragraphs to return (default 25)' },
      },
    },
  },
  {
    name: 'search_document',
    category: 'inspect',
    description: 'Search text or regex across all paragraphs and tables, returning matching block IDs and snippets.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substring or regex pattern' },
        regex: { type: 'boolean', description: 'Treat query as regular expression' },
      },
      required: ['query'],
    },
  },
  {
    name: 'verify_document',
    category: 'inspect',
    description: 'Run DockAnything verification checks (unresolved ___ placeholders, empty table cells, table math, pending tracked changes).',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'verify_seal',
    category: 'inspect',
    description: 'Verify the Ed25519 + SHA-256 cryptographic audit seal to detect tampering.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'list_fields',
    category: 'inspect',
    description: 'List all interactive OOXML Content Control (SDT) fields with tags, types, values, and lock state.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'list_comments',
    category: 'inspect',
    description: 'List all document review comments with authors, replies, and resolved status.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'list_tracked_changes',
    category: 'inspect',
    description: 'List all pending tracked insertions and deletions with authors and block IDs.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'list_tables',
    category: 'inspect',
    description: 'List all tables with dimensions, headers, and cell previews.',
    parameters: { type: 'object', properties: {} },
  },
  // Write & Format (11)
  {
    name: 'replace',
    category: 'write',
    description: 'Tracked find-and-replace in the document.',
    parameters: {
      type: 'object',
      properties: { find: { type: 'string' }, replace: { type: 'string' }, all: { type: 'boolean' } },
      required: ['find', 'replace'],
    },
  },
  {
    name: 'insert_paragraph',
    category: 'write',
    description: 'Insert a tracked paragraph or heading after a block id (or at the end).',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' }, after_block_id: { type: 'string' }, style: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'delete_block',
    category: 'write',
    description: 'Delete a paragraph or table block by block_id.',
    parameters: { type: 'object', properties: { block_id: { type: 'string' } }, required: ['block_id'] },
  },
  {
    name: 'format',
    category: 'write',
    description: 'Format a character range inside a paragraph (bold, italic, underline, strike, color, size).',
    parameters: {
      type: 'object',
      properties: {
        paragraph_id: { type: 'string' }, start: { type: 'number' }, end: { type: 'number' },
        bold: { type: 'boolean' }, italic: { type: 'boolean' }, underline: { type: 'boolean' },
        strike: { type: 'boolean' }, color: { type: 'string' }, size: { type: 'number' },
      },
      required: ['paragraph_id', 'start', 'end'],
    },
  },
  {
    name: 'clear_formatting',
    category: 'write',
    description: 'Strip direct inline formatting from a paragraph block.',
    parameters: { type: 'object', properties: { block_id: { type: 'string' } }, required: ['block_id'] },
  },
  {
    name: 'set_paragraph',
    category: 'write',
    description: 'Set paragraph alignment, style (Title, Heading1..3, Normal), shading, indent, or spacing.',
    parameters: {
      type: 'object',
      properties: {
        block_id: { type: 'string' }, align: { type: 'string' }, style: { type: 'string' },
        shading: { type: 'string' }, indent_left: { type: 'number' }, line_spacing: { type: 'number' },
      },
      required: ['block_id'],
    },
  },
  {
    name: 'set_list',
    category: 'write',
    description: 'Toggle bullet, numbered, or plain list style on a paragraph.',
    parameters: {
      type: 'object',
      properties: { block_id: { type: 'string' }, kind: { type: 'string', enum: ['bullet', 'number', 'none'] } },
      required: ['block_id', 'kind'],
    },
  },
  {
    name: 'insert_table',
    category: 'write',
    description: 'Insert a table with rows, cols, and optional 2D cells array.',
    parameters: {
      type: 'object',
      properties: {
        rows: { type: 'number' }, cols: { type: 'number' }, after_block_id: { type: 'string' },
        cells: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
      },
      required: ['rows', 'cols'],
    },
  },
  {
    name: 'style_table',
    category: 'write',
    description: 'Apply a visual preset style to a table (executive, minimal, striped, accent).',
    parameters: {
      type: 'object',
      properties: { table_id: { type: 'string' }, style: { type: 'string', enum: ['executive', 'minimal', 'striped', 'accent'] } },
    },
  },
  {
    name: 'update_table_cell',
    category: 'write',
    description: 'Update a specific cell in a table by table_id, 0-based row, and 0-based col.',
    parameters: {
      type: 'object',
      properties: { table_id: { type: 'string' }, row: { type: 'number' }, col: { type: 'number' }, text: { type: 'string' } },
      required: ['row', 'col', 'text'],
    },
  },
  {
    name: 'add_table_row',
    category: 'write',
    description: 'Append or insert a new row of cells into an existing table.',
    parameters: {
      type: 'object',
      properties: { table_id: { type: 'string' }, cells: { type: 'array', items: { type: 'string' } }, after_row: { type: 'number' } },
    },
  },
  {
    name: 'delete_table_row',
    category: 'write',
    description: 'Delete a row from a table by 0-based row index.',
    parameters: { type: 'object', properties: { table_id: { type: 'string' }, row: { type: 'number' } }, required: ['row'] },
  },
  {
    name: 'add_table_column',
    category: 'write',
    description: 'Insert a new column into an existing table.',
    parameters: {
      type: 'object',
      properties: { table_id: { type: 'string' }, cells: { type: 'array', items: { type: 'string' } }, after_col: { type: 'number' } },
    },
  },
  // Parts & Layout (7)
  {
    name: 'set_header',
    category: 'layout',
    description: 'Set the document header text.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
  {
    name: 'set_footer',
    category: 'layout',
    description: 'Set the document footer text (optionally with page numbers).',
    parameters: { type: 'object', properties: { text: { type: 'string' }, page_number: { type: 'boolean' } }, required: ['text'] },
  },
  {
    name: 'add_footnote',
    category: 'layout',
    description: 'Attach a real OOXML footnote to a paragraph.',
    parameters: { type: 'object', properties: { block_id: { type: 'string' }, text: { type: 'string' } }, required: ['text'] },
  },
  {
    name: 'add_bookmark',
    category: 'layout',
    description: 'Add a named bookmark anchored to a paragraph.',
    parameters: { type: 'object', properties: { block_id: { type: 'string' }, name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'update_toc',
    category: 'layout',
    description: 'Insert or rebuild the Table of Contents from document headings.',
    parameters: { type: 'object', properties: { after_block_id: { type: 'string' } } },
  },
  {
    name: 'set_page_setup',
    category: 'layout',
    description: 'Update page orientation (portrait/landscape), paper size (A4/Letter/Legal), or margins (twips).',
    parameters: {
      type: 'object',
      properties: {
        orientation: { type: 'string', enum: ['portrait', 'landscape'] },
        size: { type: 'string', enum: ['A4', 'Letter', 'Legal'] },
        margin_top: { type: 'number' }, margin_bottom: { type: 'number' },
        margin_left: { type: 'number' }, margin_right: { type: 'number' },
      },
    },
  },
  {
    name: 'insert_page_break',
    category: 'layout',
    description: 'Insert an explicit OOXML page break after a block.',
    parameters: { type: 'object', properties: { after_block_id: { type: 'string' } } },
  },
  // Review & Governance (6)
  {
    name: 'add_comment',
    category: 'review',
    description: 'Attach a review comment to a paragraph block.',
    parameters: { type: 'object', properties: { text: { type: 'string' }, block_id: { type: 'string' }, author: { type: 'string' } }, required: ['text'] },
  },
  {
    name: 'reply_comment',
    category: 'review',
    description: 'Reply to an existing comment thread by comment_id.',
    parameters: { type: 'object', properties: { comment_id: { type: 'number' }, text: { type: 'string' }, author: { type: 'string' } }, required: ['text'] },
  },
  {
    name: 'resolve_comment',
    category: 'review',
    description: 'Mark a comment thread as resolved or reopened.',
    parameters: { type: 'object', properties: { comment_id: { type: 'number' }, resolved: { type: 'boolean' } } },
  },
  {
    name: 'accept_changes',
    category: 'review',
    description: 'Accept all tracked changes in the document.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'reject_changes',
    category: 'review',
    description: 'Reject all tracked changes in the document.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'editorial_review',
    category: 'review',
    description: 'Run a 4-role Editorial Board review (Legal, Fact, Style, Drafter) flagging missing clauses, risks, placeholders, and formatting issues.',
    parameters: { type: 'object', properties: {} },
  },
  // Enterprise, Templates & Security (6)
  {
    name: 'set_watermark',
    category: 'enterprise',
    description: 'Set a Word-compatible OOXML page watermark (e.g. CONFIDENTIAL, DRAFT).',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' }, color: { type: 'string' }, opacity: { type: 'number' }, diagonal: { type: 'boolean' } },
      required: ['text'],
    },
  },
  {
    name: 'remove_watermark',
    category: 'enterprise',
    description: 'Remove the page watermark from the document.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'create_field',
    category: 'enterprise',
    description: 'Create an interactive OOXML Content Control field (text, checkbox, dropdown, date, signature).',
    parameters: {
      type: 'object',
      properties: {
        tag: { type: 'string' }, alias: { type: 'string' },
        field_type: { type: 'string', enum: ['text', 'checkbox', 'dropdown', 'date', 'signature'] },
        block_id: { type: 'string' }, value: { type: 'string' }, checked: { type: 'boolean' },
        options: { type: 'array', items: { type: 'string' } }, signer: { type: 'string' },
      },
      required: ['tag', 'field_type'],
    },
  },
  {
    name: 'set_field',
    category: 'enterprise',
    description: 'Update or sign an existing Content Control field by tag.',
    parameters: {
      type: 'object',
      properties: { tag: { type: 'string' }, value: { type: 'string' }, checked: { type: 'boolean' }, signer: { type: 'string' } },
      required: ['tag'],
    },
  },
  {
    name: 'render_template',
    category: 'enterprise',
    description: 'Run Mail-Merge template rendering ({{var}}, {{#each}}, {{#if}}) with a JSON data object.',
    parameters: { type: 'object', properties: { data: { type: 'object' } }, required: ['data'] },
  },
  {
    name: 'seal_document',
    category: 'enterprise',
    description: 'Apply a tamper-evident Ed25519 + SHA-256 cryptographic audit seal.',
    parameters: { type: 'object', properties: { signer: { type: 'string' }, note: { type: 'string' } } },
  },
  // Hermes Agentic Meta-Tools (3)
  {
    name: 'load_skill',
    category: 'agent',
    description: 'Load a built-in document playbook skill (contract-review, mail-merge-seal, executive-polish, compliance-audit, table-analytics).',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'todo_plan',
    category: 'agent',
    description: 'Record a structured multi-step execution plan for complex document workflows.',
    parameters: { type: 'object', properties: { steps: { type: 'array', items: { type: 'string' } } }, required: ['steps'] },
  },
  {
    name: 'list_tools',
    category: 'agent',
    description: 'List all available agent tools grouped by category.',
    parameters: { type: 'object', properties: {} },
  },
];

function openAiToolsSpec() {
  return AGENT_TOOLS.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

function anthropicToolsSpec() {
  return AGENT_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}

function runEditorialReview(doc) {
  const ctx = buildRichDocContext(doc);
  const fullText = DK.ops.docText(doc);
  const lower = fullText.toLowerCase();
  const findings = [];
  const blanks = (fullText.match(/_{3,}/g) || []).length;
  if (blanks > 0) findings.push({ role: 'fact', severity: 'high', issue: `${blanks} unresolved blank placeholder(s) (___) must be completed before signing` });
  if (ctx.template_tags.length > 0) findings.push({ role: 'drafter', severity: 'medium', issue: `${ctx.template_tags.length} unrendered Mail-Merge tag(s): ${ctx.template_tags.slice(0, 6).join(', ')}` });
  if (ctx.tracked_changes > 0) findings.push({ role: 'style', severity: 'medium', issue: `${ctx.tracked_changes} pending tracked revision(s) require accept/reject before final release` });
  if (!ctx.seal.sealed) findings.push({ role: 'legal', severity: 'low', issue: 'Document has no cryptographic audit seal yet — run seal_document before distribution' });
  const isContract = /(agreement|contract|perjanjian|kontrak|pasal|clause|services|nda|msa)/i.test(lower);
  if (isContract) {
    const clauses = [
      ['Confidentiality / NDA', /(confidential|kerahasiaan|rahasia)/i],
      ['Payment / Fee terms', /(payment|invoice|fee|pembayaran|harga|biaya|nets*d+)/i],
      ['Termination clause', /(terminat|pengakhiran|pemutusan)/i],
      ['Governing law / Jurisdiction', /(governing law|jurisdiction|hukum|indonesia|arbitra)/i],
      ['Limitation of Liability', /(liability|indemnif|tanggung jawab|ganti rugi)/i],
    ];
    for (const [label, rx] of clauses) {
      if (!rx.test(fullText)) findings.push({ role: 'legal', severity: 'medium', issue: `Missing standard clause: ${label}` });
    }
  }
  if (!ctx.verify.ok) {
    for (const f of ctx.verify.failed) findings.push({ role: 'fact', severity: 'high', issue: `Verification failed: ${f}` });
  }
  if (!findings.length) findings.push({ role: 'board', severity: 'info', issue: 'All automated Legal, Fact, Style, and Drafter checks passed cleanly.' });
  return {
    roles: ['legal', 'fact', 'style', 'drafter'],
    findings_count: findings.length,
    score: Math.max(40, 100 - findings.filter((f) => f.severity === 'high').length * 20 - findings.filter((f) => f.severity === 'medium').length * 8 - findings.filter((f) => f.severity === 'low').length * 4),
    findings,
  };
}

function buildRichDocContext(doc) {
  const summary = docSummary(doc);
  const fullText = DK.ops.docText(doc);
  const paras = DK.ops.allParagraphs(doc).map((e, i) => ({
    index: i,
    id: e.block.id,
    style: e.block.style || 'Normal',
    text: DK.ops.paragraphText(e.block).slice(0, 320),
  }));
  const tables = doc.blocks
    .filter((b) => b.type === 'table')
    .map((t) => ({
      id: t.id,
      rows: (t.rows || []).length,
      cols: (t.rows && t.rows[0]) ? t.rows[0].length : 0,
      header: (t.rows && t.rows[0] ? t.rows[0] : []).map((c) => (c.blocks || []).map((pb) => DK.ops.paragraphText(pb)).join(' ').trim()).slice(0, 8),
    }));
  const api = ensureDocApi();
  const sess = api ? api.wrap(doc) : null;
  const fields = sess ? sess.fields.list().map((f) => ({ tag: f.tag, alias: f.alias, type: f.fieldType, value: f.value, lock: f.lock })) : [];
  const seal = sess ? sess.seal.verify() : { sealed: false, valid: false };
  const watermark = sess ? sess.watermark.get() : (doc.watermark || null);
  const templateTags = [...new Set((fullText.match(/\{\{[^}]+\}\}/g) || []))].slice(0, 30);
  const trackedCount = DK.ops.allParagraphs(doc).reduce(
    (n, e) => n + (e.block.runs || []).filter((r) => r.insAuthor || r.delAuthor).length,
    0,
  );
  const verify = verifyDoc(doc);
  return {
    summary,
    paragraphs: paras,
    tables,
    fields,
    comments_count: (doc.comments || []).length,
    footnotes_count: (doc.footnotes || []).filter((f) => f.id >= 2).length,
    bookmarks_count: sess ? sess.bookmarks.list().length : 0,
    tracked_changes: trackedCount,
    watermark: watermark && watermark.text ? watermark.text : null,
    seal: { sealed: Boolean(seal.sealed), valid: Boolean(seal.valid), signer: seal.signer || null },
    template_tags: templateTags,
    verify: { ok: verify.ok, failed: verify.checks.filter((c) => !c.ok).map((c) => c.name) },
  };
}

function executeAgentTool(doc, name, rawArgs) {
  const t0 = Date.now();
  const args = (rawArgs && typeof rawArgs === 'object') ? rawArgs : {};
  const done = (out) => Object.assign(out, { duration_ms: Math.max(1, Date.now() - t0) });

  if (name === 'inspect_document') {
    const ctx = buildRichDocContext(doc);
    return done({
      ok: true,
      mutated: false,
      result: {
        words: ctx.summary.words,
        paragraphs: ctx.summary.paragraphs,
        blocks: ctx.summary.blocks,
        headings: ctx.summary.headings,
        tables: ctx.tables,
        fields: ctx.fields,
        comments_count: ctx.comments_count,
        footnotes_count: ctx.footnotes_count,
        bookmarks_count: ctx.bookmarks_count,
        tracked_changes: ctx.tracked_changes,
        watermark: ctx.watermark,
        seal: ctx.seal,
        template_tags: ctx.template_tags,
        verify: ctx.verify,
      },
      summary: `${ctx.summary.words}w · ${ctx.tables.length} tbl · ${ctx.tracked_changes} tracked`,
    });
  }
  if (name === 'read_document') {
    const paras = DK.ops.allParagraphs(doc);
    if (args.block_id) {
      const hit = paras.find((e) => e.block.id === args.block_id);
      if (!hit) return done({ ok: false, mutated: false, result: { error: 'block not found: ' + args.block_id }, summary: 'not found' });
      const text = DK.ops.paragraphText(hit.block);
      return done({ ok: true, mutated: false, result: { id: hit.block.id, style: hit.block.style || 'Normal', text }, summary: `${text.length} chars` });
    }
    const off = Math.max(0, Number(args.offset) || 0);
    const lim = Math.max(1, Math.min(80, Number(args.limit) || 25));
    const slice = paras.slice(off, off + lim).map((e, i) => ({
      index: off + i, id: e.block.id, style: e.block.style || 'Normal', text: DK.ops.paragraphText(e.block),
    }));
    return done({ ok: true, mutated: false, result: { total: paras.length, offset: off, paragraphs: slice }, summary: `${slice.length}/${paras.length} paragraphs` });
  }
  if (name === 'search_document') {
    const q = String(args.query || '');
    if (!q) return done({ ok: false, mutated: false, result: { error: 'query required' }, summary: 'missing query' });
    const rx = args.regex ? new RegExp(q, 'gi') : new RegExp(escapeRegExp(q), 'gi');
    const matches = [];
    DK.ops.allParagraphs(doc).forEach((e, i) => {
      const text = DK.ops.paragraphText(e.block);
      if (rx.test(text)) matches.push({ index: i, block_id: e.block.id, style: e.block.style || 'Normal', snippet: text.slice(0, 140) });
      rx.lastIndex = 0;
    });
    return done({ ok: true, mutated: false, result: { query: q, count: matches.length, matches: matches.slice(0, 30) }, summary: `${matches.length} match(es)` });
  }
  if (name === 'verify_document') {
    const v = verifyDoc(doc);
    return done({ ok: true, mutated: false, result: v, summary: v.ok ? 'PASS' : verifySummary(v) });
  }
  if (name === 'verify_seal') {
    const api = ensureDocApi();
    const v = api ? api.wrap(doc).seal.verify() : { sealed: false, valid: false };
    return done({ ok: true, mutated: false, result: v, summary: v.sealed ? (v.valid ? `VALID (${v.signer})` : 'TAMPERED') : 'unsealed' });
  }
  if (name === 'list_fields') {
    const api = ensureDocApi();
    const list = api ? api.wrap(doc).fields.list() : [];
    return done({ ok: true, mutated: false, result: { count: list.length, fields: list }, summary: `${list.length} field(s)` });
  }
  if (name === 'list_comments') {
    const api = ensureDocApi();
    const list = api ? api.wrap(doc).comments.list() : (doc.comments || []);
    return done({ ok: true, mutated: false, result: { count: list.length, comments: list }, summary: `${list.length} comment(s)` });
  }
  if (name === 'list_tracked_changes') {
    const api = ensureDocApi();
    const list = api ? api.wrap(doc).trackChanges.list() : [];
    return done({ ok: true, mutated: false, result: { count: list.length, changes: list }, summary: `${list.length} revision(s)` });
  }
  if (name === 'list_tables') {
    const ctx = buildRichDocContext(doc);
    return done({ ok: true, mutated: false, result: { count: ctx.tables.length, tables: ctx.tables }, summary: `${ctx.tables.length} table(s)` });
  }
  if (name === 'editorial_review') {
    const rev = runEditorialReview(doc);
    return done({ ok: true, mutated: false, result: rev, summary: `score ${rev.score}/100 · ${rev.findings_count} finding(s)` });
  }
  if (name === 'load_skill') {
    const key = String(args.name || '').trim().toLowerCase();
    const sk = BUILTIN_SKILLS[key];
    if (!sk) return done({ ok: false, mutated: false, result: { error: 'unknown skill: ' + key, available: Object.keys(BUILTIN_SKILLS) }, summary: 'skill not found' });
    return done({ ok: true, mutated: false, kind: 'skill', result: sk, summary: sk.name });
  }
  if (name === 'todo_plan') {
    const steps = Array.isArray(args.steps) ? args.steps.map(String) : [];
    return done({ ok: true, mutated: false, result: { steps }, summary: `${steps.length} planned step(s)` });
  }
  if (name === 'list_tools') {
    const grouped = {};
    for (const t of AGENT_TOOLS) {
      const cat = t.category || 'other';
      if (!grouped[cat]) grouped[cat] = [];
      grouped[cat].push({ name: t.name, description: t.description });
    }
    return done({ ok: true, mutated: false, result: { total: AGENT_TOOLS.length, categories: grouped, skills: Object.keys(BUILTIN_SKILLS) }, summary: `${AGENT_TOOLS.length} tools · ${Object.keys(BUILTIN_SKILLS).length} skills` });
  }
  if (!ALLOWED_OPS.includes(name)) {
    return done({ ok: false, mutated: false, result: { error: 'unknown tool: ' + name }, summary: 'unknown tool' });
  }
  try {
    const applied = applyActions(doc, [{ op: name, args }]);
    const first = applied[0] || { op: name };
    const summaryParts = Object.entries(first)
      .filter(([k]) => k !== 'op')
      .map(([k, v]) => `${k}=${typeof v === 'string' ? v.slice(0, 32) : JSON.stringify(v)}`)
      .slice(0, 3);
    return done({
      ok: true,
      mutated: true,
      applied: first,
      result: Object.assign({ ok: true }, first),
      summary: summaryParts.join(', ') || 'applied',
    });
  } catch (err) {
    return done({ ok: false, mutated: false, result: { error: err.message }, summary: 'error: ' + err.message });
  }
}

function stripFences(s) {
  const t = String(s || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const m = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/.exec(t);
  return m ? m[1].trim() : t;
}

function tryEnvelopeObject(text) {
  let data = null;
  try { data = JSON.parse(text); } catch (e) { return null; }
  if (!data || typeof data !== 'object' || typeof data.reply !== 'string') return null;
  const actions = data.actions == null ? [] : data.actions;
  validateActions(actions);
  return { reply: data.reply, actions };
}

function parseEnvelope(content, opts) {
  const jsonMode = !opts || opts.jsonMode !== false;
  const text = stripFences(content);
  const strict = tryEnvelopeObject(text);
  if (strict) return strict;
  if (jsonMode) {
    try { JSON.parse(text); } catch (e) { throw new Error('provider returned invalid JSON envelope: ' + e.message); }
    throw new Error('provider envelope must be {reply, actions}');
  }
  const m = /\{[\s\S]*\}/.exec(text);
  if (m && m[0] !== text) {
    const found = tryEnvelopeObject(m[0]);
    if (found) return found;
  }
  return { reply: text, actions: [] };
}

async function callProvider({ message, history, doc, fetchImpl }) {
  const fileCfg = AI.readAiConfig();
  const cfg = AI.resolveProviderConfig({ fileCfg });
  const apiKey = AI.getApiKey({ fileCfg });
  if (cfg.needsKey && !apiKey) {
    throw new Error('provider mode needs an API key — set it in Settings → AI, or DOCK_AI_API_KEY (or apiKey in ~/.config/dock-anything/config.json)');
  }
  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') throw new Error('fetch is not available in this Node runtime');

  const rich = buildRichDocContext(doc);
  const userContent = [
    `Document: ${rich.summary.paragraphs} paragraphs, ${rich.summary.words} words, ${rich.summary.blocks} blocks, ${rich.tables.length} tables, ${rich.tracked_changes} tracked changes, watermark=${rich.watermark || 'none'}, seal=${rich.seal.sealed ? (rich.seal.valid ? 'VALID' : 'INVALID') : 'unsealed'}.`,
    rich.template_tags.length ? ('Template tags: ' + rich.template_tags.join(', ')) : null,
    rich.fields.length ? ('Fields: ' + JSON.stringify(rich.fields)) : null,
    'Structure (JSON): ' + JSON.stringify(rich.paragraphs),
    'User request: ' + message,
  ].filter(Boolean).join('\n');

  const historyMessages = [];
  for (const m of Array.isArray(history) ? history : []) {
    if (m && typeof m.role === 'string' && typeof m.content === 'string') {
      historyMessages.push({ role: m.role, content: m.content });
    }
  }
  const userMessage = { role: 'user', content: userContent };

  if (cfg.api === 'anthropic') {
    return callAnthropicAgent({ cfg, apiKey, fetchFn, historyMessages, userMessage, doc });
  }
  return callOpenAiAgent({ cfg, apiKey, fetchFn, historyMessages, userMessage, doc });
}

async function callOpenAiAgent({ cfg, apiKey, fetchFn, historyMessages, userMessage, doc }) {
  const messages = [{ role: 'system', content: CHAT_SYSTEM_PROMPT }, ...historyMessages, userMessage];
  const headers = Object.assign(
    { 'Content-Type': 'application/json' },
    apiKey ? { Authorization: 'Bearer ' + apiKey } : {},
    /openrouter\.ai/i.test(cfg.baseUrl || '') ? { 'HTTP-Referer': 'https://dockanything.dev', 'X-Title': 'DockAnything' } : {},
  );
  let usedJsonMode = !!cfg.jsonMode;
  let useTools = true;
  const tools = openAiToolsSpec();
  const trace = [];
  const toolActionsApplied = [];
  let turns = 0;

  while (turns < MAX_AGENT_TURNS) {
    turns++;
    let data;
    const makeBody = () => Object.assign(
      { model: cfg.model, messages, temperature: 0.2 },
      usedJsonMode ? { response_format: { type: 'json_object' } } : {},
      useTools ? { tools, tool_choice: 'auto' } : {},
    );
    try {
      data = await providerFetch(fetchFn, cfg.baseUrl + '/chat/completions', {
        method: 'POST',
        headers,
        body: JSON.stringify(makeBody()),
      });
    } catch (e) {
      if ((usedJsonMode || useTools) && /HTTP (400|422)/.test(String(e && e.message))) {
        usedJsonMode = false;
        useTools = false;
        data = await providerFetch(fetchFn, cfg.baseUrl + '/chat/completions', {
          method: 'POST',
          headers,
          body: JSON.stringify({ model: cfg.model, messages, temperature: 0.2 }),
        });
      } else {
        throw e;
      }
    }

    const msg = data && data.choices && data.choices[0] && data.choices[0].message;
    const toolCalls = msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length ? msg.tool_calls : null;

    if (toolCalls) {
      messages.push({
        role: 'assistant',
        content: msg.content || '',
        tool_calls: toolCalls,
      });
      for (const tc of toolCalls) {
        const fnName = tc.function && tc.function.name;
        let fnArgs = {};
        try {
          fnArgs = typeof tc.function.arguments === 'string'
            ? (tc.function.arguments.trim() ? JSON.parse(tc.function.arguments) : {})
            : (tc.function.arguments || {});
        } catch {
          fnArgs = {};
        }
        const exec = executeAgentTool(doc, fnName, fnArgs);
        trace.push({ step: trace.length + 1, turn: turns, tool: fnName, ok: exec.ok, summary: exec.summary });
        if (exec.mutated && exec.applied) toolActionsApplied.push(exec.applied);
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || ('call_' + trace.length),
          name: fnName,
          content: JSON.stringify(exec.result),
        });
      }
      continue;
    }

    const content = msg && msg.content;
    if (typeof content !== 'string' || !content.trim()) {
      if (trace.length > 0) {
        return {
          reply: `Completed ${trace.length} step(s): ${trace.map((t) => t.tool).join(' → ')}.`,
          actions: [],
          toolActionsApplied,
          trace,
          turns,
        };
      }
      throw new Error('provider returned an empty chat completion');
    }

    // Autonomous self-repair: if mutating tools ran and verifyDoc fails while turns remain,
    // feed the exact verify report back so the agent fixes blanks/empty cells autonomously!
    if (toolActionsApplied.length > 0 && turns < MAX_AGENT_TURNS) {
      const check = verifyDoc(doc);
      if (!check.ok) {
        trace.push({ step: trace.length + 1, turn: turns, tool: 'auto_verify', ok: false, summary: verifySummary(check) });
        messages.push({ role: 'assistant', content });
        messages.push({
          role: 'user',
          content: `[AUTO-VERIFY FAILED] ${verifySummary(check)}. Please repair the document using tools (e.g. replace unresolved "___" placeholders or fill empty cells) so verification passes.`,
        });
        continue;
      }
    }

    // If native tool calls already ran, accept natural prose OR JSON envelope cleanly!
    if (trace.length > 0) {
      const cleaned = stripFences(content);
      const env = tryEnvelopeObject(cleaned);
      if (env) return { reply: env.reply, actions: env.actions, toolActionsApplied, trace, turns };
      return { reply: cleaned, actions: [], toolActionsApplied, trace, turns };
    }

    const parsed = parseEnvelope(content, { jsonMode: usedJsonMode });
    return { reply: parsed.reply, actions: parsed.actions, toolActionsApplied, trace, turns };
  }

  return {
    reply: `Completed ${trace.length} agent step(s): ${trace.map((t) => t.tool).join(' → ')}.`,
    actions: [],
    toolActionsApplied,
    trace,
    turns,
  };
}

async function providerFetch(fetchFn, url, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  let res;
  try {
    res = await fetchFn(url, Object.assign({}, init, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`provider error: HTTP ${res.status}${body ? ' — ' + body.slice(0, 200) : ''}`);
  }
  try {
    return await res.json();
  } catch (e) {
    throw new Error('provider returned invalid JSON: ' + e.message);
  }
}

const ANTHROPIC_MAX_TOKENS = 4096;

async function callAnthropicAgent({ cfg, apiKey, fetchFn, historyMessages, userMessage, doc }) {
  const messages = historyMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .concat([userMessage]);
  const headers = Object.assign({ 'Content-Type': 'application/json' }, AI.anthropicHeaders(apiKey));
  let useTools = true;
  const tools = anthropicToolsSpec();
  const trace = [];
  const toolActionsApplied = [];
  let turns = 0;

  while (turns < MAX_AGENT_TURNS) {
    turns++;
    let data;
    const makeBody = () => Object.assign(
      {
        model: cfg.model,
        max_tokens: ANTHROPIC_MAX_TOKENS,
        system: CHAT_SYSTEM_PROMPT,
        messages,
      },
      useTools ? { tools } : {},
    );
    try {
      data = await providerFetch(fetchFn, cfg.baseUrl + '/messages', {
        method: 'POST',
        headers,
        body: JSON.stringify(makeBody()),
      });
    } catch (e) {
      if (useTools && /HTTP (400|422)/.test(String(e && e.message))) {
        useTools = false;
        data = await providerFetch(fetchFn, cfg.baseUrl + '/messages', {
          method: 'POST',
          headers,
          body: JSON.stringify(makeBody()),
        });
      } else {
        throw e;
      }
    }

    const blocks = data && Array.isArray(data.content) ? data.content : [];
    const toolUses = blocks.filter((blk) => blk && blk.type === 'tool_use');

    if (toolUses.length) {
      messages.push({ role: 'assistant', content: blocks });
      const toolResults = [];
      for (const tu of toolUses) {
        const exec = executeAgentTool(doc, tu.name, tu.input || {});
        trace.push({ step: trace.length + 1, turn: turns, tool: tu.name, ok: exec.ok, summary: exec.summary });
        if (exec.mutated && exec.applied) toolActionsApplied.push(exec.applied);
        toolResults.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: JSON.stringify(exec.result),
          is_error: !exec.ok,
        });
      }
      messages.push({ role: 'user', content: toolResults });
      continue;
    }

    const content = blocks
      .filter((blk) => blk && blk.type === 'text' && typeof blk.text === 'string')
      .map((blk) => blk.text)
      .join('');

    if (!content.trim()) {
      if (trace.length > 0) {
        return {
          reply: `Completed ${trace.length} step(s): ${trace.map((t) => t.tool).join(' → ')}.`,
          actions: [],
          toolActionsApplied,
          trace,
          turns,
        };
      }
      throw new Error('provider returned an empty message');
    }

    if (toolActionsApplied.length > 0 && turns < MAX_AGENT_TURNS) {
      const check = verifyDoc(doc);
      if (!check.ok) {
        trace.push({ step: trace.length + 1, turn: turns, tool: 'auto_verify', ok: false, summary: verifySummary(check) });
        messages.push({ role: 'assistant', content: blocks });
        messages.push({
          role: 'user',
          content: `[AUTO-VERIFY FAILED] ${verifySummary(check)}. Please repair the document using tools so verification passes.`,
        });
        continue;
      }
    }

    if (trace.length > 0) {
      const cleaned = stripFences(content);
      const env = tryEnvelopeObject(cleaned);
      if (env) return { reply: env.reply, actions: env.actions, toolActionsApplied, trace, turns };
      return { reply: cleaned, actions: [], toolActionsApplied, trace, turns };
    }

    const parsed = parseEnvelope(content, { jsonMode: false });
    return { reply: parsed.reply, actions: parsed.actions, toolActionsApplied, trace, turns };
  }

  return {
    reply: `Completed ${trace.length} agent step(s): ${trace.map((t) => t.tool).join(' → ')}.`,
    actions: [],
    toolActionsApplied,
    trace,
    turns,
  };
}

/* ------------------------------------------------------------------ */
/* local mode — deterministic intents, offline, no key                 */
/* ------------------------------------------------------------------ */

function extractQuoted(s) {
  const out = [];
  const re = /["“”'‘’]([^"“”'‘’]+)["“”'‘’]/g;
  let m;
  while ((m = re.exec(s))) out.push(m[1]);
  return out;
}

function splitCompoundClauses(message) {
  const s = String(message || '').trim();
  if (!s) return [];
  // Do not split if the message is a single insert-paragraph / comment with punctuation inside
  if (/^(?:tambah(?:kan)?\s+paragraf|insert\s+paragraph|add\s+paragraph|tambah(?:kan)?\s+komentar|add\s+comment)\s*[:：]/i.test(s)) {
    return [s];
  }
  const parts = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '“') {
      quote = ch === '“' ? '”' : ch;
      cur += ch;
      continue;
    }
    const rest = s.slice(i);
    const sep = /^(?:;\s*|\s*&&\s*|,\s*(?:lalu|kemudian|dan|then|and\s+then|and)\s+|\s+(?:lalu|kemudian|and\s+then)\s+|,\s+(?=(?:pasang|hapus|setujui|terima|tolak|segel|verifikasi|cek|tambah|ganti|ubah|atur|rapikan|audit|periksa|ringkas|ekspor|set|add|remove|accept|reject|seal|verify|check|replace|insert|style|audit|review|summarize|export)\b)|\s+(?:dan|and)\s+(?=(?:pasang|hapus|setujui|terima|tolak|segel|verifikasi|cek|tambah|ganti|ubah|atur|rapikan|audit|periksa|ringkas|ekspor|set|add|remove|accept|reject|seal|verify|check|replace|insert|style|audit|review|summarize|export)\b))/i.exec(rest);
    if (sep && cur.trim()) {
      parts.push(cur.trim());
      cur = '';
      i += sep[0].length - 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.length ? parts : [s];
}

function localIntent(doc, message) {
  const clauses = splitCompoundClauses(message);
  if (clauses.length > 1) {
    const replies = [];
    const actions = [];
    const trace = [];
    for (const clause of clauses) {
      const sub = localIntentSingle(doc, clause);
      if (sub.reply) replies.push(sub.reply);
      for (const act of sub.actions || []) {
        actions.push(act);
        trace.push({ step: trace.length + 1, turn: 1, tool: act.op, ok: true, summary: clause.slice(0, 48) });
      }
      if (!sub.actions || !sub.actions.length) {
        trace.push({ step: trace.length + 1, turn: 1, tool: 'inspect_document', ok: true, summary: clause.slice(0, 48) });
      }
    }
    return { reply: replies.join('\n'), actions, trace };
  }
  return localIntentSingle(doc, message);
}

function localIntentSingle(doc, message) {
  const msg = String(message || '').trim();
  const lower = msg.toLowerCase();
  const summary = docSummary(doc);
  const text = DK.ops.docText(doc);
  const isId = /\b(ringkasan|jumlah|kata|struktur|daftar|cari|ganti|tambah|berapa|paragraf|dokumen|ini)\b/.test(lower);

  // -1. Slash commands & built-in Hermes Skills
  if (/^\/(?:tools|bantuan|help)\b|^(?:daftar|list)\s+(?:tools|alat)/i.test(msg)) {
    const byCat = {};
    for (const t of AGENT_TOOLS) {
      const c = t.category || 'other';
      if (!byCat[c]) byCat[c] = [];
      byCat[c].push(t.name);
    }
    const lines = [
      `**DockAnything Agent Toolkit (${AGENT_TOOLS.length} tools · ${Object.keys(BUILTIN_SKILLS).length} skills)**`,
      ...Object.entries(byCat).map(([c, arr]) => `• **${c}** (${arr.length}): ${arr.map((n) => '`' + n + '`').join(', ')}`),
      `• **skills**: ${Object.keys(BUILTIN_SKILLS).map((k) => '`' + k + '`').join(', ')}`,
    ];
    return { reply: lines.join('\n'), actions: [], trace: [{ step: 1, turn: 1, tool: 'list_tools', ok: true, summary: `${AGENT_TOOLS.length} tools`, duration_ms: 1 }] };
  }
  const skCmd = /^(?:\/skill\s+|load\s+skill\s+|pakai\s+skill\s+)([a-z0-9_-]+)/i.exec(msg);
  if (skCmd && BUILTIN_SKILLS[skCmd[1].toLowerCase()]) {
    const sk = BUILTIN_SKILLS[skCmd[1].toLowerCase()];
    const rev = runEditorialReview(doc);
    return {
      reply: [
        `**${sk.title}** (\`${sk.name}\`)`,
        sk.description,
        ...rev.findings.map((f) => `• [${f.role.toUpperCase()}] ${f.issue}`),
      ].join('\n'),
      actions: [],
      trace: [
        { step: 1, turn: 1, tool: 'load_skill', kind: 'skill', ok: true, summary: sk.name, duration_ms: 2 },
        { step: 2, turn: 1, tool: 'editorial_review', ok: true, summary: `score ${rev.score}/100 · ${rev.findings_count} findings`, duration_ms: 4 },
      ],
    };
  }
  if (/^(?:\/review|editorial\s+review|legal\s+review|review\s+kontrak|audit\s+kontrak)/i.test(msg)) {
    const rev = runEditorialReview(doc);
    const lines = [
      `**Editorial & Legal Review — Score ${rev.score}/100**`,
      ...rev.findings.map((f) => `• **[${f.role.toUpperCase()} · ${f.severity}]** ${f.issue}`),
    ];
    return {
      reply: lines.join('\n'),
      actions: [],
      trace: [
        { step: 1, turn: 1, tool: 'load_skill', kind: 'skill', ok: true, summary: 'contract-review', duration_ms: 2 },
        { step: 2, turn: 1, tool: 'editorial_review', ok: true, summary: `score ${rev.score}/100 · ${rev.findings_count} findings`, duration_ms: 5 },
      ],
    };
  }
  if (/^(?:\/toc|update\s+toc|perbarui\s+(?:daftar\s+isi|toc)|buat\s+daftar\s+isi)/i.test(msg)) {
    return {
      reply: isId ? 'Daftar isi (TOC) diperbarui dari heading dokumen.' : 'Table of Contents updated from document headings.',
      actions: [{ op: 'update_toc', args: {} }],
    };
  }
  const orientM = /^(?:\/landscape|\/portrait|(?:atur|set|ubah)\s+(?:halaman|page|orientasi)\s+(landscape|portrait))/i.exec(msg);
  if (orientM) {
    const orientation = /^\/landscape/i.test(msg) ? 'landscape' : (/^\/portrait/i.test(msg) ? 'portrait' : orientM[1].toLowerCase());
    return {
      reply: isId ? `Orientasi halaman diubah ke **${orientation}**.` : `Page orientation changed to **${orientation}**.`,
      actions: [{ op: 'set_page_setup', args: { orientation } }],
    };
  }
  const fnM = /^(?:tambah(?:kan)?\s+catatan\s+kaki|add\s+footnote)\s*[:：]\s*(.+)$/i.exec(msg);
  if (fnM && fnM[1]) {
    return {
      reply: isId ? `Catatan kaki ditambahkan: "${fnM[1].trim()}".` : `Added footnote: "${fnM[1].trim()}".`,
      actions: [{ op: 'add_footnote', args: { text: fnM[1].trim() } }],
    };
  }

    // 0. deep document audit / review (Hermes-grade offline inspection)
  if (/^(?:audit|periksa|review|cek\s+(?:kualitas|dokumen|keseluruhan|lengkap)|inspect\s+doc)/i.test(msg)) {
    const ctx = buildRichDocContext(doc);
    const blanks = (text.match(/_{3,}/g) || []).length;
    const lines = isId
      ? [
          `Audit Dokumen (${ctx.summary.words} kata, ${ctx.summary.paragraphs} paragraf, ${ctx.tables.length} tabel):`,
          `• Verifikasi: ${ctx.verify.ok ? 'PASS' : 'PERLU PERBAIKAN (' + ctx.verify.failed.join(', ') + ')'}`,
          `• Placeholder kosong (___): ${blanks} | Tag Mail-Merge: ${ctx.template_tags.length ? ctx.template_tags.join(', ') : 'tidak ada'}`,
          `• Tracked changes: ${ctx.tracked_changes} | Komentar: ${ctx.comments_count} | Field interaktif: ${ctx.fields.length}`,
          `• Watermark: ${ctx.watermark || 'tidak ada'} | Segel kriptografi: ${ctx.seal.sealed ? (ctx.seal.valid ? 'VALID (' + ctx.seal.signer + ')' : 'TIDAK VALID') : 'belum disegel'}`,
        ]
      : [
          `Document Audit (${ctx.summary.words} ${ctx.summary.words === 1 ? 'word' : 'words'}, ${ctx.summary.paragraphs} ${ctx.summary.paragraphs === 1 ? 'paragraph' : 'paragraphs'}, ${ctx.tables.length} ${ctx.tables.length === 1 ? 'table' : 'tables'}):`,
          `• Verification: ${ctx.verify.ok ? 'PASS' : 'NEEDS FIX (' + ctx.verify.failed.join(', ') + ')'}`,
          `• Blank placeholders (___): ${blanks} | Mail-Merge tags: ${ctx.template_tags.length ? ctx.template_tags.join(', ') : 'none'}`,
          `• Tracked changes: ${ctx.tracked_changes} | Comments: ${ctx.comments_count} | Interactive fields: ${ctx.fields.length}`,
          `• Watermark: ${ctx.watermark || 'none'} | Audit seal: ${ctx.seal.sealed ? (ctx.seal.valid ? 'VALID (' + ctx.seal.signer + ')' : 'INVALID') : 'unsealed'}`,
        ];
    return {
      reply: lines.join('\n'),
      actions: [],
      trace: [{ step: 1, turn: 1, tool: 'inspect_document', ok: true, summary: `${ctx.summary.words}w, verify=${ctx.verify.ok ? 'PASS' : 'FAIL'}` }],
    };
  }

  // 0a0. style table — "rapikan tabel" / "style table executive"
  const stM = /^(?:rapikan|format|style)\s+(?:tabel|table)(?:\s+(executive|minimal|striped|accent))?$/i.exec(msg);
  if (stM) {
    const style = (stM[1] || 'executive').toLowerCase();
    return {
      reply: isId ? `Gaya tabel "${style}" diterapkan.` : `Applied "${style}" style to table.`,
      actions: [{ op: 'style_table', args: { style } }],
    };
  }

  // 0a. watermark — "pasang watermark CONFIDENTIAL" / "set watermark DRAFT" / "hapus watermark"
  if (/^(?:hapus|remove|clear|delete)\s+watermark\b/i.test(msg)) {
    return {
      reply: isId ? 'Watermark dokumen telah dihapus.' : 'Document watermark removed.',
      actions: [{ op: 'remove_watermark', args: {} }],
    };
  }
  const wmM = /^(?:pasang|tambah(?:kan)?|atur|set|add)\s+watermark\s*[:：]?\s*(.+)$/i.exec(msg);
  if (wmM && wmM[1] && wmM[1].trim()) {
    const wmText = wmM[1].trim().replace(/^["“”'‘’]|["“”'‘’]$/g, '');
    return {
      reply: isId ? `Watermark "${wmText}" diterapkan ke dokumen.` : `Applied "${wmText}" watermark to the document.`,
      actions: [{ op: 'set_watermark', args: { text: wmText } }],
    };
  }

  // 0b. accept / reject all tracked changes
  if (/^(?:setujui|terima|accept)\s+(?:(?:semua|all)\s+)?(?:perubahan|revisi|tracked\s*changes?|changes?)/i.test(msg)) {
    return {
      reply: isId ? 'Semua tracked changes telah disetujui.' : 'All tracked changes have been accepted.',
      actions: [{ op: 'accept_changes', args: {} }],
    };
  }
  if (/^(?:tolak|reject)\s+(?:(?:semua|all)\s+)?(?:perubahan|revisi|tracked\s*changes?|changes?)/i.test(msg)) {
    return {
      reply: isId ? 'Semua tracked changes telah ditolak.' : 'All tracked changes have been rejected.',
      actions: [{ op: 'reject_changes', args: {} }],
    };
  }

  // 0c. cryptographic seal & verify
  if (/^(?:verifikasi|cek|verify|check)\s+(?:segel|seal)/i.test(msg)) {
    const api = ensureDocApi();
    const v = api ? api.wrap(doc).seal.verify() : { sealed: false, valid: false, reason: 'no seal' };
    return {
      reply: v.sealed
        ? (v.valid
          ? (isId ? `Segel VALID (${v.algorithm}, oleh ${v.signer}, digest ${v.expectedDigest.slice(0, 16)}…). Dokumen utuh!` : `Seal VALID (${v.algorithm}, by ${v.signer}, digest ${v.expectedDigest.slice(0, 16)}…). Document intact!`)
          : (isId ? `PERINGATAN: ${v.reason}` : `WARNING: ${v.reason}`))
        : (isId ? 'Dokumen belum memiliki segel kriptografi. Ketik "segel dokumen" untuk menandatangani.' : 'Document is not sealed yet. Type "seal document" to apply a tamper-evident seal.'),
      actions: [],
    };
  }
  const sealM = /^(?:segel|seal)(?:\s+(?:this\s+)?(?:dokumen|document))?(?:\s+(?:ini|this))?(?:\s+(?:atas\s+nama|oleh|by|as)\s+(.+))?$/i.exec(msg);
  if (sealM) {
    const signer = (sealM[1] || '').trim().replace(/^["“”'‘’]|["“”'‘’]$/g, '') || 'DockAnything Legal';
    return {
      reply: isId ? `Dokumen disegel secara kriptografis atas nama "${signer}".` : `Document cryptographically sealed by "${signer}".`,
      actions: [{ op: 'seal_document', args: { signer } }],
    };
  }

  // 0d. add comment — "tambah komentar: ..." / "add comment: ..."
  const cmtM = /^(?:tambah(?:kan)?\s+komentar|add\s+comment|komentar)\s*[:：]\s*(.+)$/i.exec(msg);
  if (cmtM && cmtM[1] && cmtM[1].trim()) {
    return {
      reply: isId ? `Komentar ditambahkan: "${cmtM[1].trim()}".` : `Added comment: "${cmtM[1].trim()}".`,
      actions: [{ op: 'add_comment', args: { text: cmtM[1].trim() } }],
    };
  }

  // 0e. add signature / checkbox field
  const sigM = /^(?:tambah(?:kan)?\s+(?:blok\s+)?tanda\s+tangan|add\s+signature(?:\s+block)?)(?:\s*[:：]?\s*(.+))?$/i.exec(msg);
  if (sigM) {
    const who = (sigM[1] || '').trim().replace(/^(?:untuk|for)\s+/i, '').replace(/^["“”'‘’]|["“”'‘’]$/g, '') || 'Authorized Signatory';
    return {
      reply: isId ? `Blok tanda tangan ditambahkan untuk "${who}".` : `Added signature block for "${who}".`,
      actions: [{ op: 'create_field', args: { tag: 'sig_' + Date.now().toString(36), alias: who, field_type: 'signature', signer: who } }],
    };
  }
  const cbM = /^(?:tambah(?:kan)?\s+checkbox|add\s+checkbox)\s*[:：]?\s*(.+)$/i.exec(msg);
  if (cbM && cbM[1] && cbM[1].trim()) {
    const label = cbM[1].trim();
    return {
      reply: isId ? `Checkbox "${label}" ditambahkan.` : `Added checkbox "${label}".`,
      actions: [{ op: 'create_field', args: { tag: 'cb_' + Date.now().toString(36), alias: label, field_type: 'checkbox', checked: false } }],
    };
  }

  // 0f. set header / footer
  const hdrM = /^(?:atur|set|ubah)\s+header\s*[:：]\s*(.+)$/i.exec(msg);
  if (hdrM && hdrM[1]) {
    return {
      reply: isId ? `Header dokumen diatur ke "${hdrM[1].trim()}".` : `Document header set to "${hdrM[1].trim()}".`,
      actions: [{ op: 'set_header', args: { text: hdrM[1].trim() } }],
    };
  }
  const ftrM = /^(?:atur|set|ubah)\s+footer\s*[:：]\s*(.+)$/i.exec(msg);
  if (ftrM && ftrM[1]) {
    return {
      reply: isId ? `Footer dokumen diatur ke "${ftrM[1].trim()}".` : `Document footer set to "${ftrM[1].trim()}".`,
      actions: [{ op: 'set_footer', args: { text: ftrM[1].trim(), page_number: true } }],
    };
  }

  // 1. replace — "ganti "A" dengan "B"" / "replace "A" with "B"" / "ganti A menjadi B"
  const replaceRe = /(?:ganti|replace|ubah)\s+(?:["“”'‘’]([^"“”'‘’]+)["“”'‘’]|(\S+))\s+(?:dengan|menjadi|with|to)\s+(?:["“”'‘’]([^"“”'‘’]+)["“”'‘’]|(.+?))\s*$/i;
  const rm = replaceRe.exec(msg);
  if (rm) {
    const find = (rm[1] || rm[2] || '').trim();
    const replace = (rm[3] || rm[4] || '').trim();
    if (find && replace !== undefined && replace !== '') {
      const count = (text.match(new RegExp(escapeRegExp(find), 'gi')) || []).length;
      if (!count) {
        return { reply: isId ? `Tidak menemukan "${find}" di dokumen.` : `Could not find "${find}" in the document.`, actions: [] };
      }
      return {
        reply: isId
          ? `Mengganti "${find}" dengan "${replace}" (${count} kemunculan, sebagai tracked change oleh dock-chat).`
          : `Replacing "${find}" with "${replace}" (${count} occurrence(s), as a tracked change by dock-chat).`,
        actions: [{ op: 'replace', args: { find, replace, all: true } }],
      };
    }
  }

  // 2. insert table — "tambah tabel 2x3" (checked before insert-paragraph,
  //    whose pattern would otherwise swallow "tabel 2x3" as paragraph text)
  const tableRe = /(?:tambah(?:kan)?\s+tabel|insert\s+table|add\s+table)\s+(\d+)\s*[x×]\s*(\d+)/i;
  const tm = tableRe.exec(msg);
  if (tm) {
    return {
      reply: isId
        ? `Menyisipkan tabel ${tm[1]}x${tm[2]} di akhir dokumen. Sel-selnya ditandai "[isi sel]" — ganti dengan isi yang sebenarnya.`
        : `Inserting a ${tm[1]}x${tm[2]} table at the end of the document. Its cells are marked "[isi sel]" — replace them with the real content.`,
      actions: [{ op: 'insert_table', args: { rows: Number(tm[1]), cols: Number(tm[2]) } }],
    };
  }

  // 3. insert paragraph — "tambah paragraf: ..." / "tambah ... " / "insert paragraph ..."
  const insertRe = /(?:tambah(?:kan)?(?:\s+paragraf|\s+kalimat)?|insert(?:\s+a)?\s+paragraph|add(?:\s+a)?\s+paragraph)\s*[:：]?\s*(.+)$/i;
  const im = insertRe.exec(msg);
  if (im && im[1] && im[1].trim().length > 1) {
    const paraText = im[1].trim().replace(/^["“”'‘’]|["“”'‘’]$/g, '');
    const last = doc.blocks[doc.blocks.length - 1];
    return {
      reply: isId
        ? `Menambahkan paragraf baru di akhir dokumen (sebagai tracked change oleh dock-chat).`
        : `Added a new paragraph at the end of the document (as a tracked change by dock-chat).`,
      actions: [{ op: 'insert_paragraph', args: { text: paraText, after_block_id: last ? last.id : null } }],
    };
  }

  // 4. find — "cari X" / "find X"
  const findRe = /(?:cari|temukan|find|search)\s+(?:["“”'‘’]([^"“”'‘’]+)["“”'‘’]|(.+?))\s*$/i;
  const fm = findRe.exec(msg);
  if (fm) {
    const needle = (fm[1] || fm[2] || '').trim();
    if (needle) {
      const hits = [];
      DK.ops.allParagraphs(doc).forEach((e, i) => {
        const t = DK.ops.paragraphText(e.block);
        if (t.toLowerCase().includes(needle.toLowerCase())) hits.push({ index: i, text: t.slice(0, 120) });
      });
      if (!hits.length) {
        return { reply: isId ? `Tidak menemukan "${needle}".` : `No matches for "${needle}".`, actions: [] };
      }
      const lines = hits.slice(0, 5).map((h) => `• paragraf ${h.index + 1}: ${h.text}`).join('\n');
      return {
        reply: isId
          ? `Menemukan "${needle}" di ${hits.length} paragraf:\n${lines}`
          : `Found "${needle}" in ${hits.length} paragraph(s):\n${lines}`,
        actions: [],
      };
    }
  }

  // 5. wordcount
  if (/(jumlah kata|hitung kata|berapa kata|word ?count|how many words)/i.test(lower)) {
    return {
      reply: isId
        ? `Dokumen ini berisi ${summary.words} kata, ${summary.chars} karakter, ${summary.paragraphs} paragraf, dan ${summary.blocks} blok.`
        : `This document has ${summary.words} words, ${summary.chars} characters, ${summary.paragraphs} paragraphs, and ${summary.blocks} blocks.`,
      actions: [],
    };
  }

  // 6. structure
  if (/(struktur|structure|daftar blok|outline|daftar isi|table of contents)/i.test(lower)) {
    const lines = DK.ops.allParagraphs(doc).map((e, i) => {
      const t = DK.ops.paragraphText(e.block);
      const style = e.block.style || 'Normal';
      return `${i + 1}. [${style}] ${t.slice(0, 100)}${t.length > 100 ? '…' : ''}`;
    });
    return {
      reply: (isId ? `Struktur dokumen (${summary.blocks} blok):\n` : `Document structure (${summary.blocks} blocks):\n`)
        + lines.join('\n'),
      actions: [],
    };
  }

  // 7. summary
  if (/(ringkas|ringkasan|summary|summar|ikhtisar|apa isi|jelaskan dokumen|describe)/i.test(lower)) {
    const heads = summary.headings.length
      ? summary.headings.map((h2) => `${h2.level === 0 ? 'Judul' : 'H' + h2.level}: ${h2.text}`).join('\n')
      : '(tidak ada heading)';
    return {
      reply: isId
        ? `Ringkasan dokumen: ${summary.words} kata, ${summary.paragraphs} paragraf, ${summary.blocks} blok.\nHeading:\n${heads}`
        : `Document summary: ${summary.words} words, ${summary.paragraphs} paragraphs, ${summary.blocks} blocks.\nHeadings:\n${heads}`,
      actions: [],
    };
  }

  // 8. fallback — explain what local chat can do
  return {
    reply: isId
      ? 'Mode lokal (offline, tanpa AI eksternal). Saya bisa: ringkasan dokumen, jumlah kata, struktur/daftar blok, cari kata, ganti kata (tracked), dan tambah paragraf. Contoh: "ringkas dokumen ini", "ganti \\"lama\\" dengan \\"baru\\"", "tambah paragraf: ...".'
      : 'Local mode (offline, no external AI). I can: summarise the document, count words, list the structure, find text, replace text (tracked), and add a paragraph. Examples: "summarise this document", "replace \\"old\\" with \\"new\\"", "add paragraph: ...".',
    actions: [],
  };
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ------------------------------------------------------------------ */
/* entry point                                                         */
/* ------------------------------------------------------------------ */

async function loadDocFromInput(input) {
  if (input.spec) {
    return { doc: BLOCKS.build(input.spec), source: 'spec' };
  }
  if (input.docx || input.docx_base64) {
    const buf = input.docx
      ? Buffer.from(input.docx)
      : Buffer.from(String(input.docx_base64), 'base64');
    if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('docx input is not a zip/DOCX file');
    return { doc: await DK.docx.parseDocx(new Uint8Array(buf)), source: 'docx' };
  }
  if (input.file) {
    const file = String(input.file);
    const abs = path.isAbsolute(file) ? file : path.resolve(process.cwd(), file);
    const bytes = fs.readFileSync(abs); // throws ENOENT if missing
    return { doc: await DK.docx.parseDocx(new Uint8Array(bytes)), source: 'file', file: abs };
  }
  throw new Error('handleChat needs {spec} or {file} or {docx_base64}');
}

async function handleChat(input) {
  const opts = input || {};
  if (!opts.message || !String(opts.message).trim()) throw new Error('message is required');
  const message = String(opts.message).trim();
  const history = Array.isArray(opts.history) ? opts.history : [];

  const { doc, source, file } = await loadDocFromInput(opts);
  const caps = getCapabilities();
  const mode = opts.mode === 'provider' || opts.mode === 'local' ? opts.mode : caps.mode;

  let reply;
  let actions = [];
  let toolActionsApplied = [];
  let trace = [];
  let turns = 1;
  if (mode === 'provider') {
    const env = await callProvider({ message, history, doc, fetchImpl: opts.fetchImpl });
    reply = env.reply;
    actions = env.actions || [];
    toolActionsApplied = env.toolActionsApplied || [];
    trace = env.trace || [];
    turns = env.turns || 1;
  } else {
    const local = localIntent(doc, message);
    reply = local.reply;
    actions = local.actions || [];
    trace = local.trace || [];
  }

  // Validate BEFORE applying (unknown op => nothing is applied, nothing saved).
  validateActions(actions);
  const envelopeApplied = applyActions(doc, actions);
  const actionsApplied = toolActionsApplied.concat(envelopeApplied);
  if (!trace.length && actionsApplied.length) {
    trace = actionsApplied.map((a, idx) => ({ step: idx + 1, turn: turns, tool: a.op, ok: true, summary: 'applied' }));
  }

  const verify = verifyDoc(doc);

  // Verify-before-save: on FAIL, discard the in-memory edits entirely.
  if (actionsApplied.length && !verify.ok) {
    return {
      ok: false,
      mode,
      reply,
      actions_applied: [],
      verify,
      error: verifySummary(verify) + ' — nothing was saved.',
      saved: false,
      ...(source === 'file' ? { file } : {}),
    };
  }

  const bytes = await DK.docx.serializeDocx(doc);
  const docxBase64 = Buffer.from(bytes).toString('base64');

  if (source === 'file') {
    if (actionsApplied.length) {
      fs.writeFileSync(file, Buffer.from(bytes));
    }
    return {
      ok: true,
      mode,
      reply,
      actions_applied: actionsApplied,
      trace,
      turns,
      verify,
      saved: actionsApplied.length > 0,
      file,
      bytes: bytes.length,
      docx_base64: docxBase64,
    };
  }

  const spec = docToSpec(doc);
  return {
    ok: true,
    mode,
    reply,
    actions_applied: actionsApplied,
    trace,
    turns,
    verify,
    spec,
    spec_terbaru: spec,
    docx_base64: docxBase64,
    bytes: bytes.length,
    saved: false,
  };
}

module.exports = {
  handleChat,
  getCapabilities,
  getProviderConfig,
  verifyDoc,
  verifySummary,
  applyActions,
  validateActions,
  parseEnvelope,
  localIntent,
  docToSpec,
  docSummary,
  AGENT_TOOLS,
  BUILTIN_SKILLS,
  runEditorialReview,
  buildRichDocContext,
  splitCompoundClauses,
  ALLOWED_OPS,
  AUTHOR,
};
