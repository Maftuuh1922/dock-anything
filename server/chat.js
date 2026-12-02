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
const VERIFY = require(path.join(__dirname, '..', 'lib', 'verify.js'));
const REPORT = require(path.join(__dirname, '..', 'lib', 'verify-report.js'));
const PROOF = require(path.join(__dirname, '..', 'lib', 'proof.js'));
const AI = require(path.join(__dirname, '..', 'lib', 'ai-providers.js'));

const AUTHOR = 'dock-chat';

const ALLOWED_OPS = [
  'replace',
  'insert_paragraph',
  'format',
  'set_paragraph',
  'set_list',
  'insert_table',
  'delete_block',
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
    const args = a.args || {};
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
  'You are DockAnything chat, a document-editing assistant inside a DOCX editor.',
  'Answer in the language the user writes in (Indonesian or English).',
  'Reply with STRICT JSON only, no markdown fences, no extra text:',
  '{"reply": "<short human-readable reply>", "actions": [{"op": "<op>", "args": {...}}]}',
  'Allowed ops (args in braces):',
  '  replace {find, replace, all?} — tracked find/replace',
  '  insert_paragraph {text, after_block_id?, style?}',
  '  format {paragraph_id, start, end, bold?, italic?, underline?, strike?, color?, size?}',
  '  set_paragraph {block_id, align?, style?, indent_left?, line_spacing?, space_before?, space_after?, shading?}',
  '  set_list {block_id, kind: bullet|number|none}',
  '  insert_table {after_block_id?, rows, cols, cells?} — cells is an optional rows×cols array of cell text; without it every new cell is filled with the "[isi sel]" placeholder for the user to replace',
  '  delete_block {block_id}',
  'Use the document structure given in the user message (block ids, styles, text).',
  'Never invent block ids. For read-only questions return actions: [].',
  'Keep reply to 1-3 sentences.',
].join('\n');

function stripFences(s) {
  const t = String(s || '').trim();
  const m = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/.exec(t);
  return m ? m[1].trim() : t;
}

/**
 * Parse the provider's reply into {reply, actions}.
 * jsonMode true (default, OpenAI/Custom): strict — invalid JSON or a
 * wrong shape throws, exactly as before. jsonMode false (Hermes,
 * OpenCode Bridge — plain-text providers): lenient — a JSON envelope
 * found inside prose is used, otherwise the whole text becomes the
 * reply with no actions.
 */
/**
 * Try to read {reply, actions} out of a JSON string. Returns the
 * envelope, or null when the text is not a valid envelope (bad JSON or
 * wrong shape). A valid envelope with an unknown action op still throws
 * — that is a validation failure, not a missing envelope.
 */
function tryEnvelopeObject(text) {
  let data = null;
  try { data = JSON.parse(text); } catch (e) { return null; }
  if (!data || typeof data !== 'object' || typeof data.reply !== 'string') return null;
  const actions = data.actions == null ? [] : data.actions;
  validateActions(actions); // unknown op -> throw before anything is applied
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
  // One read of the config file: both the resolved config and the key
  // come from the same snapshot.
  const fileCfg = AI.readAiConfig();
  const cfg = AI.resolveProviderConfig({ fileCfg });
  // The key is read here and used ONLY as the Authorization / x-api-key
  // header value.
  const apiKey = AI.getApiKey({ fileCfg });
  if (cfg.needsKey && !apiKey) {
    throw new Error('provider mode needs an API key — set it in Settings → AI, or DOCK_AI_API_KEY (or apiKey in ~/.config/dock-anything/config.json)');
  }
  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') throw new Error('fetch is not available in this Node runtime');

  const structure = DK.ops.allParagraphs(doc).map((e, i) => ({
    index: i, id: e.block.id, style: e.block.style || 'Normal',
    text: DK.ops.paragraphText(e.block).slice(0, 200),
  }));
  const summary = docSummary(doc);
  const userContent = [
    `Document: ${summary.paragraphs} paragraphs, ${summary.words} words, ${summary.blocks} blocks.`,
    'Structure (JSON): ' + JSON.stringify(structure),
    'User request: ' + message,
  ].join('\n');

  const historyMessages = [];
  for (const m of Array.isArray(history) ? history : []) {
    if (m && typeof m.role === 'string' && typeof m.content === 'string') {
      historyMessages.push({ role: m.role, content: m.content });
    }
  }
  const userMessage = { role: 'user', content: userContent };

  if (cfg.api === 'anthropic') {
    return callAnthropic({ cfg, apiKey, fetchFn, historyMessages, userMessage });
  }
  return callOpenAi({ cfg, apiKey, fetchFn, historyMessages, userMessage });
}

async function callOpenAi({ cfg, apiKey, fetchFn, historyMessages, userMessage }) {
  const messages = [{ role: 'system', content: CHAT_SYSTEM_PROMPT }, ...historyMessages, userMessage];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  let res;
  try {
    res = await fetchFn(cfg.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        apiKey ? { Authorization: 'Bearer ' + apiKey } : {},
      ),
      body: JSON.stringify(Object.assign(
        {
          model: cfg.model,
          messages,
          temperature: 0.2,
        },
        // JSON-mode providers (OpenAI, Custom) get response_format;
        // plain-text providers (Hermes, OpenCode Bridge) do not — their
        // docs do not document it, and the reply is parsed leniently.
        cfg.jsonMode ? { response_format: { type: 'json_object' } } : {},
      )),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`provider error: HTTP ${res.status}${body ? ' — ' + body.slice(0, 200) : ''}`);
  }
  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error('provider returned invalid JSON: ' + e.message);
  }
  const content = data && data.choices && data.choices[0] && data.choices[0].message
    && data.choices[0].message.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('provider returned an empty chat completion');
  }
  return parseEnvelope(content, { jsonMode: cfg.jsonMode });
}

/**
 * Anthropic Messages API (Claude). Not OpenAI-compatible: the system
 * prompt is a top-level field (messages only carry user/assistant
 * roles), auth is x-api-key + anthropic-version, max_tokens is
 * required, and the reply is content blocks — text blocks are
 * concatenated, then parsed leniently (Claude has no response_format,
 * so the system prompt asks for JSON, exactly like Hermes).
 */
async function callAnthropic({ cfg, apiKey, fetchFn, historyMessages, userMessage }) {
  const messages = historyMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .concat([userMessage]);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  let res;
  try {
    res = await fetchFn(cfg.baseUrl + '/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': AI.ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: 4096,
        system: CHAT_SYSTEM_PROMPT,
        messages,
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`provider error: HTTP ${res.status}${body ? ' — ' + body.slice(0, 200) : ''}`);
  }
  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error('provider returned invalid JSON: ' + e.message);
  }
  const blocks = data && Array.isArray(data.content) ? data.content : [];
  const content = blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('');
  if (!content.trim()) {
    throw new Error('provider returned an empty message');
  }
  return parseEnvelope(content, { jsonMode: false });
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

function localIntent(doc, message) {
  const msg = String(message || '').trim();
  const lower = msg.toLowerCase();
  const summary = docSummary(doc);
  const text = DK.ops.docText(doc);
  const isId = /\b(ringkasan|jumlah|kata|struktur|daftar|cari|ganti|tambah|berapa|paragraf|dokumen|ini)\b/.test(lower);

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
  if (mode === 'provider') {
    const env = await callProvider({ message, history, doc, fetchImpl: opts.fetchImpl });
    reply = env.reply;
    actions = env.actions;
  } else {
    const local = localIntent(doc, message);
    reply = local.reply;
    actions = local.actions;
  }

  // Validate BEFORE applying (unknown op => nothing is applied, nothing saved).
  validateActions(actions);
  const actionsApplied = applyActions(doc, actions);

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
  ALLOWED_OPS,
  AUTHOR,
};
