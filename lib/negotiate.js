/*
 * DockAnything — multi-agent contract negotiation within human bounds
 * (Fase 4, ticket #9): two agents (one per party) redline a contract
 * draft toward the middle inside explicit human-set bounds.
 *
 *   runNegotiation({ draftA, draftB, bounds, out, maxRounds,
 *                    agents, fetchImpl, onLog })
 *     -> report { ok, status, agreed, rounds, verify, ... }
 *
 * Bounds language (settles the GLOSSARY.md gap "the negotiation policy
 * language", Fase 4):
 *   { "ranges": { "price": {"min": 8000000, "max": 16000000},
 *                 "deadlineDays": {"min": 7, "max": 30},
 *                 "durationMonths": {"min": 6, "max": 36},
 *                 "penaltyPercent": {"min": 1, "max": 5} },
 *     "immutable": ["Pasal 5: Kerahasiaan ..."],
 *     "maxRounds": 6 }
 *   - `ranges` names the negotiable terms and their hard limits. A term
 *     the two drafts share but bounds do not cover is unbounded, so the
 *     negotiation refuses to start instead of guessing a limit.
 *   - `immutable` lists clause text that must survive verbatim in both
 *     drafts and is never touched by any proposal.
 *   - `maxRounds` caps the exchange (default 6, hard cap 20).
 *
 * How the exchange works (honest, explainable, no faked results):
 *   - Negotiable terms are labelled numbers read out of the drafts
 *     (price, deadline in days, duration in months, penalty in %) — the
 *     two drafts must state the same terms, or the run refuses.
 *   - Each turn, an agent proposes new values for the terms, moving
 *     halfway toward the midpoint of the two opening positions. The
 *     midpoint is the "titik tengah" both sides concede toward.
 *   - Every proposal is validated BEFORE it is applied: unknown term,
 *     non-number, or a value outside its bounds is rejected, recorded
 *     in the turn log, and never reaches the document. An agent that
 *     only ever proposes outside the bounds can never produce an agreed
 *     draft — the run ends in no-agreement instead.
 *   - Proposals are exchanged as values in the turn log, not as tracked
 *     changes piled onto the document: engine replace skips tracked
 *     runs, so a chain of tracked redlines on the same span could not
 *     be re-found on the next turn. The .docx carries exactly one clean
 *     tracked change per changed term (draft A value -> agreed value),
 *     which is what the human reviews with `dock review`.
 *   - Nothing is agreed without the human: the output file only ever
 *     holds the proposal as tracked changes. `dock review accept`
 *     applies it, `dock review reject` restores draft A.
 *
 * Brains (the agents' reasoning):
 *   - local (deterministic, no network, no key): the halfway-to-midpoint
 *     rule above. Used when no provider is configured.
 *   - provider (server/chat.js handleChat, mode 'provider'): the agent
 *     asks the configured provider for tracked replace actions on the
 *     current spans; the actions are mapped back to term values and run
 *     through the same validator as every other proposal. A provider
 *     turn that errors, returns nothing usable, or proposes outside the
 *     bounds falls back to the local rule for that turn — recorded in
 *     the log as fallback, never silently.
 *   - custom (agents: {a, b} functions, for tests): a function returning
 *     { proposals: [{term, value, reason}] }. Its proposals go through
 *     the same validator; a rogue agent is how the bound-violation
 *     negative test works.
 *
 * Verify is the gate (ADR 0002): the agreed draft is verified after it
 * is written. An agreed draft that fails verify is reported as
 * 'verify-failed', not as agreed — the human sees the failing checks.
 *
 * Zero runtime dependencies; core engine untouched.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const VERIFY = require(path.join(__dirname, '..', 'lib', 'verify.js'));
const CHAT = require(path.join(__dirname, '..', 'server', 'chat.js'));

// Load the browser-style engine into this process (same pattern as lib/verify.js).
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  // eslint-disable-next-line no-new-func
  new Function(fs.readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

const AUTHOR = 'dock-negotiate';
const DEFAULT_MAX_ROUNDS = 6;
const HARD_MAX_ROUNDS = 20;

/** Refusal to start (or to continue): no bounds, unbounded term, ... */
class NegotiationRefusedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NegotiationRefusedError';
    this.code = 'NEGOTIATION_REFUSED';
  }
}

/* ------------------------------------------------------------------ */
/* negotiable terms                                                    */
/* ------------------------------------------------------------------ */

// Each term is a labelled number in the draft text. `re` captures the
// whole labelled span; the number group inside it is the value. `prefix`
// and `suffix` are whatever surrounds the number in the span, so a
// proposal rebuilds the span in the draft's own wording.
const TERMS = {
  price: {
    label: 'Harga', unit: 'Rp',
    re: /(harga|nilai kontrak|total kontrak)\s*:\s*(Rp\s*)?([\d][\d.,]*)/i, numGroup: 3,
    round: (v) => Math.round(v / 1000) * 1000,
    format: (v) => String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '.'),
    tolerance: (mid) => Math.max(1000, Math.round(mid * 0.005)),
  },
  deadlineDays: {
    label: 'Jatuh tempo', unit: 'hari',
    re: /(jatuh tempo|tenggat|batas waktu)\s*:\s*(\d+)\s*hari/i, numGroup: 2,
    round: (v) => Math.round(v),
    format: (v) => String(Math.round(v)),
    tolerance: () => 1,
  },
  durationMonths: {
    label: 'Jangka waktu', unit: 'bulan',
    re: /(jangka waktu|durasi|masa berlaku)\s*:\s*(\d+)\s*bulan/i, numGroup: 2,
    round: (v) => Math.round(v),
    format: (v) => String(Math.round(v)),
    tolerance: () => 1,
  },
  penaltyPercent: {
    label: 'Denda', unit: '%',
    re: /(denda|penalty)\s*:\s*(\d+(?:[.,]\d+)?)\s*%/i, numGroup: 2,
    round: (v) => Math.round(v * 2) / 2,
    format: (v) => String(Math.round(v * 2) / 2),
    tolerance: () => 0.5,
  },
};

const TERM_KEYS = Object.keys(TERMS);

function fmtValue(key, v) {
  const def = TERMS[key];
  if (key === 'price') return 'Rp ' + def.format(v);
  if (key === 'penaltyPercent') return `${def.format(v)}%`;
  return `${def.format(v)} ${def.unit}`;
}

function fmtRange(key, range) {
  return `${fmtValue(key, range.min)}–${fmtValue(key, range.max)}`;
}

/** Text of a paragraph as it reads once tracked changes are accepted. */
function effParaText(p) {
  return (p.runs || []).filter((r) => !r.delAuthor).map((r) => r.text || '').join('');
}

/** Parse the value out of a term regex match. */
function parseValue(key, m) {
  const raw = m[TERMS[key].numGroup];
  if (raw == null) return null;
  if (key === 'deadlineDays' || key === 'durationMonths') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  return VERIFY.parseNumber(raw);
}

/**
 * Read the negotiable terms out of a parsed doc: first labelled span per
 * term. Returns { key: { key, value, matchText, prefix, suffix, blockId } }.
 */
function extractTerms(doc) {
  const found = {};
  for (const { block } of DK.ops.allParagraphs(doc)) {
    const text = effParaText(block);
    if (!text.trim()) continue;
    for (const key of TERM_KEYS) {
      if (found[key]) continue;
      const m = TERMS[key].re.exec(text);
      if (!m) continue;
      const value = parseValue(key, m);
      if (value == null) continue;
      const numText = m[TERMS[key].numGroup];
      const numStart = m[0].indexOf(numText);
      found[key] = {
        key,
        value,
        matchText: m[0],
        prefix: m[0].slice(0, numStart),
        suffix: m[0].slice(numStart + numText.length),
        blockId: block.id,
      };
    }
    if (Object.keys(found).length === TERM_KEYS.length) break;
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* bounds                                                              */
/* ------------------------------------------------------------------ */

/**
 * Validate a bounds object (already parsed from JSON). Throws
 * NegotiationRefusedError with a clear message on anything missing or
 * malformed — an unbounded negotiation must never start by accident.
 * Returns the normalised bounds { ranges, immutable, maxRounds|null }.
 */
function parseBounds(input) {
  const refuse = (why) => { throw new NegotiationRefusedError(`negosiasi ditolak: ${why}`); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    refuse('tidak ada batas (bounds) — negosiasi tidak boleh jalan tanpa batas yang eksplisit. ' +
      'Beri --bounds <bounds.json> dengan rentang untuk setiap istilah yang dinegosiasikan.');
  }
  const ranges = input.ranges;
  if (!ranges || typeof ranges !== 'object' || Array.isArray(ranges) || !Object.keys(ranges).length) {
    refuse('bounds harus menyebutkan sedikitnya satu rentang (ranges) — contoh: ' +
      '{"ranges": {"price": {"min": 8000000, "max": 16000000}}}');
  }
  const out = { ranges: {}, immutable: [], maxRounds: null };
  for (const [key, range] of Object.entries(ranges)) {
    const def = TERMS[key];
    if (!def) {
      refuse(`istilah tidak dikenal dalam bounds: "${key}" — istilah yang dikenal: ${TERM_KEYS.join(', ')}`);
    }
    if (!range || typeof range !== 'object' || Array.isArray(range)) {
      refuse(`rentang "${key}" harus berupa {"min": ..., "max": ...}`);
    }
    const { min, max } = range;
    if (typeof min !== 'number' || !Number.isFinite(min)
      || typeof max !== 'number' || !Number.isFinite(max)) {
      refuse(`rentang "${def.label}" harus berupa angka: min=${min} max=${max}`);
    }
    if (min > max) refuse(`rentang "${def.label}" terbalik: min ${fmtValue(key, min)} > max ${fmtValue(key, max)}`);
    out.ranges[key] = { min, max };
  }
  if (input.immutable !== undefined) {
    if (!Array.isArray(input.immutable)
      || input.immutable.some((s) => typeof s !== 'string' || !s.trim())) {
      refuse('immutable harus berupa daftar string tak-kosong (teks klausul yang tidak boleh diubah)');
    }
    out.immutable = [...input.immutable];
  }
  if (input.maxRounds !== undefined && input.maxRounds !== null) {
    const n = input.maxRounds;
    if (!Number.isInteger(n) || n < 1 || n > HARD_MAX_ROUNDS) {
      refuse(`maxRounds harus bilangan bulat 1–${HARD_MAX_ROUNDS}, dapat: ${n}`);
    }
    out.maxRounds = n;
  }
  return out;
}

function clampRounds(v, fallback) {
  if (v === undefined || v === null) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  if (!Number.isInteger(n) || n < 1 || n > HARD_MAX_ROUNDS) {
    throw new NegotiationRefusedError(
      `negosiasi ditolak: --max-rounds harus bilangan bulat 1–${HARD_MAX_ROUNDS}, dapat: ${v}`);
  }
  return n;
}

/* ------------------------------------------------------------------ */
/* opening validation — the hard gate before any turn runs             */
/* ------------------------------------------------------------------ */

function validateOpening(termsA, termsB, bounds, textA, textB) {
  const refuse = (why) => { throw new NegotiationRefusedError(`negosiasi ditolak: ${why}`); };
  const keysA = Object.keys(termsA);
  const keysB = Object.keys(termsB);
  const shared = keysA.filter((k) => keysB.includes(k));
  for (const k of [...keysA, ...keysB]) {
    if (!shared.includes(k)) {
      const side = keysA.includes(k) ? 'draf A' : 'draf B';
      refuse(`istilah "${TERMS[k].label}" hanya disebut di ${side} — kedua draf harus menyebut ` +
        `istilah yang sama agar bisa dinegosiasikan`);
    }
  }
  if (!shared.length) {
    refuse('tidak ada istilah yang bisa dinegosiasikan — kedua draf harus sama-sama menyebut ' +
      `harga, jatuh tempo, jangka waktu, atau denda (istilah yang dikenal: ${TERM_KEYS.join(', ')})`);
  }
  for (const k of shared) {
    if (!bounds.ranges[k]) {
      refuse(`istilah "${TERMS[k].label}" tidak punya batas — beri rentang "${k}" di bounds ` +
        `agar negosiasi atas istilah itu tidak berjalan tanpa batas`);
    }
    const { min, max } = bounds.ranges[k];
    if (termsA[k].value < min || termsA[k].value > max) {
      refuse(`draf A membuka ${TERMS[k].label} ${fmtValue(k, termsA[k].value)} di luar batas ` +
        `(${fmtRange(k, bounds.ranges[k])})`);
    }
    if (termsB[k].value < min || termsB[k].value > max) {
      refuse(`draf B membuka ${TERMS[k].label} ${fmtValue(k, termsB[k].value)} di luar batas ` +
        `(${fmtRange(k, bounds.ranges[k])})`);
    }
  }
  for (const frag of bounds.immutable) {
    if (!textA.includes(frag)) refuse(`klausul yang tidak boleh diubah tidak ditemukan di draf A: "${frag}"`);
    if (!textB.includes(frag)) refuse(`klausul yang tidak boleh diubah tidak ditemukan di draf B: "${frag}"`);
    for (const k of shared) {
      if (frag.includes(termsA[k].matchText) || frag.includes(termsB[k].matchText)) {
        refuse(`istilah "${TERMS[k].label}" berada di dalam klausul yang tidak boleh diubah ("${frag}")`);
      }
    }
  }
  return shared.map((k) => ({
    key: k,
    label: TERMS[k].label,
    unit: TERMS[k].unit,
    openingA: termsA[k].value,
    openingB: termsB[k].value,
    midpoint: (termsA[k].value + termsB[k].value) / 2,
  }));
}

/* ------------------------------------------------------------------ */
/* proposal validation — the gate every brain's output passes through  */
/* ------------------------------------------------------------------ */

function validateProposals(proposals, state) {
  const accepted = [];
  const rejected = [];
  const held = [];
  const seen = new Set();
  for (const p of Array.isArray(proposals) ? proposals : []) {
    const term = p && typeof p.term === 'string' ? p.term : null;
    const value = p ? p.value : undefined;
    const reject = (reason) => rejected.push({ term, value: value ?? null, reason });
    if (!term || typeof p !== 'object') { reject('usulan tidak berbentuk {term, value}'); continue; }
    if (!TERMS[term]) { reject(`istilah tidak dikenal: "${term}"`); continue; }
    if (!state.negotiated.some((t) => t.key === term)) {
      reject(`istilah "${TERMS[term].label}" tidak dinegosiasikan dalam run ini`); continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      reject(`nilai "${TERMS[term].label}" bukan angka: ${value}`); continue;
    }
    if (seen.has(term)) { reject(`istilah "${TERMS[term].label}" diusulkan dua kali dalam satu giliran`); continue; }
    seen.add(term);
    const range = state.bounds.ranges[term];
    if (value < range.min || value > range.max) {
      reject(`"${TERMS[term].label}" ${fmtValue(term, value)} di luar batas (${fmtRange(term, range)})`);
      continue;
    }
    if (value === state.current[term]) {
      held.push({ term, value, reason: 'sudah di nilai itu — tidak bergerak' });
      continue;
    }
    accepted.push({ term, from: state.current[term], to: value, reason: p.reason || '' });
  }
  return { accepted, rejected, held };
}

/* ------------------------------------------------------------------ */
/* brains                                                              */
/* ------------------------------------------------------------------ */

/**
 * Local brain (deterministic): move each term halfway toward the
 * midpoint of the two opening positions. No network, no key, no guessing
 * — the rule is the same every run.
 */
function localAgent(ctx) {
  const proposals = [];
  for (const t of ctx.terms) {
    const cur = ctx.current[t.key];
    const mid = ctx.midpoint[t.key];
    if (cur === mid) continue;
    let next = TERMS[t.key].round(cur + (mid - cur) / 2);
    const range = ctx.bounds.ranges[t.key];
    next = Math.min(range.max, Math.max(range.min, next));
    if (next === cur) continue; // rounding stall — hold instead of spinning
    proposals.push({
      term: t.key,
      value: next,
      reason: `mendekati titik tengah ${fmtValue(t.key, mid)} (setengah selisih tersisa)`,
    });
  }
  return { proposals, rejected: [], brain: 'local' };
}

const PROVIDER_SYSTEM_NOTE = [
  'You are one party\'s negotiating agent for a contract draft.',
  'Propose redlines ONLY as tracked replace actions on the exact labelled spans given below.',
  'Move each value toward the midpoint of the two opening positions — never past it, never outside the bounds.',
  'Never touch any other text, especially the immutable clauses.',
  'If a value is already at the midpoint, leave it alone (no action for it).',
].join('\n');

function providerPrompt(ctx) {
  const lines = [PROVIDER_SYSTEM_NOTE, ''];
  lines.push(`You are agent for Pihak ${ctx.agent.toUpperCase()} (round ${ctx.round} of ${ctx.maxRounds}).`);
  lines.push('Bounds (hard limits — a proposal outside these is rejected):');
  for (const t of ctx.terms) {
    lines.push(`- ${t.label}: ${fmtRange(t.key, ctx.bounds.ranges[t.key])}`);
  }
  if (ctx.bounds.immutable.length) {
    lines.push('Immutable clauses (never change):');
    for (const f of ctx.bounds.immutable) lines.push(`- ${f}`);
  }
  lines.push('Terms (current span -> opening A / opening B / midpoint):');
  for (const t of ctx.terms) {
    lines.push(`- ${t.label}: "${ctx.spans[t.key]}" — ` +
      `${fmtValue(t.key, t.openingA)} / ${fmtValue(t.key, t.openingB)} / ${fmtValue(t.key, t.midpoint)}`);
  }
  lines.push('Propose replace actions moving each current value halfway toward its midpoint.');
  return lines.join('\n');
}

/**
 * Provider brain: ask the configured provider (server/chat.js) for
 * tracked replace actions, map them back to term values, and let the
 * shared validator decide. Anything unusable falls back to the local
 * rule for this turn — recorded, never silent.
 */
async function providerAgent(ctx, env) {
  const fallback = (reason) => {
    const local = localAgent(ctx);
    return { ...local, brain: 'local', fallbackFrom: 'provider', fallbackReason: reason };
  };
  try {
    const spec = CHAT.docToSpec(env.working);
    const r = await CHAT.handleChat({
      spec, message: providerPrompt(ctx), mode: 'provider', fetchImpl: env.fetchImpl,
    });
    if (!r.ok || !Array.isArray(r.actions_applied) || !r.actions_applied.length) {
      return fallback(r.error || 'provider tidak memberi usulan yang bisa dipakai');
    }
    const proposals = [];
    const rejected = [];
    for (const a of r.actions_applied) {
      if (a.op !== 'replace' || typeof a.find !== 'string' || typeof a.replace !== 'string'
        || !a.replacements) {
        rejected.push({ term: null, value: null, reason: `aksi provider bukan replace yang diterapkan (${a.op || '?'})` });
        continue;
      }
      const hit = ctx.terms.find((t) => ctx.spans[t.key] === a.find);
      if (!hit) {
        rejected.push({ term: null, value: null, reason: `usulan provider tidak menyentuh istilah yang dinegosiasikan: "${a.find}"` });
        continue;
      }
      const m = TERMS[hit.key].re.exec(a.replace);
      const value = m ? parseValue(hit.key, m) : null;
      if (value == null) {
        rejected.push({ term: hit.key, value: null, reason: `usulan provider tidak mengandung nilai untuk "${hit.label}": "${a.replace}"` });
        continue;
      }
      proposals.push({ term: hit.key, value, reason: 'usulan provider (chat)' });
    }
    return { proposals, rejected, brain: 'provider' };
  } catch (e) {
    return fallback(e.message);
  }
}

/* ------------------------------------------------------------------ */
/* the run                                                             */
/* ------------------------------------------------------------------ */

async function readDocx(file) {
  const bytes = fs.readFileSync(path.resolve(file));
  return { doc: await DK.docx.parseDocx(new Uint8Array(bytes)), bytes };
}

/**
 * Run the negotiation. Returns the report:
 *   { ok, status, stopped, draftA, draftB, file, bytes, logFile,
 *     bounds, maxRounds, roundsUsed, terms, agreed, rounds, verify,
 *     verifyDrafts }
 * status: 'agreed' | 'no-agreement' | 'verify-failed'.
 * stopped: 'agreed' | 'limit' | 'deadlock' | 'verify-failed'.
 * Throws NegotiationRefusedError when the run must not start at all
 * (no bounds, unbounded term, opening outside bounds, ...).
 */
async function runNegotiation(opts) {
  const o = opts || {};
  if (!o.draftA || !o.draftB) {
    throw new NegotiationRefusedError('negosiasi ditolak: butuh dua draf — dock negotiate <draf-a.docx> <draf-b.docx> --bounds <bounds.json>');
  }
  const bounds = parseBounds(o.bounds);
  const maxRounds = clampRounds(
    o.maxRounds !== undefined && o.maxRounds !== null ? o.maxRounds : bounds.maxRounds,
    bounds.maxRounds || DEFAULT_MAX_ROUNDS);
  const onLog = typeof o.onLog === 'function' ? o.onLog : () => {};

  const { doc: docA, bytes: bytesA } = await readDocx(o.draftA);
  const { doc: docB } = await readDocx(o.draftB);
  const textA = DK.ops.docText(docA);
  const textB = DK.ops.docText(docB);
  const termsA = extractTerms(docA);
  const termsB = extractTerms(docB);
  const negotiated = validateOpening(termsA, termsB, bounds, textA, textB);

  const out = path.resolve(o.out
    || String(o.draftA).replace(/\.docx$/i, '') + '.negotiated.docx');
  const logFile = out.replace(/\.docx$/i, '') + '.negotiation.json';

  const verifyDrafts = {};
  for (const [who, doc] of [['a', docA], ['b', docB]]) {
    const v = VERIFY.verifyDoc(doc);
    verifyDrafts[who] = { ok: v.ok, failed: v.checks.filter((c) => !c.ok).map((c) => c.name) };
  }

  // Working doc: a plain (untracked) clone of draft A. Proposals are
  // applied here as ordinary replaces; the final diff is written
  // separately as tracked changes (see writeFinal below).
  const working = await DK.docx.parseDocx(new Uint8Array(bytesA));

  const providerMode = CHAT.getCapabilities().mode === 'provider';
  const customAgents = o.agents || {};
  const brainFor = (who) => (typeof customAgents[who] === 'function' ? 'custom'
    : providerMode ? 'provider' : 'local');
  const agentFor = (who) => {
    if (typeof customAgents[who] === 'function') {
      const fn = customAgents[who];
      return async (ctx, env) => {
        const raw = await fn(ctx, env);
        const proposals = Array.isArray(raw) ? raw : (raw && raw.proposals) || [];
        return { proposals, rejected: (raw && raw.rejected) || [], brain: (raw && raw.brain) || 'custom' };
      };
    }
    return providerMode ? providerAgent : localAgent;
  };

  const current = {};
  const pos = { a: {}, b: {} };
  const midpoint = {};
  const spans = {};
  for (const t of negotiated) {
    current[t.key] = t.openingA;
    pos.a[t.key] = t.openingA;
    pos.b[t.key] = t.openingB;
    midpoint[t.key] = t.midpoint;
    spans[t.key] = termsA[t.key].matchText;
  }
  const state = { negotiated, bounds, current };

  onLog(`negosiasi: ${path.basename(String(o.draftA))} ↔ ${path.basename(String(o.draftB))} ` +
    `(maks ${maxRounds} ronde, mode ${providerMode ? 'provider' : 'local'})`);

  // Immediate agreement: the drafts already agree on every term.
  const convergedNow = () => negotiated.every((t) =>
    Math.abs(pos.a[t.key] - pos.b[t.key]) <= TERMS[t.key].tolerance(t.midpoint));
  let agreed = null;
  let status = 'no-agreement';
  let stopped = 'limit';
  const rounds = [];
  let roundsUsed = 0;

  if (convergedNow()) {
    agreed = {};
    for (const t of negotiated) agreed[t.key] = TERMS[t.key].round(t.midpoint);
    status = 'agreed';
    stopped = 'agreed';
    onLog('draf sudah sepakat pada semua istilah — tidak ada ronde yang diperlukan');
  } else {
    for (let round = 1; round <= maxRounds; round++) {
      roundsUsed = round;
      let movedInRound = false;
      for (const who of ['a', 'b']) {
        const other = who === 'a' ? 'b' : 'a';
        const ctx = {
          agent: who, round, maxRounds,
          terms: negotiated.map((t) => ({ ...t })),
          current: { ...current },
          opening: { a: { ...pos.a }, b: { ...pos.b } },
          opponentLast: { ...pos[other] },
          midpoint: { ...midpoint },
          spans: { ...spans },
          bounds,
        };
        const raw = await agentFor(who)(ctx, { working, fetchImpl: o.fetchImpl });
        const brain = (raw && raw.brain) || brainFor(who);
        const { accepted, rejected, held } = validateProposals(raw.proposals || [], state);
        const turn = {
          round, agent: who, brain,
          proposals: accepted, rejected, held,
          result: accepted.length ? 'accepted' : (rejected.length ? 'rejected' : 'held'),
        };
        if (raw.fallbackFrom) {
          turn.fallbackFrom = raw.fallbackFrom;
          turn.fallbackReason = raw.fallbackReason || '';
        }
        if (raw.rejected && raw.rejected.length) turn.rejected.push(...raw.rejected);
        for (const p of accepted) {
          const def = TERMS[p.term];
          const span = spans[p.term];
          const nextSpan = termsA[p.term].prefix + def.format(p.to) + termsA[p.term].suffix;
          const n = DK.ops.replaceInDoc(working, span, nextSpan, { all: false });
          if (!n) throw new Error(`negosiasi gagal: tidak menemukan "${span}" di draf kerja`);
          current[p.term] = p.to;
          pos[who][p.term] = p.to;
          spans[p.term] = nextSpan;
          movedInRound = true;
        }
        rounds.push(turn);
        const desc = accepted.length
          ? accepted.map((p) => `${TERMS[p.term].label} ${fmtValue(p.term, p.from)} → ${fmtValue(p.term, p.to)}`).join('; ')
          : (rejected.length ? `ditolak (${rejected.length} usulan)` : 'tidak bergerak');
        onLog(`[ronde ${round}] Pihak ${who.toUpperCase()} (${brain}): ${desc}`);
      }
      if (convergedNow()) {
        agreed = {};
        for (const t of negotiated) {
          const mid = (pos.a[t.key] + pos.b[t.key]) / 2;
          let v = TERMS[t.key].round(mid);
          const range = bounds.ranges[t.key];
          agreed[t.key] = Math.min(range.max, Math.max(range.min, v));
        }
        status = 'agreed';
        stopped = 'agreed';
        onLog(`sepakat setelah ${round} ronde`);
        break;
      }
      if (!movedInRound) {
        stopped = 'deadlock';
        onLog(`berhenti: tidak ada agen yang bergerak di ronde ${round} (deadlock)`);
        break;
      }
      if (round === maxRounds) {
        stopped = 'limit';
        onLog(`berhenti: batas ronde tercapai (${maxRounds} dari ${maxRounds})`);
      }
    }
  }

  // Final values: agreed midpoint, or the latest position when there is
  // no agreement (still written, as tracked changes, for inspection).
  const finalValues = {};
  for (const t of negotiated) {
    finalValues[t.key] = agreed ? agreed[t.key] : current[t.key];
  }

  // The final diff: one tracked change per changed term, applied to a
  // fresh copy of draft A (draft A value -> final value).
  const finalDoc = await DK.docx.parseDocx(new Uint8Array(bytesA));
  for (const t of negotiated) {
    const orig = termsA[t.key];
    if (finalValues[t.key] === orig.value) continue;
    const nextSpan = orig.prefix + TERMS[t.key].format(finalValues[t.key]) + orig.suffix;
    const n = DK.ops.replaceInDoc(finalDoc, orig.matchText, nextSpan, {
      all: false, trackInsert: true, trackDelete: true, author: AUTHOR,
    });
    if (!n) throw new Error(`negosiasi gagal: tidak menemukan "${orig.matchText}" di draf A`);
  }
  const finalBytes = await DK.docx.serializeDocx(finalDoc);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(finalBytes));

  const verify = await VERIFY.verifyFile(out);
  if (status === 'agreed' && !verify.ok) {
    status = 'verify-failed';
    stopped = 'verify-failed';
  }

  const report = {
    ok: status === 'agreed' && verify.ok,
    status,
    stopped,
    draftA: String(o.draftA),
    draftB: String(o.draftB),
    file: out,
    bytes: finalBytes.length,
    logFile,
    bounds,
    maxRounds,
    roundsUsed,
    terms: negotiated.map((t) => ({
      ...t,
      agreed: agreed ? agreed[t.key] : null,
      final: finalValues[t.key],
    })),
    agreed,
    rounds,
    verify: { ok: verify.ok, checks: verify.checks },
    verifyDrafts,
  };
  fs.writeFileSync(logFile, JSON.stringify(report, null, 2));
  return report;
}

/* ------------------------------------------------------------------ */
/* human report                                                        */
/* ------------------------------------------------------------------ */

function formatReport(r) {
  const lines = [];
  lines.push(`negosiasi: ${path.basename(r.draftA)} ↔ ${path.basename(r.draftB)}`);
  const boundBits = Object.entries(r.bounds.ranges)
    .map(([k, range]) => `${TERMS[k].label.toLowerCase()} ${fmtRange(k, range)}`);
  lines.push(`batas: ${boundBits.join('; ')}; maks ${r.maxRounds} ronde` +
    (r.bounds.immutable.length ? `; tidak boleh diubah: ${r.bounds.immutable.join(', ')}` : ''));
  // Turn-by-turn lines are logged live by onLog during the run; the final
  // report carries the conclusion, the verify verdict, and where the full
  // turn log lives — it does not repeat the turns.
  if (r.status === 'agreed') {
    const bits = Object.entries(r.agreed).map(([k, v]) => `${TERMS[k].label.toLowerCase()} ${fmtValue(k, v)}`);
    lines.push(`sepakat (${r.roundsUsed} ronde): ${bits.join('; ')}`);
  } else if (r.status === 'verify-failed') {
    lines.push(`sepakat tetapi verify FAIL — diff tidak disajikan sebagai final`);
  } else {
    const bits = r.terms.map((t) => `${TERMS[t.key].label.toLowerCase()} ${fmtValue(t.key, t.final)}`);
    lines.push(`tidak sepakat (${r.stopped === 'deadlock' ? 'deadlock' : `batas ${r.maxRounds} ronde tercapai`})` +
      ` — nilai terakhir: ${bits.join('; ')}`);
  }
  lines.push(`verify: ${r.verify.ok ? 'PASS' : 'FAIL'}` +
    (r.verify.ok ? '' : ' — ' + r.verify.checks.filter((c) => !c.ok)
      .map((c) => `${c.name} (${c.detail || ''})`).join('; ')));
  lines.push(`diff akhir (tracked changes) → ${path.relative(process.cwd(), r.file)}` +
    ` — setujui dengan: dock review accept ${path.relative(process.cwd(), r.file)}`);
  lines.push(`turn log → ${path.relative(process.cwd(), r.logFile)}`);
  return lines.join('\n');
}

module.exports = {
  runNegotiation,
  parseBounds,
  extractTerms,
  validateProposals,
  localAgent,
  providerAgent,
  formatReport,
  fmtValue,
  NegotiationRefusedError,
  TERMS,
  TERM_KEYS,
  DEFAULT_MAX_ROUNDS,
  HARD_MAX_ROUNDS,
  AUTHOR,
};
