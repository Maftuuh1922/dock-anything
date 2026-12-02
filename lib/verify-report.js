/*
 * DockAnything — verify evidence report rendering (Fase 2, ticket #6).
 *
 * The single place that knows how Evidence is rendered for humans, so
 * every seam that shows a verify result agrees: `dock verify`, `dock
 * generate`, `dock chat`, and the chat summary that REST and MCP return
 * as the error string. One module, one citation format:
 *
 *   [bukti: blok b1, b2; sumber: po.csv:row 3]
 *
 * "blok" lists the block ids behind the verdict, "sumber" the source
 * references (GLOSSARY.md: Evidence is the Block(s) or Source(s) a Check
 * cites). A document-level check (zip parse, page size) cites no block
 * and no source — the report shows that as `[bukti: —]` instead of
 * silently dropping the citation, so absence is visible, not hidden.
 *
 * Long block lists are truncated for human lines (first 5 + "+N lagi");
 * the machine shape is untouched — `--json`, REST and MCP return the
 * checks with their full `evidence: { blocks, sources }` verbatim.
 *
 * Zero runtime dependencies.
 */
'use strict';

const MAX_BLOCKS = 5;

/**
 * Render one check's evidence as a human citation.
 * `blok b1, b2; sumber: po.csv:row 3`, or `—` when the check cites
 * neither a block nor a source. `maxBlocks` bounds the block list for
 * readability; the full list stays in the JSON output.
 */
function formatEvidence(evidence, maxBlocks) {
  const blocks = (evidence && Array.isArray(evidence.blocks)) ? evidence.blocks : [];
  const sources = (evidence && Array.isArray(evidence.sources)) ? evidence.sources : [];
  const limit = Number.isInteger(maxBlocks) && maxBlocks > 0 ? maxBlocks : MAX_BLOCKS;
  const parts = [];
  if (blocks.length) {
    const shown = blocks.slice(0, limit);
    const rest = blocks.length - shown.length;
    parts.push('blok ' + shown.join(', ') + (rest > 0 ? ` (+${rest} lagi)` : ''));
  }
  if (sources.length) parts.push('sumber: ' + sources.join(', '));
  return parts.length ? parts.join('; ') : '—';
}

/** One check as one human line: status, name, detail, evidence citation. */
function formatCheck(c) {
  const status = c.ok ? 'ok  ' : 'FAIL';
  const line = `  ${status} ${c.name}${c.detail ? ' — ' + c.detail : ''}`;
  return `${line} [bukti: ${formatEvidence(c.evidence)}]`;
}

/** A whole verify result as human text: PASS/FAIL header + one line per check. */
function formatReport(result) {
  const header = `${result.ok ? 'PASS' : 'FAIL'} ${result.file || ''}`.trimEnd();
  return [header, ...(result.checks || []).map(formatCheck)].join('\n');
}

/**
 * One-line summary of a verify result. PASS stays `verify: PASS`; on
 * FAIL every failing check names its detail and its evidence, so the
 * exact block to fix is in the line itself.
 */
function verifySummary(verify) {
  const failed = (verify.checks || []).filter((c) => !c.ok);
  if (verify.ok) return 'verify: PASS';
  return 'verify: FAIL — ' + failed.map((c) =>
    `${c.name}${c.detail ? ' (' + c.detail + ')' : ''} [bukti: ${formatEvidence(c.evidence)}]`).join('; ');
}

module.exports = { formatEvidence, formatCheck, formatReport, verifySummary, MAX_BLOCKS };
