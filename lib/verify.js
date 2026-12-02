/*
 * DockAnything — document verification checks. THE single source of truth
 * for Verify (GLOSSARY.md): `dock verify` (CLI), server/chat.js, the REST
 * API and the MCP server all delegate here, so one document gets one
 * verdict everywhere.
 *
 * Checks (Fase 2, ticket #5):
 *   1. zip + document.xml parses              (verifyFile only)
 *   2. has content (paragraphs or tables)
 *   3. no empty table cells
 *   4. no unresolved "___" placeholders
 *   5. page size resolves
 *   6. table totals match row sums            (cross-consistency)
 *   7. due date after issue date              (cross-consistency)
 *   8. party names consistent                 (cross-consistency)
 *   9. reference numbers not duplicated       (cross-consistency)
 *  10. tracked changes pending                (informational — never FAIL)
 *  11. table placeholders pending             (informational — never FAIL)
 *
 * Effective text: tracked deletions (w:del runs) are excluded — they are
 * text the user has already removed, so a tracked replace of a `___`
 * placeholder counts as resolved. This used to be chat-only behaviour;
 * unifying it here is what makes CLI and chat agree (ticket #5). The
 * difference is never hidden: check 10 reports pending tracked changes.
 *
 * Evidence (GLOSSARY.md gap, settled here): every check carries
 * `evidence: { blocks: [block ids], sources: [source refs] }` — the
 * concrete Block(s) or Source(s) behind the verdict, so a PASS is evidence
 * and a FAIL names the exact Block to fix. A check that cannot run (no
 * total row, no date pair, no party mention) reports `applicable: false`
 * and says so in its detail instead of passing silently (ADR 0002: a check
 * that cannot be decided must say so). A PASS cites the Blocks it examined
 * (ticket #6: every check in the report cites its evidence, so a PASS is
 * evidence, not a feeling) — only document-level checks (zip parse, page
 * size) cite no Block, because there is none to cite.
 *
 * Deliberate boundaries of the cross-consistency checks (v1):
 *   - Totals: only an in-table total row ("Total"/"Jumlah" in the first
 *     cell) and a "Subtotal:" paragraph are checked against the row sum.
 *     A "Total:" paragraph is NOT checked — it may include tax, discount
 *     or other adjustments, which is arithmetic this check does not own.
 *   - Party names: mentions are clustered by their first distinctive
 *     token (e.g. "Senja" in "PT Senja" / "PT Senja Jaya"); two different
 *     spellings in one cluster fail. Two genuinely different parties
 *     ("PT Senja" vs "PT Maju") never fail.
 *   - Reference numbers: a labelled number (Nomor / No. / Ref / Faktur /
 *     Kontrak / Surat) or a clause number heading ("Pasal 1", "Clause 2").
 *     A clause number only counts when the block STARTS with it — a
 *     mid-sentence mention ("sebagaimana Pasal 1") is a reference, not a
 *     second clause.
 *
 * Zero runtime dependencies.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROOF = require('./proof');

// Load the browser-style engine into this process.
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  // eslint-disable-next-line no-new-func
  new Function(fs.readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

/** Placeholder text chat inserts into brand-new table cells (server/chat.js). */
const TABLE_PLACEHOLDER = '[isi sel]';

/* ------------------------------------------------------------------ */
/* effective text + block helpers                                      */
/* ------------------------------------------------------------------ */

/** Text of a paragraph as it will read once tracked changes are accepted. */
function effParaText(p) {
  return (p.runs || []).filter((r) => !r.delAuthor).map((r) => r.text || '').join('');
}

function effCellText(cell) {
  return (cell.blocks || []).map((b) => effParaText(b)).join('').trim();
}

/** Table as a grid of effective cell strings; header is row 0. */
function tableGrid(t) {
  return (t.rows || []).map((row) => (row || []).map(effCellText));
}

function evidence(blockIds, doc) {
  const ids = [...new Set((blockIds || []).filter(Boolean))];
  const sources = [];
  if (doc && doc.proof) {
    for (const id of ids) {
      for (const ref of PROOF.refsForBlock(doc.proof, id)) {
        if (ref.source && ref.source.ref) sources.push(ref.source.ref);
      }
    }
  }
  return { blocks: ids, sources: [...new Set(sources)] };
}

function check(name, ok, detail, doc, blockIds, applicable) {
  const c = { name, ok, detail, evidence: evidence(blockIds, doc) };
  if (applicable === false) c.applicable = false;
  return c;
}

/** Count pending tracked changes: { ins, del } runs, and the blocks carrying them. */
function countTracked(doc) {
  let ins = 0;
  let del = 0;
  const blocks = [];
  for (const e of DK.ops.allParagraphs(doc)) {
    let touched = false;
    for (const r of e.block.runs || []) {
      if (r.insAuthor) { ins++; touched = true; }
      if (r.delAuthor) { del++; touched = true; }
    }
    if (touched) blocks.push(e.block.id);
  }
  return { ins, del, blocks: [...new Set(blocks)] };
}

/* ------------------------------------------------------------------ */
/* numbers and dates                                                   */
/* ------------------------------------------------------------------ */

/**
 * Parse an amount written the Indonesian way ("Rp 6.500.000", "2,5") or
 * the English way ("1,500.00", "1500.00"). Returns a number or null.
 * Ambiguity rule: with both separators the last one is the decimal; with
 * a single comma it is the decimal comma; with dots only, groups of three
 * are thousands.
 */
function parseNumber(text) {
  if (text == null) return null;
  let s = String(text).trim();
  if (!s) return null;
  s = s.replace(/[^0-9.,\-]/g, '');
  if (!s || s === '-' || s === '.' || s === ',') return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (lastComma !== -1) {
    s = s.replace(',', '.');
  } else if (lastDot !== -1) {
    if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const MONTHS = {
  januari: 0, jan: 0, january: 0,
  februari: 1, feb: 1, february: 1,
  maret: 2, mar: 2, march: 2,
  april: 3, apr: 3,
  mei: 4, may: 4,
  juni: 5, jun: 5, june: 5,
  juli: 6, jul: 6, july: 6,
  agustus: 7, agu: 7, aug: 7, august: 7,
  september: 8, sep: 8, sept: 8,
  oktober: 9, okt: 9, oct: 9, october: 9,
  november: 10, nov: 10,
  desember: 11, des: 11, dec: 11, december: 11,
};

const MONTH_NAMES = Object.keys(MONTHS).join('|');

/**
 * Parse a date in ISO (2026-12-01), slash (01/12/2026, day first) or
 * written form ("1 Desember 2026", "15 Dec 2026"). Returns a UTC Date or
 * null. Invalid calendar dates (32 Januari, 30 Februari) return null.
 */
function parseDate(text) {
  if (text == null) return null;
  const s = String(text);
  let m = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return validDate(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = new RegExp(`(\\d{1,2})\\s+(${MONTH_NAMES})\\s+(\\d{4})`, 'i').exec(s);
  if (m) return validDate(Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1]));
  m = /(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(s);
  if (m) return validDate(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return null;
}

function validDate(y, mo, d) {
  if (mo < 0 || mo > 11 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo && dt.getUTCDate() === d ? dt : null;
}

const fmtDate = (d) => `${d.getUTCDate()} ${['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'][d.getUTCMonth()]} ${d.getUTCFullYear()}`;

const fmtRp = (n) => 'Rp ' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/* ------------------------------------------------------------------ */
/* cross-consistency checks                                            */
/* ------------------------------------------------------------------ */

/** Amount column of a table grid: prefer "Jumlah"/"Total", then money words. */
function amountColumn(grid) {
  const header = grid[0] || [];
  const exact = header.findIndex((h) => /^(jumlah|total)$/i.test(h.trim()));
  if (exact !== -1) return exact;
  return header.findIndex((h) => /jumlah|total|amount|biaya|harga|price|nilai/i.test(h));
}

const isTotalRow = (grid, i) => /^(total|jumlah|grand total)\b/i.test((grid[i][0] || '').trim());

/**
 * The table-total computation behind checkTotals, exposed so the editorial
 * board's fact-checker (lib/board.js) can propose a concrete correction:
 * each mismatch names the total row/cell, the written total, and the row
 * sum it should be — the same numbers checkTotals reports, so a fix the
 * board proposes is exactly the value verify expects. Returns
 *   { mismatches, checkedTableIds, subtotalBlockIds, applicable }
 * A mismatch is { kind: 'table'|'subtotal', tableId, tableIndex, column,
 * columnName, expected, written, totalBlockId, totalRow, totalCol,
 * totalCellText, cellBlockIds, detail } — `detail` is the exact string
 * checkTotals puts in its report, so the two can never drift apart.
 */
function tableTotalMismatches(doc) {
  const tables = doc.blocks.filter((b) => b.type === 'table');
  const mismatches = [];
  const checkedTableIds = [];
  const subtotalBlockIds = [];
  let applicable = false;

  const sumColumn = (grid, col) => {
    let sum = 0;
    let n = 0;
    for (let i = 1; i < grid.length; i++) {
      if (isTotalRow(grid, i)) continue;
      const v = parseNumber(grid[i][col]);
      if (v != null) { sum += v; n++; }
    }
    return { sum, n };
  };

  for (let ti = 0; ti < tables.length; ti++) {
    const t = tables[ti];
    const grid = tableGrid(t);
    if (grid.length < 2) continue;
    const col = amountColumn(grid);
    if (col === -1) continue;
    const { sum, n } = sumColumn(grid, col);
    if (!n) continue;
    for (let i = 1; i < grid.length; i++) {
      if (!isTotalRow(grid, i)) continue;
      let written = parseNumber(grid[i][col]);
      let totalCol = col;
      if (written == null) {
        for (let c = grid[i].length - 1; c >= 0; c--) {
          written = parseNumber(grid[i][c]);
          if (written != null) { totalCol = c; break; }
        }
      }
      if (written == null) continue;
      applicable = true;
      if (!checkedTableIds.includes(t.id)) checkedTableIds.push(t.id);
      if (Math.abs(sum - written) > 0.01) {
        const cell = (t.rows[i] || [])[totalCol];
        const cellBlockIds = (cell && cell.blocks ? cell.blocks : []).map((b) => b.id);
        mismatches.push({
          kind: 'table',
          tableId: t.id,
          tableIndex: ti,
          column: col,
          columnName: (grid[0][col] || '').trim(),
          expected: sum,
          written,
          totalBlockId: cellBlockIds[0] || t.id,
          totalRow: i,
          totalCol,
          totalCellText: cell ? effCellText(cell) : '',
          cellBlockIds,
          detail: `tabel ke-${ti + 1} (blok ${t.id}): kolom "${(grid[0][col] || '').trim()}": ` +
            `jumlah baris ${fmtRp(sum)}, total tertulis ${fmtRp(written)}`,
        });
      }
    }
  }

  // "Subtotal:" paragraphs are checked against the single table's row sum
  // (a subtotal IS the row sum by definition). "Total:" is not checked —
  // it may include tax, discount or other adjustments.
  if (tables.length === 1) {
    const grid = tableGrid(tables[0]);
    const col = grid.length >= 2 ? amountColumn(grid) : -1;
    if (col !== -1) {
      const { sum, n } = sumColumn(grid, col);
      if (n) {
        for (const e of DK.ops.allParagraphs(doc)) {
          const text = effParaText(e.block);
          const m = /^\s*subtotal\s*:\s*(.+)$/i.exec(text);
          if (!m) continue;
          const written = parseNumber(m[1]);
          if (written == null) continue;
          applicable = true;
          if (!checkedTableIds.includes(tables[0].id)) checkedTableIds.push(tables[0].id);
          subtotalBlockIds.push(e.block.id);
          if (Math.abs(sum - written) > 0.01) {
            mismatches.push({
              kind: 'subtotal',
              tableId: tables[0].id,
              tableIndex: 0,
              column: col,
              columnName: (grid[0][col] || '').trim(),
              expected: sum,
              written,
              totalBlockId: e.block.id,
              totalRow: null,
              totalCol: null,
              totalCellText: text,
              cellBlockIds: [e.block.id],
              detail: `Subtotal (blok ${e.block.id}): jumlah baris ${fmtRp(sum)}, ` +
                `subtotal tertulis ${fmtRp(written)}`,
            });
          }
        }
      }
    }
  }

  return { mismatches, checkedTableIds, subtotalBlockIds, applicable };
}

function checkTotals(doc) {
  const tables = doc.blocks.filter((b) => b.type === 'table');
  const { mismatches, checkedTableIds, subtotalBlockIds, applicable } = tableTotalMismatches(doc);
  const blocks = [...checkedTableIds, ...subtotalBlockIds];
  if (!applicable) {
    return check('table totals match row sums', true,
      'tidak ada total (baris Total/Jumlah atau paragraf Subtotal) untuk diperiksa — check tidak berlaku',
      doc, tables.map((t) => t.id), false);
  }
  if (mismatches.length) {
    return check('table totals match row sums', false,
      mismatches.map((m) => m.detail).join('; '), doc, blocks);
  }
  return check('table totals match row sums', true,
    `${checkedTableIds.length} tabel diperiksa, total cocok dengan jumlah baris`, doc, blocks);
}

const ISSUE_LABEL = /\b(tanggal terbit|issue date|tanggal faktur|tanggal\s*:|diterbitkan)/i;
const DUE_LABEL = /\b(jatuh tempo|due date|tenggat|batas pembayaran|batas waktu)/i;

function findDated(doc, labelRe) {
  for (const e of DK.ops.allParagraphs(doc)) {
    const text = effParaText(e.block);
    const m = labelRe.exec(text);
    if (!m) continue;
    const date = parseDate(text.slice(m.index + m[0].length));
    if (date) return { date, blockId: e.block.id, text: text.trim().slice(0, 120) };
  }
  return null;
}

function checkDates(doc) {
  const issue = findDated(doc, ISSUE_LABEL);
  const due = findDated(doc, DUE_LABEL);
  const blocks = [issue && issue.blockId, due && due.blockId].filter(Boolean);
  if (!issue || !due) {
    const missing = [!issue && 'tanggal terbit', !due && 'jatuh tempo'].filter(Boolean).join(' dan ');
    return check('due date after issue date', true,
      `tidak ada pasangan tanggal terbit/jatuh tempo (${missing} tidak ditemukan) — check tidak berlaku`,
      doc, blocks, false);
  }
  if (due.date > issue.date) {
    return check('due date after issue date', true,
      `jatuh tempo ${fmtDate(due.date)} setelah tanggal terbit ${fmtDate(issue.date)}`, doc, blocks);
  }
  return check('due date after issue date', false,
    `jatuh tempo ${fmtDate(due.date)} (blok ${due.blockId}) tidak setelah tanggal terbit ` +
    `${fmtDate(issue.date)} (blok ${issue.blockId})`, doc, blocks);
}

const LEGAL_FORM = '(PT|CV|UD|Firma|Yayasan)';
const NAME_TOKEN = "[A-ZÀ-Þ][\\w&'.-]*";

function normalizeName(name) {
  return String(name || '').toLowerCase()
    .replace(/[.,;:!?)\]"'’]+$/g, '').replace(/^[("'`‘“]+/g, '')
    .replace(/\s+/g, ' ').trim();
}

function collectPartyMentions(doc) {
  const mentions = []; // { name, norm, cluster, blockId }
  const seen = new Set();
  const add = (name, blockId) => {
    const norm = normalizeName(name);
    if (!norm || /_/.test(norm)) return;
    const key = norm + '@' + blockId;
    if (seen.has(key)) return;
    seen.add(key);
    const first = norm.replace(/^(pt|cv|ud|firma|yayasan)\s+/, '').split(' ')[0];
    mentions.push({ name: name.trim(), norm, cluster: first, blockId });
  };
  const legalRe = new RegExp(`${LEGAL_FORM}\\s+((${NAME_TOKEN})(\\s+${NAME_TOKEN}){0,2})`, 'g');
  const roleRe = /(?:pihak (?:pertama|kedua)|penjual|pembeli|klien)\s*:\s*([^,.;\n]+)/i;
  for (const e of DK.ops.allParagraphs(doc)) {
    const text = effParaText(e.block);
    let m;
    legalRe.lastIndex = 0;
    while ((m = legalRe.exec(text))) add(m[0], e.block.id);
    const r = roleRe.exec(text);
    if (r) {
      const name = r[1].replace(/\s+berkedudukan\b.*/i, '').trim();
      if (name) add(name, e.block.id);
    }
  }
  return mentions;
}

function checkParties(doc) {
  const mentions = collectPartyMentions(doc);
  const clusters = new Map();
  for (const m of mentions) {
    if (!clusters.has(m.cluster)) clusters.set(m.cluster, new Map());
    if (!clusters.get(m.cluster).has(m.norm)) clusters.get(m.cluster).set(m.norm, m);
  }
  const failures = [];
  const badBlocks = [];
  for (const [, variants] of clusters) {
    if (variants.size < 2) continue;
    const list = [...variants.values()];
    failures.push('nama pihak tidak konsisten: ' +
      list.map((v) => `"${v.name}" (blok ${v.blockId})`).join(' vs '));
    for (const v of list) badBlocks.push(v.blockId);
  }
  const allBlocks = mentions.map((m) => m.blockId);
  if (!mentions.length) {
    return check('party names consistent', true,
      'tidak ada nama pihak (PT/CV/UD/…) ditemukan — check tidak berlaku', doc, [], false);
  }
  if (failures.length) return check('party names consistent', false, failures.join('; '), doc, badBlocks);
  return check('party names consistent', true,
    `${mentions.length} penyebutan pihak konsisten`, doc, allBlocks);
}

function isRefValue(v) {
  if (!v || /_/.test(v) || /^[a-z]+$/.test(v)) return false;
  // A reference number/code must look like one: it carries a digit or a
  // separator. A bare word ("KERJA", "TA") is prose, not a reference —
  // without this, two identical "Nota Kontrak …" lines fail verify as a
  // duplicate reference "TA" / "KERJA" (ticket #21).
  if (!/[0-9/-]/.test(v)) return false;
  return /[0-9/]/.test(v) || /^[A-Z]/.test(v);
}

function collectReferences(doc) {
  const refs = []; // { value, blockId }
  // The label must be a whole word: (?![A-Za-z]) keeps "No" from matching
  // inside "Nota" (and "Kontrak" inside "KontrakKerja"). The value must
  // then pass isRefValue above.
  const labelRe = /\b(?:nomor|no\.?|ref(?:erensi)?|faktur|invoice|kontrak|surat)(?![A-Za-z])\s*(?:no\.?\s*)?[:#]?\s*([A-Za-z0-9][A-Za-z0-9\-/.]{1,40})/gi;
  const clauseRe = /^\s*(pasal|clause)\s+(\d+[a-z]?)\b/i;
  for (const e of DK.ops.allParagraphs(doc)) {
    const text = effParaText(e.block);
    let m;
    labelRe.lastIndex = 0;
    while ((m = labelRe.exec(text))) {
      const value = m[1].replace(/[.,:;)]+$/g, '').toUpperCase();
      if (isRefValue(value)) refs.push({ value, blockId: e.block.id });
    }
    const c = clauseRe.exec(text);
    if (c) refs.push({ value: `PASAL ${c[2].toUpperCase()}`, blockId: e.block.id });
  }
  return refs;
}

function checkReferences(doc) {
  const refs = collectReferences(doc);
  const byValue = new Map();
  for (const r of refs) {
    if (!byValue.has(r.value)) byValue.set(r.value, []);
    byValue.get(r.value).push(r.blockId);
  }
  const failures = [];
  const badBlocks = [];
  for (const [value, blocks] of byValue) {
    const unique = [...new Set(blocks)];
    if (unique.length < 2) continue;
    failures.push(`nomor referensi "${value}" dipakai ${unique.length} kali ` +
      `(blok ${unique.join(', blok ')})`);
    badBlocks.push(...unique);
  }
  const allBlocks = refs.map((r) => r.blockId);
  if (!refs.length) {
    return check('reference numbers not duplicated', true,
      'tidak ada nomor referensi ditemukan — check tidak berlaku', doc, [], false);
  }
  if (failures.length) return check('reference numbers not duplicated', false, failures.join('; '), doc, badBlocks);
  return check('reference numbers not duplicated', true,
    `${refs.length} nomor referensi unik`, doc, allBlocks);
}

/* ------------------------------------------------------------------ */
/* the checks                                                          */
/* ------------------------------------------------------------------ */

/** Run the content checks (2-11) against an already-parsed doc model. */
function checkDoc(doc) {
  const checks = [];
  const allParas = DK.ops.allParagraphs(doc);
  const paras = allParas.length;
  const tables = doc.blocks.filter((b) => b.type === 'table');
  let emptyCells = 0;
  const emptyCellBlocks = [];
  for (const t of tables) {
    for (const row of t.rows) {
      for (const cell of row) {
        if (!effCellText(cell)) { emptyCells++; emptyCellBlocks.push(t.id); }
      }
    }
  }
  const text = allParas.map((e) => effParaText(e.block)).join('\n');
  const blanks = (text.match(/_{3,}/g) || []).length;
  const blankBlocks = allParas
    .filter((e) => /_{3,}/.test(effParaText(e.block))).map((e) => e.block.id);
  const tracked = countTracked(doc);
  const placeholderCells = tables.flatMap((t) => tableGrid(t).flat())
    .filter((c) => c === TABLE_PLACEHOLDER).length;

  checks.push(check('has content', paras > 0 || tables.length > 0,
    `${paras} paragraf, ${tables.length} tabel`, doc,
    doc.blocks.map((b) => b.id)));
  // A PASS cites the tables it examined (all non-empty); a FAIL cites the
  // tables with the empty cells — either way the verdict is evidence.
  checks.push(check('no empty table cells', emptyCells === 0, `${emptyCells} kosong`, doc,
    emptyCells === 0 ? tables.map((t) => t.id) : emptyCellBlocks));
  // Same for placeholders: a PASS cites the paragraphs it examined.
  checks.push(check('no unresolved blanks', blanks === 0, `${blanks} placeholder "___"`, doc,
    blanks === 0 ? allParas.map((e) => e.block.id) : blankBlocks));
  checks.push(check('page size resolves', !!(doc.page && doc.page.w && doc.page.h),
    doc.page ? `${doc.page.w}x${doc.page.h} twips` : 'no sectPr', doc, []));
  checks.push(checkTotals(doc));
  checks.push(checkDates(doc));
  checks.push(checkParties(doc));
  checks.push(checkReferences(doc));
  // Informational: pending tracked changes and unfilled table placeholders
  // are reported, never FAIL — the user sees unfinished work, the gate
  // stays honest about what it blocks on.
  checks.push(check('tracked changes pending', true,
    tracked.ins + tracked.del === 0
      ? 'tidak ada tracked change tertunda'
      : `${tracked.ins} penyisipan, ${tracked.del} penghapusan tertunda (review dengan dock review)`,
    doc, tracked.blocks));
  checks.push(check('table placeholders pending', true,
    placeholderCells === 0
      ? `tidak ada sel "${TABLE_PLACEHOLDER}"`
      : `${placeholderCells} sel "${TABLE_PLACEHOLDER}" menunggu diisi`,
    doc, tables.map((t) => t.id)));
  return checks;
}

/** Verify an already-parsed doc model. `file` is only used for reporting. */
function verifyDoc(doc, file) {
  const checks = checkDoc(doc);
  return { file: file || null, ok: checks.every((c) => c.ok), checks };
}

/** Verify a .docx file on disk: parse check + content checks. */
async function verifyFile(file) {
  const checks = [];
  let doc = null;
  try {
    const bytes = new Uint8Array(fs.readFileSync(file));
    doc = await DK.docx.parseDocx(bytes);
    checks.push({ name: 'zip + document.xml parse', ok: true, evidence: { blocks: [], sources: [] } });
  } catch (e) {
    checks.push({ name: 'zip + document.xml parse', ok: false, detail: e.message, evidence: { blocks: [], sources: [] } });
  }
  if (doc) checks.push(...checkDoc(doc));
  return { file, ok: checks.every((c) => c.ok), checks };
}

module.exports = { verifyFile, verifyDoc, checkDoc, parseNumber, parseDate, collectPartyMentions, collectReferences, tableTotalMismatches, tableGrid, amountColumn, isTotalRow, TABLE_PLACEHOLDER };
