# Bindings ride with the document

A **Binding** (GLOSSARY.md: a block → data source mapping) is stored inside
the `.docx` package as its own part, `dock/bindings.json`, next to the proof
part `dock/proof.json`. It is not stored in the project file (`.dock.json`),
not in a sidecar file, and not only in the spec: a bound document must stay
bound when it is copied, emailed, or opened without its project.

## Considered Options

- **Project file (`.dock.json`)**: bindings live next to the snapshot
  history. Fails the moment the `.docx` travels without its project, and a
  document opened with `dock document open` would silently lose its live
  data.
- **Spec only**: bindings exist at `dock generate` time. A document bound
  after generation — the normal case, the user binds a cell in a document
  they already have — has nowhere to put them.
- **A sidecar file (`faktur.bindings.json`)**: a second file to lose, and
  every command would need to know to carry it along.
- **Inside the `.docx` as `dock/bindings.json`**: the document carries its
  own bindings; every command already preserves unknown parts on
  save (serializeDocx copies all entries), so bindings survive writer
  edits, review, and replace for free.

## Consequences

The binding store is owned by `lib/bindings.js`, which reads and writes the
part through `doc.entries` — the engine needs no change. The store shape is
`{ version: 1, bindings: [{ blockId, target, source, boundAt, lastValue }] }`;
a source is `{ kind: "json"|"csv"|"url"|"command", ref, path? | row?, column? }`.

Block ids are not persisted in the `.docx` (a parse assigns fresh sequential
ids), so an id alone would silently re-target a binding after a block is
inserted or removed above it. Each binding therefore also carries a
**target locator** — index + style/header + the text the block held — and
refresh trusts a block only when its fingerprint matches. A binding whose
target cannot be placed exactly is reported as orphaned, never guessed.

Every bind/refresh also records the binding's source in the proof store
(`lib/proof.js`, ADR 0003), so a verify report can cite the data source
behind a number.
