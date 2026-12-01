/*
 * DockAnything — goal loop (Fase 1, ticket #3): `dock goal "<tujuan>"`.
 *
 *   generate → verify → fix → verify, until PASS or an iteration limit,
 *   then a final report naming every remaining placeholder and every
 *   decision a human must make. No hidden guesses.
 *
 * Seams (deep module, small interface):
 *   - runGoal({ goal, out, maxIterations, brain, fetchImpl, now, onLog })
 *     is the only entry point the CLI uses. Everything else is behind it.
 *   - `goal` travels BOTH ways (GLOSSARY.md gap, settled here):
 *       * as a field inside the block Spec ({ goal, title, blocks }) — the
 *         document's own description, so the intent that produced it is
 *         recorded with it and preserved by BLOCKS.build as `doc.goal`;
 *       * as a parameter at the call site (`dock goal "<tujuan>"`,
 *         runGoal({ goal })). Renders ignore it: a goal is metadata
 *         about intent, not content (ADR 0001).
 *   - Verify is the gate (ADR 0002): lib/verify.js — verifyFile on the
 *     written .docx — is the single source of truth. The loop never
 *     invents its own verdict.
 *
 * Brains (the loop's reasoning; the "fix" step):
 *   - local (deterministic, no network, no key): the generator builds a
 *     spec from a known template + slots parsed out of the goal
 *     (kind, client, due days, topic); the fixer fills placeholders
 *     whose value the goal supplies. It never guesses a value it does
 *     not have — an unfillable placeholder stays, is reported, and the
 *     loop stops early with 'no-fix' instead of spinning.
 *   - provider (server/chat.js handleChat, mode 'provider'): used for
 *     fix iterations only, and only when a provider is configured
 *     (DOCK_AI_API_KEY). The provider speaks actions, so a fix that
 *     does not fully pass chat's verify-before-save returns no new
 *     spec and counts as "no usable fix". Tracked changes from the
 *     provider are accepted before the spec is rebuilt, because the
 *     verify gate reads raw text and a replaced `___` must not survive
 *     in a w:del run. The provider never builds a document from
 *     scratch in Fase 1: the chat action envelope has no set-cell-text
 *     op, so a provider cannot build a verifiable table through it.
 *   - no brain at all (unknown goal kind + no provider): the loop
 *     stops with NoBrainError and a clear message instead of faking
 *     progress. No file is written.
 *
 * Iteration limit: DEFAULT_MAX_ITERATIONS = 3 — one generate + up to two
 * fix turns (the ticket's loop shape is generate → verify → fix → verify,
 * so three attempts allow two full fix cycles). It is a safety bound, not
 * a target: the loop stops early on PASS and on 'no-fix'. Override with
 * --max-iterations (clamped to 1..10).
 *
 * Zero runtime dependencies; core engine untouched.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const BLOCKS = require(path.join(__dirname, '..', 'server', 'blocks.js'));
const TEMPLATES = require(path.join(__dirname, '..', 'server', 'templates.js'));
const VERIFY = require(path.join(__dirname, '..', 'lib', 'verify.js'));
const CHAT = require(path.join(__dirname, '..', 'server', 'chat.js'));

const DEFAULT_MAX_ITERATIONS = 3;
const HARD_MAX_ITERATIONS = 10;
const DEFAULT_DUE_DAYS = 14;
const PLACEHOLDER_RE = /_{3,}/g;

const KNOWN_KINDS = ['invoice', 'kontrak', 'surat', 'laporan', 'cv', 'proposal', 'notulen', 'sop'];
const KIND_LABELS = {
  invoice: 'faktur', kontrak: 'kontrak', surat: 'surat', laporan: 'laporan',
  cv: 'cv', proposal: 'proposal', notulen: 'notulen', sop: 'sop',
};

const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

function formatIdDate(d) {
  return `${d.getDate()} ${MONTHS_ID[d.getMonth()]} ${d.getFullYear()}`;
}

function addDays(d, n) {
  return new Date(d.getTime() + n * 86400000);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function invoiceNumber(d) {
  return `INV/${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
}

/** No brain available: unknown goal kind and no provider configured. */
class NoBrainError extends Error {
  constructor(goal) {
    const provider = CHAT.getCapabilities().mode === 'provider';
    const known = KNOWN_KINDS.map((k) => KIND_LABELS[k]).join(', ');
    super(provider
      ? `goal tidak dapat dibuat: tujuan tidak cocok dengan template lokal yang dikenal (${known}), dan provider belum bisa membangun dokumen lengkap lewat chat di Fase 1 (provider hanya memperbaiki, bukan membangun dari nol).`
      : `goal tidak dapat dibuat: tidak ada model/provider (atur DOCK_AI_API_KEY untuk memakai AI) dan tujuan tidak cocok dengan template lokal yang dikenal (${known}). Coba tujuan seperti "buatkan faktur untuk PT Senja, jatuh tempo 14 hari".`);
    this.name = 'NoBrainError';
    this.code = 'NO_BRAIN';
    this.goal = goal;
  }
}

/* ------------------------------------------------------------------ */
/* goal parsing — deterministic slots out of plain language            */
/* ------------------------------------------------------------------ */

const KIND_PATTERNS = [
  { kind: 'invoice', re: /\b(faktur|invoice|tagihan)\b/i },
  { kind: 'kontrak', re: /\b(kontrak|perjanjian|contract|agreement)\b/i },
  { kind: 'surat', re: /\b(surat|letter)\b/i },
  { kind: 'laporan', re: /\b(laporan|report)\b/i },
  { kind: 'cv', re: /\b(cv|resume|daftar riwayat hidup)\b/i },
  { kind: 'proposal', re: /\b(proposal)\b/i },
  { kind: 'notulen', re: /\b(notulen|notula|risalah|minutes)\b/i },
  { kind: 'sop', re: /\b(sop|prosedur|standar operasional)\b/i },
];

// A company name: legal form + up to 3 capitalised words. Stops at
// punctuation and at lowercase words, so "PT Senja, jatuh tempo 14 hari"
// yields exactly "PT Senja". Lowercase particles ("dan", "di") are not
// captured — a known Fase 1 limit, documented, never guessed around.
const COMPANY_RE = /\b((?:PT|CV|UD)\s+[A-ZÀ-Ý][\w&.'-]*(?:\s+[A-ZÀ-Ý][\w&.'-]*){0,2})/;
const NAME_AFTER_RE = /(?:untuk|kepada|dengan|klien|client)\s+([A-ZÀ-Ý][\w.'-]*(?:\s+[A-ZÀ-Ý][\w.'-]*){0,1})/;
const DUE_RE = /(?:jatuh\s+tempo|tempo|due)\s+(?:in\s+|dalam\s+)?(\d+)\s*(?:hari|days?)/i;
const TOPIC_RE = /tentang\s+([^,.;]+)/i;

/**
 * Parse a goal string into { goal, kind, slots }.
 * slots: { client?, dueDays?, topic? }. Returns null when the goal
 * matches no known document kind — the caller must not fake it.
 */
function parseGoal(goal) {
  const text = String(goal || '').trim();
  if (!text) return null;
  const hit = KIND_PATTERNS.find((k) => k.re.test(text));
  if (!hit) return null;
  const slots = {};
  const company = COMPANY_RE.exec(text);
  if (company) slots.client = company[1].replace(/\s+/g, ' ').trim();
  else {
    const name = NAME_AFTER_RE.exec(text);
    if (name) slots.client = name[1].replace(/\s+/g, ' ').trim();
  }
  const due = DUE_RE.exec(text);
  if (due) slots.dueDays = Number(due[1]);
  const topic = TOPIC_RE.exec(text);
  if (topic && topic[1].trim()) slots.topic = topic[1].trim();
  return { goal: text, kind: hit.kind, slots };
}

/* ------------------------------------------------------------------ */
/* generation — known template + slots from the goal                   */
/* ------------------------------------------------------------------ */

/**
 * Build the first spec for a parsed goal. Returns { spec, assumptions }:
 * assumptions name every value the generator supplied from a default
 * instead of from the goal, so nothing is silently guessed.
 */
function buildGoalSpec(parsed, now) {
  const { kind, slots, goal } = parsed;
  const issue = now instanceof Date ? now : new Date(now);
  const dueDays = slots.dueDays || (kind === 'invoice' ? DEFAULT_DUE_DAYS : null);
  const opts = {};
  const assumptions = [];
  if (slots.client) opts.client = slots.client;
  if (slots.topic) opts.topic = slots.topic;
  if (kind === 'invoice') {
    opts.date = formatIdDate(issue);
    opts.number = invoiceNumber(issue);
    if (dueDays) opts.dueDate = formatIdDate(addDays(issue, dueDays));
    assumptions.push(`Nomor faktur ${opts.number} diturunkan dari tanggal terbit, bukan nomor urut.`);
    if (!slots.dueDays) {
      assumptions.push(`Jatuh tempo tidak disebut dalam tujuan; dipakai ${DEFAULT_DUE_DAYS} hari dari tanggal terbit (default).`);
    }
    assumptions.push('Rincian item dan harga memakai nilai default template (Desain dokumen, Implementasi editor, Integrasi MCP); tujuan tidak menyebut item atau harga.');
  }
  if (kind === 'kontrak') {
    if (slots.client) opts.party2 = slots.client;
    assumptions.push('Alamat berkedudukan PIHAK KEDUA dibiarkan kosong (___); tujuan tidak menyebut alamat.');
  }
  if (kind === 'surat' && slots.client) opts.name = slots.client;
  const spec = TEMPLATES.get(kind, opts);
  spec.goal = goal;
  return { spec, assumptions };
}

function describeGeneration(parsed, now) {
  const changes = [{ what: `template ${KIND_LABELS[parsed.kind]}`, why: 'jenis dokumen dikenali dari tujuan' }];
  if (parsed.slots.client) changes.push({ what: `klien ${parsed.slots.client}`, why: 'disebut dalam tujuan' });
  if (parsed.kind === 'invoice') {
    const dueDays = parsed.slots.dueDays || DEFAULT_DUE_DAYS;
    changes.push({ what: `tanggal terbit ${formatIdDate(now)}`, why: 'tanggal hari ini' });
    changes.push({
      what: `jatuh tempo ${formatIdDate(addDays(now, dueDays))} (${dueDays} hari)`,
      why: parsed.slots.dueDays ? 'disebut dalam tujuan' : 'default 14 hari (tujuan tidak menyebut)',
    });
  }
  if (parsed.slots.topic) changes.push({ what: `topik ${parsed.slots.topic}`, why: 'disebut dalam tujuan' });
  return changes;
}

/* ------------------------------------------------------------------ */
/* local fixer — deterministic, fills only what the goal supplies      */
/* ------------------------------------------------------------------ */

// Which placeholder contexts the goal can fill, and from which slot.
// Anything else (address, NIK, ...) has no slot and is left alone.
function valueForPlaceholder(before, ctx) {
  const tail = before.trimEnd();
  if (ctx.client && /(untuk|kepada|klien|client|pihak kedua|nama)\s*:\s*$/i.test(tail)) {
    return { value: ctx.client, why: 'nilai dari tujuan (klien)' };
  }
  if (ctx.due && /jatuh tempo\s*:\s*$/i.test(tail)) {
    return { value: ctx.due, why: 'nilai dari tujuan (jatuh tempo)' };
  }
  if (ctx.issue && /tanggal\s*:\s*$/i.test(tail)) {
    return { value: ctx.issue, why: 'nilai dari tujuan (tanggal terbit)' };
  }
  return null;
}

function labelBefore(before) {
  const m = before.match(/([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ ]{0,30}:)\s*$/);
  return m ? m[1] : 'field';
}

function localFix({ spec, parsed, now }) {
  const issue = now instanceof Date ? now : new Date(now);
  const dueDays = parsed.slots.dueDays || (parsed.kind === 'invoice' ? DEFAULT_DUE_DAYS : null);
  const ctx = {
    client: parsed.slots.client || null,
    issue: formatIdDate(issue),
    due: dueDays ? formatIdDate(addDays(issue, dueDays)) : null,
  };
  const changes = [];
  const next = JSON.parse(JSON.stringify(spec));
  const fillText = (s) => {
    if (typeof s !== 'string' || !s.includes('_')) return s;
    return s.replace(PLACEHOLDER_RE, (m, offset, str) => {
      const before = str.slice(0, offset);
      const hit = valueForPlaceholder(before, ctx);
      if (!hit) return m;
      changes.push({
        what: `"${labelBefore(before)} ___" → "${labelBefore(before)} ${hit.value}"`,
        why: hit.why,
      });
      return hit.value;
    });
  };
  for (const b of next.blocks || []) {
    if (typeof b.text === 'string') b.text = fillText(b.text);
    if (Array.isArray(b.items)) b.items = b.items.map((it) => (typeof it === 'string' ? fillText(it) : it));
    if (b.type === 'table') {
      if (Array.isArray(b.header)) b.header = b.header.map(fillText);
      if (Array.isArray(b.rows)) b.rows = b.rows.map((row) => row.map(fillText));
    }
  }
  if (!changes.length) return null;
  next.goal = spec.goal;
  return { spec: next, changes, brain: 'local' };
}

/* ------------------------------------------------------------------ */
/* provider fixer — the chat provider path (server/chat.js)            */
/* ------------------------------------------------------------------ */

function describeAction(a) {
  if (!a || typeof a !== 'object') return 'aksi provider';
  if (a.op === 'replace') return `"${a.find}" → "${a.replace}" (${a.replacements || 0}x)`;
  if (a.op === 'insert_paragraph') return `tambah paragraf: "${String(a.text || '').slice(0, 80)}"`;
  if (a.op === 'insert_table') return `tambah tabel ${a.rows || '?'} baris`;
  return a.op;
}

async function providerFix({ goal, spec, failures, fetchImpl }) {
  const lines = [
    `Goal: ${goal}`,
    'Verify gagal — perbaiki dokumen ini agar lolos verifikasi.',
    ...(failures || []).map((f) => `- ${f.name}${f.detail ? ': ' + f.detail : ''}`),
    'Jangan menebak nilai yang tidak kamu ketahui; biarkan sebagai ___ bila tidak ada nilainya.',
  ];
  const r = await CHAT.handleChat({ spec, message: lines.join('\n'), mode: 'provider', fetchImpl });
  // Chat's verify-before-save: a fix that still fails verify returns no
  // new spec — that counts as "no usable fix", not as progress.
  if (!r.ok || !r.docx_base64) return null;
  const changes = (r.actions_applied || []).map((a) => ({
    what: describeAction(a), why: 'perbaikan dari provider (chat)',
  }));
  if (!changes.length) return null;
  // Accept the chat's own tracked changes before rebuilding the spec:
  // the verify gate reads raw text, and a replaced `___` still sits in
  // a w:del run until accepted.
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(Buffer.from(r.docx_base64, 'base64')));
  BLOCKS.DK.ops.acceptChanges(doc);
  const next = CHAT.docToSpec(doc);
  next.goal = goal;
  return { spec: next, changes, brain: 'provider' };
}

/* ------------------------------------------------------------------ */
/* report helpers — placeholders and empty cells in the final doc      */
/* ------------------------------------------------------------------ */

function decisionForPlaceholder(text, offset) {
  const before = text.slice(0, offset);
  if (/berkedudukan di\s*$/i.test(before.trimEnd())) {
    return 'Isi alamat berkedudukan PIHAK KEDUA — tidak disebut dalam tujuan.';
  }
  if (/nama\s*:\s*$/i.test(before.trimEnd())) return 'Isi nama — tidak disebut dalam tujuan.';
  if (/nik\s*:\s*$/i.test(before.trimEnd())) return 'Isi NIK — tidak disebut dalam tujuan.';
  if (/alamat\s*:\s*$/i.test(before.trimEnd())) return 'Isi alamat — tidak disebut dalam tujuan.';
  return `Isi "${before.trim().slice(-60)}" — nilai belum diketahui dari tujuan.`;
}

function findPlaceholders(doc) {
  const out = [];
  for (const { block } of BLOCKS.DK.ops.allParagraphs(doc)) {
    const text = BLOCKS.DK.ops.paragraphText(block);
    PLACEHOLDER_RE.lastIndex = 0;
    let m;
    while ((m = PLACEHOLDER_RE.exec(text)) !== null) {
      out.push({ text: m[0], context: text.trim(), decision: decisionForPlaceholder(text, m.index) });
    }
  }
  return out;
}

function findEmptyCells(doc) {
  const out = [];
  (doc.blocks || []).forEach((b, bi) => {
    if (b.type !== 'table') return;
    (b.rows || []).forEach((row, ri) => {
      row.forEach((cell, ci) => {
        const txt = (cell.blocks || []).map((pb) => BLOCKS.DK.ops.paragraphText(pb)).join('').trim();
        if (!txt) out.push({ table: bi + 1, row: ri + 1, col: ci + 1 });
      });
    });
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* the loop                                                            */
/* ------------------------------------------------------------------ */

function clampIterations(v, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(HARD_MAX_ITERATIONS, Math.max(1, Math.floor(n)));
}

function defaultOutName(kind, now) {
  return `${kind}-${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}.docx`;
}

function failedNames(verify) {
  return (verify.checks || []).filter((c) => !c.ok).map((c) => ({ name: c.name, detail: c.detail || '' }));
}

/**
 * Run the goal loop. Returns the final report:
 *   { ok, goal, kind, file, bytes, attempts, maxIterations, stopped,
 *     iterations: [{ n, action, brain, changes: [{what, why}],
 *                    verify: { ok, failed: [{name, detail}] } }],
 *     verify: { ok, checks }, placeholders: [{ text, context, decision }],
 *     decisions, assumptions, spec }
 * stopped: 'pass' | 'limit' | 'no-fix'.
 * Throws NoBrainError when the goal cannot be generated at all.
 */
async function runGoal(opts) {
  const o = opts || {};
  if (!o.goal || !String(o.goal).trim()) throw new Error('goal is required: dock goal "<tujuan>"');
  const goal = String(o.goal).trim();
  const now = o.now instanceof Date ? o.now : (o.now ? new Date(o.now) : new Date());
  const maxIterations = clampIterations(o.maxIterations, DEFAULT_MAX_ITERATIONS);
  const onLog = typeof o.onLog === 'function' ? o.onLog : () => {};

  const parsed = parseGoal(goal);
  if (!parsed) throw new NoBrainError(goal);

  const out = path.resolve(o.out || defaultOutName(parsed.kind, now));
  const providerConfigured = CHAT.getCapabilities().mode === 'provider';
  const brain = typeof o.brain === 'function'
    ? o.brain
    : (providerConfigured
      ? (args) => providerFix({ ...args, fetchImpl: o.fetchImpl })
      : (args) => localFix(args));
  const brainName = typeof o.brain === 'function' ? 'custom' : (providerConfigured ? 'provider' : 'local');

  const { spec: firstSpec, assumptions } = buildGoalSpec(parsed, now);
  const decisions = [];
  if (parsed.kind === 'invoice') {
    decisions.push('Konfirmasi rincian item dan total sebelum mengirim (nilai default template).');
  }

  onLog(`goal: ${JSON.stringify(goal)}`);
  onLog(`kind: ${KIND_LABELS[parsed.kind]} · out: ${path.relative(process.cwd(), out)} · batas iterasi: ${maxIterations}`);

  let spec = firstSpec;
  let verify = null;
  let stopped = null;
  const iterations = [];

  for (let n = 1; n <= maxIterations; n++) {
    const isFirst = n === 1;
    let changes;
    let brainLabel = 'local';
    if (isFirst) {
      changes = describeGeneration(parsed, now);
    } else {
      const failures = failedNames(verify);
      const fixed = await brain({ goal, spec, failures, attempt: n, parsed, now });
      if (!fixed || !fixed.spec || !Array.isArray(fixed.changes) || !fixed.changes.length) {
        iterations.push({
          n, action: 'fix', brain: brainName, changes: [],
          verify: { ok: verify.ok, failed: failures },
        });
        onLog(`[${n}/${maxIterations}] fix (${brainName}) — tidak ada perbaikan yang bisa dilakukan`);
        onLog(`  verify: FAIL — ${verify.checks.length} checks — ${failures.map((f) => f.name).join(', ')}`);
        onLog(`loop berhenti: tidak ada perbaikan lagi (percobaan ${n})`);
        stopped = 'no-fix';
        break;
      }
      spec = fixed.spec;
      spec.goal = goal;
      changes = fixed.changes;
      brainLabel = fixed.brain || brainName;
    }

    const doc = BLOCKS.build(spec);
    const bytes = await BLOCKS.toDocx(doc);
    fs.writeFileSync(out, Buffer.from(bytes));
    verify = await VERIFY.verifyFile(out);
    const failed = failedNames(verify);
    iterations.push({
      n, action: isFirst ? 'generate' : 'fix', brain: brainLabel, changes,
      verify: { ok: verify.ok, failed },
    });
    onLog(`[${n}/${maxIterations}] ${isFirst ? 'generate' : 'fix'} (${brainLabel}) — ${changes.map((c) => c.what).join('; ')}`);
    onLog(`  verify: ${verify.ok ? 'PASS' : 'FAIL'} — ${verify.checks.length} checks${failed.length ? ' — ' + failed.map((f) => f.name).join(', ') : ''}`);
    if (verify.ok) { stopped = 'pass'; break; }
    if (n === maxIterations) {
      stopped = 'limit';
      onLog(`loop berhenti: batas iterasi tercapai (${maxIterations} dari ${maxIterations})`);
    }
  }

  const finalDoc = BLOCKS.build(spec);
  const placeholders = findPlaceholders(finalDoc);
  const emptyCells = findEmptyCells(finalDoc);
  const allDecisions = [...decisions];
  for (const p of placeholders) allDecisions.push(p.decision);
  for (const e of emptyCells) {
    allDecisions.push(`Isi sel kosong di tabel ${e.table} (baris ${e.row}, kolom ${e.col}) — tidak ada nilai dari tujuan.`);
  }

  return {
    ok: verify ? verify.ok : false,
    goal,
    kind: parsed.kind,
    file: out,
    bytes: fs.existsSync(out) ? fs.statSync(out).size : 0,
    attempts: iterations.length,
    maxIterations,
    stopped,
    iterations,
    verify: verify ? { ok: verify.ok, checks: verify.checks } : { ok: false, checks: [] },
    placeholders,
    decisions: [...new Set(allDecisions)],
    assumptions,
    spec,
  };
}

module.exports = {
  runGoal,
  parseGoal,
  buildGoalSpec,
  localFix,
  providerFix,
  NoBrainError,
  DEFAULT_MAX_ITERATIONS,
  HARD_MAX_ITERATIONS,
  KNOWN_KINDS,
  KIND_LABELS,
};
