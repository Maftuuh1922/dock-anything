# Index store is one JSON file, rebuilt incrementally by hash

The organisational memory index (GLOSSARY.md: **Index**) is a single
JSON file, `.dock-index.json` at the workspace root (overridable with
`dock index --out`), owned by `lib/index.js`. One entry per `.docx` in
the workspace, sorted by workspace-relative path:

- identity: `path`, `bytes`, `sha256`, `mtimeMs`, `indexedAt`
- facts: `title`, `content` (full effective text), counts (`blocks`,
  `paragraphs`, `tables`, `words`), `parties`, `dates` (ISO + `issue` /
  `due` / `null` label), `clauses` (number, kind, text, block id),
  `references`
- verification: the full `verify` result (same checks `dock verify`
  reports, including the zip-parse check) and `problems` — the failing
  checks of the latest run, i.e. the document's past problems

## Considered Options

- SQLite / embedded DB: queryable, but a new dependency and a binary
  file an agent cannot read back without tooling. The index is meant to
  be read by agents and humans alike; JSON is the format they already
  read.
- One file per document: simpler writes, but re-indexing and audit
  queries then need a directory scan — the exact thing the index exists
  to replace.
- Full re-index every run: simpler, but slow on a large workspace and
  it erases the `indexedAt` of untouched documents, so "what changed
  since last time" stops being answerable.

## Consequences

Re-indexing is incremental by SHA-256: an unchanged file's entry is
kept verbatim, a changed or new file is re-indexed, a removed file's
entry drops out — no stale entries. A file that cannot be parsed is
still recorded, with `verify: null`, a `parseError`, and a `problems`
entry, so the index never silently drops a file it saw. The store is
written atomically (tmp file + rename).

The query language over the store is NOT settled here: precedent
warnings and cross-document audit are ticket #12, which reads this
store and settles how questions are asked of it.
