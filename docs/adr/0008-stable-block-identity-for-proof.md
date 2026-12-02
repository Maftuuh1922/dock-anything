# Stable block identity for proof (w14:paraId anchors)

`dock/proof.json` locks block ids at build time (`dk2`, `dk3/r1c2`), but a
`.docx` carries no block ids — on parse, fresh ids came from a per-process
counter (`dk13`, `dk24`). As a result `PROOF.refsForBlock` never matched
after save/load, and `dock verify` on a file always yielded
`evidence.sources: []`, even though in-process verify cited sources
correctly. Ticket #23.

## Decision

Block identity lives in two places that are written together at save time
and read together at load time:

1. **The anchor in the XML: `w14:paraId`.** Serialize stamps one on every
   top-level paragraph (its `<w:p>` attributes, which the fidelity work
   already preserves verbatim) and on the first row of every top-level
   table (its `<w:tr>` attributes — Word assigns `w14:paraId` to rows
   too). A paragraph that already has a paraId (parsed from Word, or
   stamped by an earlier save) keeps it. The value is derived
   deterministically from the block id (`dkN` -> N as 8 lowercase hex
   digits, e.g. `00000002`; any other id hashes to the same shape), so a
   re-save stamps the same value again. The `xmlns:w14` declaration is
   added to the document root when the body uses the prefix.
2. **The map in the proof store: `doc.proof.anchors`.** `dock/proof.json`
   gains an optional `anchors: { "<paraId>": "<blockId>" }` field. The map
   — not the paraId value — is the source of truth at parse time. Parse
   restores the build-time ids from it, so proof refs, verify evidence,
   `docToSpec`, and every other id-keyed lookup match a loaded document
   exactly as they matched the built one.

Only documents that carry proof get anchors: a proof-less document
serializes byte-identically to before (no `w14:paraId` stamped, no
`dock/proof.json` part). A proof store without `anchors` (saved before
this change) still parses — its blocks keep fresh counter ids and its
refs stay unmatched, as before; no migration is needed because there is
no stable handle to recover those ids from.

Degradation is graceful, never wrong: if an anchor is lost (a rowless
table has nothing to attach one to; a paragraph edited beyond
recognition in Word gets a new paraId), that block gets a fresh id and
its refs stop matching — the same as the old behaviour — instead of
attaching to the wrong block. An anchored block always wins its id on
restore: if an earlier paragraph was deleted in Word, shifting every
counter id, the unanchored block that collided gets a fresh id. The
global id counter is advanced past every restored numeric id so a block
created later in the same process never reuses one.

## Considered Options

- **Ordinal position (Nth block / Nth table).** No XML change at all, and
  exact for a pure round-trip — but any insert/delete before the block
  (in Word or via ops) silently misattributes its sources to the wrong
  block. Wrong citations are worse than missing ones.
- **Encoding the id in `w14:paraId` alone, without the map.** The
  encoding is reversible for `dkN`, but a Word-assigned paraId is
  indistinguishable from an encoded one, so parse could not tell a
  Dock anchor from a coincidence. The map disambiguates.
- **`w:tblCaption` for table ids.** A free string inside `w:tblPr` that
  Word preserves — but it is the table's alt-text caption, so a screen
  reader would read the block id aloud, and it only covers tables. The
  first row's `w14:paraId` is the same mechanism as paragraphs and is
  invisible.
- **Bookmarks (`_Dock_dk2`) wrapping each block.** Preserved as inlines,
  but visible in Word's UI, noisy in the XML, and awkward for tables
  (a bookmark has to live inside a cell paragraph, not on the table).
- **Content fingerprint (text hash) as the key.** Breaks the moment the
  user edits the text, and duplicate paragraphs ("Pendahuluan." twice)
  collide. An anchor must be independent of content.
- **Stable ids in the model only (never write them out).** Impossible:
  the model is rebuilt from the XML on every load, so an id that is
  never written down cannot survive the load.

## Consequences

- `engine/docx.js` owns the anchor: `ensureAnchors` at serialize time,
  `restoreBlockIds` at parse time, both behind the one seam every save
  and load path already uses — CLI, MCP, REST, chat and the editor all
  get stable ids with no call-site changes. `lib/proof.js` owns the
  `anchors` field's shape (documented there); its lookup functions are
  unchanged because the ids they are given now match.
- Proof refs survive save/load, a second round-trip, and deletion of an
  earlier block in Word — covered by `tests/proof.test.mjs` (ticket #23
  section) through the `dock verify` / `verifyFile` / `parseDocx` /
  `docToSpec` seams.
- Bindings are unaffected: they key off locators (index + style/header +
  text fingerprint), not block ids, because ids are not persisted for
  blocks without proof — that design still stands.
- `docs/engine/docx.js` is build output copied from `engine/` by
  `scripts/build-site.cjs`; it refreshes on the next site build, it is
  not edited by hand.
