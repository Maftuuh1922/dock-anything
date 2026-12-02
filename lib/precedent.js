/*
 * DockAnything — precedent warnings + cross-document audit (Fase 5,
 * ticket #12). Queries over the Index store (lib/index.js, ADR 0005),
 * never scans of raw files at query time.
 *
 * Query language (settled here; GLOSSARY.md gap):
 *   - `dock precedent <file.docx>` — warn the new document from past
 *     problems in the index.
 *   - `dock audit [--party X] [--kind K] [--past-due] [--before DATE]
 *     [--problem CHECK]` — list the indexed documents that answer the
 *     question, plus the repeated-problem patterns among them.
 *   - `dock goal` / `dock template` surface the same warnings for the
 *     document they just produced (same engine, same rules).
 *
 * Matching rule (one warning per past problem tied to a shared clause):
 * a past document is a precedent for a new document when ALL hold —
 *   1. it has at least one recorded problem (`problems` non-empty);
 *   2. it shares a clause number with the new document; the problem is
 *      tied to that clause — the problem's evidence blocks include the
 *      clause's block id in the past document, or the problem detail
 *      names the clause ("Pasal 7");
 *   3. it shares the document kind (when both are known) OR at least
 *      one party name (normalised) with the new document.
 * A party alone never warns; a clause alone never warns; a problem that
 * cannot be tied to a shared clause never warns. A document never warns
 * about itself (same store path is skipped). A warning suggests the same
 * clause number from a document whose verify PASSED — preferring the same
 * kind, then a shared party, then the earliest path — or carries no
 * suggestion when no passing clause exists in the index. A precedent
 * warns; it never decides (GLOSSARY.md) — the human still approves.
 *
 * Kind is inferred from an index entry (title first, then the presence
 * of clauses): a document with Pasal/Clause clauses is contract-shaped.
 * Audit `--before` is the reference date for "past due" (default: today);
 * a document is past due when any of its `due`-labelled dates is before it.
 *
 * Zero runtime dependencies; pure functions over the store — no I/O here,
 * so the engine is testable without files on disk.
 */
'use strict';

const VERIFY = require('./verify');

function normalizeParty(name) {
  return String(name || '').toLowerCase()
    .replace(/[.,;:!?)\]"'’]+$/g, '').replace(/^[("'`‘“]+/g, '')
    .replace(/\s+/g, ' ').trim();
}

/**
 * Infer the document kind of an index entry (or of a facts object with
 * the same shape). Title first — content mentions are too loose (a
 * contract's Pasal 2 can mention "faktur") — then the presence of
 * clauses, which makes a document contract-shaped. Returns null when
 * nothing can be said; null never matches a kind filter.
 */
function inferKind(entry) {
  const e = entry || {};
  const title = String(e.title || '').toLowerCase();
  if (/\bfaktur\b|\binvoice\b/.test(title)) return 'invoice';
  if (/\bkontrak\b|\bperjanjian\b/.test(title)) return 'kontrak';
  if (/\bsurat\b/.test(title)) return 'surat';
  if (/\blaporan\b|\breport\b/.test(title)) return 'laporan';
  if (Array.isArray(e.clauses) && e.clauses.length > 0) return 'kontrak';
  return null;
}

function clauseLabel(clause) {
  return clause && String(clause.kind || '').toLowerCase() === 'clause'
    ? `Clause ${clause.number}`
    : `Pasal ${clause.number}`;
}

/** Clause numbers a past problem is tied to, in the past document. */
function problemClauseNumbers(problem, entry) {
  const nums = new Set();
  const blocks = new Set(problem.blocks || []);
  for (const c of entry.clauses || []) {
    if (c.blockId && blocks.has(c.blockId)) nums.add(String(c.number));
  }
  // Fallback: the detail names the clause ("PASAL 7" in a duplicate
  // reference failure, "Pasal 7" anywhere else).
  const m = /\b(?:pasal|clause)\s+(\d+[a-z]?)\b/i.exec(String(problem.detail || ''));
  if (m) nums.add(m[1]);
  return nums;
}

function problemView(p) {
  return { check: p.check, detail: p.detail || '' };
}

/**
 * Find the passing clause to suggest for clause `number`: the same clause
 * number in a document whose verify PASSED. Preference: same kind, then a
 * shared party, then the earliest store path. The queried document itself
 * is never its own suggestion. Returns null when no passing clause exists.
 */
function findSuggestion(store, number, opts) {
  const o = opts || {};
  const partyNorms = o.partyNorms || new Set();
  let best = null;
  let bestScore = -1;
  for (const entry of store.documents || []) {
    if (o.selfPath && entry.path === o.selfPath) continue;
    if (!entry.verify || !entry.verify.ok) continue;
    const clause = (entry.clauses || []).find((c) => String(c.number) === String(number));
    if (!clause) continue;
    let score = 0;
    if (o.kind && inferKind(entry) === o.kind) score += 2;
    if ((entry.parties || []).some((p) => partyNorms.has(normalizeParty(p.name)))) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = {
        document: entry.path,
        title: entry.title,
        clause: { number: String(clause.number), kind: clause.kind, text: clause.text },
      };
    }
  }
  return best;
}

/**
 * Precedent warnings for a new document described by `query`:
 *   { path?, kind?, title?, parties: [{ name }], clauses: [{ number, kind }] }
 * — the shape `extractFacts` returns, plus the store-relative path (for
 * self-exclusion) and the kind when the caller already knows it
 * (`dock goal` passes its parsed kind). Returns warnings sorted by
 * precedent path, then clause number:
 *   { clause: { number, kind }, match: { sharedParties, sharedKind },
 *     precedent: { document, title, problem: { check, detail },
 *                  clause: { number, kind, text } },
 *     suggestion: { document, title, clause: { number, kind, text } } | null,
 *     message }
 */
function findWarnings(store, query) {
  const q = query || {};
  const kind = q.kind || inferKind(q);
  const partyNorms = new Map();
  for (const p of q.parties || []) {
    const name = typeof p === 'string' ? p : p.name;
    if (name) partyNorms.set(normalizeParty(name), String(name).trim());
  }
  const qClauses = new Map();
  for (const c of q.clauses || []) {
    const number = String(c.number);
    if (!qClauses.has(number)) qClauses.set(number, { number, kind: c.kind });
  }
  if (!qClauses.size) return [];

  const warnings = [];
  for (const entry of store.documents || []) {
    if (q.path && entry.path === q.path) continue;
    if (!entry.problems || !entry.problems.length) continue;
    const sharedParties = (entry.parties || [])
      .filter((p) => partyNorms.has(normalizeParty(p.name)))
      .map((p) => p.name);
    const sharedKind = Boolean(kind && inferKind(entry) && inferKind(entry) === kind);
    if (!sharedParties.length && !sharedKind) continue;
    for (const problem of entry.problems) {
      for (const number of problemClauseNumbers(problem, entry)) {
        if (!qClauses.has(number)) continue;
        const clause = qClauses.get(number);
        const precedentClause = (entry.clauses || []).find((c) => String(c.number) === number);
        const suggestion = findSuggestion(store, number, {
          kind, partyNorms: new Set(partyNorms.keys()), selfPath: q.path || null,
        });
        const warning = {
          clause: { number, kind: clause.kind },
          match: { sharedParties, sharedKind },
          precedent: {
            document: entry.path,
            title: entry.title,
            problem: problemView(problem),
            clause: precedentClause
              ? { number: String(precedentClause.number), kind: precedentClause.kind, text: precedentClause.text }
              : { number, kind: clause.kind, text: null },
          },
          suggestion,
          message: '',
        };
        warning.message = formatWarning(warning);
        warnings.push(warning);
      }
    }
  }
  warnings.sort((a, b) => (
    (a.precedent.document < b.precedent.document ? -1 : a.precedent.document > b.precedent.document ? 1 : 0)
    || (Number(a.clause.number) - Number(b.clause.number))
    || (a.precedent.problem.check < b.precedent.problem.check ? -1 : 1)
  ));
  return warnings;
}

/** Human-readable warning: the clause, the past case, the problem, the fix. */
function formatWarning(w) {
  const first = `Peringatan preseden: ${clauseLabel(w.clause)} — dokumen seperti ini pernah bermasalah ` +
    `di "${w.precedent.title}" (${w.precedent.document}): ${w.precedent.problem.check} — ${w.precedent.problem.detail}.`;
  if (w.suggestion) {
    return first + `\n  Klausul yang lolos verifikasi (${w.suggestion.document}): "${w.suggestion.clause.text}"`;
  }
  return first + `\n  Belum ada klausul ${clauseLabel(w.clause)} yang lolos verifikasi di indeks — periksa manual sebelum memakai.`;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Cross-document audit over the store. `query`:
 *   { party?, kind?, pastDue?, before? (YYYY-MM-DD, default today),
 *     problem? (substring of a check name, case-insensitive) }
 * Returns { query, documents: [{ path, title, parties, due, problems }],
 *           patterns: [{ type: 'problem'|'clause', ...count, documents }] }
 * — patterns count only repeats (count >= 2): a problem check, or a clause
 * number, that failed in at least two of the matched documents.
 */
function auditIndex(store, query) {
  const q = query || {};
  const before = q.before || todayIso();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(before) || !VERIFY.parseDate(before)) {
    throw new Error(`--before must be a date (YYYY-MM-DD), got: ${q.before}`);
  }
  const partyNorm = q.party ? normalizeParty(q.party) : null;
  const problemNeedle = q.problem ? String(q.problem).toLowerCase() : null;

  const matched = [];
  for (const entry of store.documents || []) {
    if (q.kind && inferKind(entry) !== q.kind) continue;
    if (partyNorm) {
      const names = (entry.parties || []).map((p) => normalizeParty(p.name));
      // Equal, or the stored name contains the query ("Senja" finds "PT Senja").
      if (!names.some((n) => n === partyNorm || n.includes(partyNorm))) continue;
    }
    const dues = (entry.dates || []).filter((d) => d.label === 'due').map((d) => d.date).sort();
    let due = dues.length ? dues[0] : null;
    if (q.pastDue) {
      const past = dues.filter((d) => d < before);
      if (!past.length) continue;
      due = past[0];
    }
    if (problemNeedle) {
      if (!(entry.problems || []).some((p) => String(p.check).toLowerCase().includes(problemNeedle))) continue;
    }
    matched.push({
      entry,
      view: {
        path: entry.path,
        title: entry.title,
        parties: (entry.parties || []).map((p) => p.name),
        due,
        problems: (entry.problems || []).map(problemView),
      },
    });
  }

  const problemCount = new Map();
  const clauseCount = new Map();
  for (const { entry } of matched) {
    for (const problem of entry.problems || []) {
      if (!problemCount.has(problem.check)) problemCount.set(problem.check, new Set());
      problemCount.get(problem.check).add(entry.path);
      for (const number of problemClauseNumbers(problem, entry)) {
        const clause = (entry.clauses || []).find((c) => String(c.number) === number);
        const label = clauseLabel(clause || { number, kind: 'pasal' });
        if (!clauseCount.has(label)) clauseCount.set(label, new Set());
        clauseCount.get(label).add(entry.path);
      }
    }
  }
  const patterns = [];
  for (const [check, paths] of problemCount) {
    if (paths.size >= 2) {
      patterns.push({ type: 'problem', check, count: paths.size, documents: [...paths].sort() });
    }
  }
  for (const [clause, paths] of clauseCount) {
    if (paths.size >= 2) {
      patterns.push({ type: 'clause', clause, count: paths.size, documents: [...paths].sort() });
    }
  }
  patterns.sort((a, b) => (b.count - a.count)
    || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0)
    || ((a.check || a.clause) < (b.check || b.clause) ? -1 : 1));

  return {
    query: {
      party: q.party || null,
      kind: q.kind || null,
      pastDue: Boolean(q.pastDue),
      before,
      problem: q.problem || null,
    },
    documents: matched.map((m) => m.view),
    patterns,
  };
}

/** Human-readable audit report (text mode of `dock audit`). */
function formatAudit(result) {
  if (!result.documents.length) return 'audit: tidak ada dokumen yang cocok dengan query.';
  const q = result.query;
  const parts = [];
  if (q.party) parts.push(`pihak ${q.party}`);
  if (q.kind) parts.push(`jenis ${q.kind}`);
  if (q.pastDue) parts.push(`jatuh tempo lewat sebelum ${q.before}`);
  if (q.problem) parts.push(`masalah "${q.problem}"`);
  const head = `audit: ${result.documents.length} dokumen cocok` +
    (parts.length ? ` (${parts.join(', ')})` : '') + ':';
  const lines = [head];
  for (const d of result.documents) {
    lines.push(`  ${d.path} — ${d.title}` +
      (d.due ? ` — jatuh tempo ${d.due}` : '') +
      (d.problems.length
        ? ` — ${d.problems.length} masalah: ${d.problems.map((p) => p.check).join(', ')}`
        : ' — tanpa masalah'));
  }
  if (result.patterns.length) {
    lines.push('pola berulang:');
    for (const p of result.patterns) {
      if (p.type === 'problem') {
        lines.push(`  • masalah "${p.check}" di ${p.count} dokumen: ${p.documents.join(', ')}`);
      } else {
        lines.push(`  • klausul ${p.clause} gagal di ${p.count} dokumen: ${p.documents.join(', ')}`);
      }
    }
  }
  return lines.join('\n');
}

module.exports = {
  normalizeParty,
  inferKind,
  clauseLabel,
  problemClauseNumbers,
  findWarnings,
  findSuggestion,
  formatWarning,
  auditIndex,
  formatAudit,
};
