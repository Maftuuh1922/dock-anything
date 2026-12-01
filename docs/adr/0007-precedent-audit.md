# Precedent warnings and audit are queries over the index store

Precedent warnings and cross-document audit (GLOSSARY.md: **Precedent**,
**Index**) read only the `.dock-index.json` store built by `dock index`
(ticket #11, ADR 0005). They never scan `.docx` files at query time:
the query-time inputs are the store entries plus the one document being
checked (for `dock precedent`, parsed once to extract its facts with the
same `extractFacts` the index uses, so the two can never disagree about
a party or a clause).

## Considered Options

- Scan the workspace `.docx` files on every query: always fresh, but it
  defeats the index — the exact directory scan the index exists to
  replace — and a warning would then depend on files that may have moved
  since the last index build.
- Match on free-text similarity of clause text: catches reworded clauses,
  but similarity thresholds are unexplainable ("why did this warn?") and
  produce warnings no one can trace to a source document.
- Warn on any shared party or any shared clause alone: simple, but it
  warns about documents that merely mention the same client, which is
  the false-alarm shape the ticket explicitly forbids.

## Consequences

The matching rule is conjunctive and traceable (see `lib/precedent.js`):
a past document is a precedent for a new document when it has a recorded
problem, shares a clause number with the new document, the problem is
tied to that clause (the problem's evidence blocks include the clause's
block id, or the problem detail names the clause), and kind or party is
shared. Kind is inferred from an entry (title first, then the presence
of clauses); party names are compared normalised. A document never warns
about itself. Every warning names the precedent document, its clause,
and its problem, and suggests the same clause number from a document
whose verify passed (same kind preferred, then a shared party, then the
earliest path) — or says plainly that no passing clause exists.

The audit query language is flags over the store: `--party` (normalised
name, or a substring of it, so "Senja" finds "PT Senja"), `--kind`,
`--past-due` with `--before` as the reference date (default: today), and
`--problem` (substring of a check name). The audit reports the matching
documents and the repeated patterns among them — a problem check, or a
clause number, that failed in at least two matched documents. A warning
is advisory: `dock goal` and `dock template` surface it alongside their
own result and never let it change their verdict, and a missing index
means silence there, while the dedicated `dock precedent` / `dock audit`
seams fail clearly and tell the user to run `dock index` first.
