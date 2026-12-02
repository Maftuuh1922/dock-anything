# Changelog

## Unreleased — `feat/new-file-canvas` (branch, not merged)

### Added
- **New file in the editor** (`editor/dock-anything.js`, `api.newDocument()`): File →
  New (blank) and File → New from Template (the eight built-in templates via
  `GET /api/v1/templates` + `POST /api/v1/templates/<name>`); dirty check with
  Save / Discard / Cancel; undo/redo, chat, selection, dirty flag and title
  reset; `dock:new` event. **Save waits for the save to actually land** — a
  failed save keeps the old document (still dirty) instead of discarding it.
  The template title comes from the server filename, which is the slug of
  the template title (e.g. invoice → `faktur.docx`). CLI `dock new` verified
  end-to-end (blank `.docx`, `dock verify` PASS).
- **Find / Search that works end-to-end** (Ctrl+F, Ctrl+H, title-bar Search):
  Find Next / Previous with wrap-around, highlight of all matches (current
  one distinct), match count (`n / N`), live highlight while typing, Replace
  (current match only) and Replace All (reports `Replaced N`); the highlight
  never changes the model. Engine ops `DK.ops.findInDoc` + `DK.ops.replaceRange`.
  In Reviewing mode, Replace records the change as tracked: the insertion is
  marked and the replaced text is kept as a tracked deletion.
- **Dead buttons wired**: title-bar Search (opens Find), Comments (panel:
  list + add a comment at the caret), Editing mode (Editing / Reviewing
  switch for track changes), Share (copies the page link, or shows it when
  the clipboard is unavailable); Help → Shortcuts now shows the real
  shortcut list.
- **Insert → References**: Footnote (prompt for the text), Link (applies to
  the selection, or inserts the URL as a linked run in an empty paragraph),
  Table of Contents (inserts when missing, rebuilds when present).
- **Subtitle style chip** in the Home → Styles gallery.

### Fixed
- **Ctrl+A (select all) did nothing** when the caret was not inside a
  paragraph (e.g. focus on the canvas/shell): it now selects the whole
  document from anywhere inside the editor, and never hijacks Ctrl+A typed
  inside a form field (Find/Replace inputs, chat input, textareas).
- **Typing in the Find dialog marked the document dirty**: the canvas input
  handler now ignores input events that do not come from a paragraph.
- **Find dialog inputs were built with innerHTML** (untestable, and the
  `instanceof HTMLElement` target check broke on icon clicks): the dialog is
  now built from real nodes with a duck-typed target check.
- **Replace dropped footnote/comment markers** (`engine/ops.js`): the run
  filter in `replaceRange`/`replaceInParagraph` discarded marker runs
  anywhere in the paragraph. Atomic runs (markers, images, field runs) are
  now preserved, and a replacement run never inherits marker fields.
- **Find and Replace All searched different text**: Find counted tracked
  insertions, Replace All skipped them (and a replacement containing the
  query looped until the guard). All three paths now share one visible-text
  definition (`visibleFlat`); Replace All never re-finds its own replacement.
- **Find highlights landed on the wrong characters** in list paragraphs
  (the "1." label counted), paragraphs with tracked deletions, and
  paragraphs with footnote/comment markers: the highlighter now skips those
  subtrees.
- **Backdrop click on the dirty-check modal left `newDocument()`'s promise
  pending forever**: dismissing the modal now resolves the promise with
  `false`, like Cancel.
- **New left stale Find state behind** (open dialog, query, `n / N` count,
  matches pointing at old block ids): `applyNewDoc` now closes Find and
  clears the query.
- **Link on an empty paragraph dropped footnote markers** it held: marker
  runs are now kept alongside the linked URL run.
- Template list is cached after the first successful load (a failed load is
  never cached, so the next open retries); the template filename honours
  RFC 5987 `filename*` for non-ASCII names; the title-bar Search pill is
  keyboard-accessible (Enter/Space).

### Known limitations (not in this branch)

- Find covers body paragraphs (tables included) only — not headers, footers
  or footnotes. No regex / case-sensitive / whole-word options yet.
- **Deferred — feasible, real work, not in this branch:** mail merge,
  bibliography/citations, captions/cross-references/index, content controls
  (`w:sdt`) as a model, threaded comments, themes/font-table management,
  styles management beyond the presets, multi-section headers/footers,
  multi-column layout, shapes/text boxes/WordArt, equations (OMML render and
  edit), spelling/grammar check, Find in headers/footers/footnotes,
  regex/case-sensitive/whole-word search, print preview, compare/combine
  documents.
- **Not feasible in Dock's scope:** macros/VBA (would need a scripting
  engine plus a security sandbox — a different product), SmartArt/charts (no
  drawingML chart model or chart renderer; images are supported, charts are
  not). Unmodeled OOXML is preserved byte-for-byte on round-trip (fidelity
  gate still 121/121).

## 1.6.0 — 2026-12-02

Released 2026-12-02 (merged from `feat/v1.6.0-roadmap`).

### Added
- **Goal loop** (`lib/goal.js`, `dock goal`, MCP `dock_generate` with `goal`, `POST /api/v1/goal`):
  generate → verify → fix → verify until PASS or the iteration limit, with a final
  report naming remaining placeholders, human decisions, and template assumptions.
- **AI chat while editing** (`server/chat.js`, editor sidebar, `dock chat`, MCP `dock_chat`,
  `POST /api/v1/chat`): OpenAI-compatible provider (`DOCK_AI_API_KEY`, never logged) or
  deterministic local mode; edits land as tracked changes and are verified before saving.
- **Proof chain** (`lib/proof.js`, `lib/verify.js`, `lib/verify-report.js`): provenance for
  numbers and clauses; verify cross-checks totals, dates, party names, reference numbers;
  every check cites its evidence (`[bukti: blok …; sumber: …]`); block identity survives
  .docx round-trips via `w14:paraId` anchors.
- **Live documents** (`lib/bindings.js`, `dock bind` / `dock refresh`, MCP `dock_bind` /
  `dock_refresh`, `POST /api/v1/bind` / `/refresh`): paragraphs and table cells bound to
  JSON/CSV/URL/command sources; refresh updates derived documents and re-verifies (a FAIL
  is reported, never written).
- **Negotiation** (`lib/negotiate.js`, `dock negotiate`, MCP `dock_negotiate`): two agents
  redline two drafts toward the middle inside human-set bounds; the final diff is tracked
  changes for `dock review`.
- **Editorial board** (`lib/board.js`, `dock board`, MCP `dock_board`): drafter, fact, legal
  and style review one document; safe fixes are tracked changes; a role whose fixes break
  verify is rolled back.
- **Organisational memory** (`lib/index.js`, `dock index`; `lib/precedent.js`, `dock precedent` /
  `dock audit`): index of every document (content, parties, dates, clauses, verify results,
  past problems) + precedent warnings ("a contract like this had trouble in clause 7").
- **Full OOXML** (engine + `tests/ooxml-parts.test.mjs`): images, headers/footers, footnotes,
  table of contents and comments as first-class model content; `dock export pdf` via
  LibreOffice headless (optional, external renderer — core stays zero-dependency).
- **Embeddable SDK** (`editor/embed.js` → `dist/dock-anything.embed.js`,
  `<dock-anything-editor>`, iframe mode, `dock embed`): one line puts the editor in your
  SaaS; see `docs/embed.md`.
- **Per-tenant API keys** (`lib/tenant.js`, `dock keys create|list|revoke`): one key per
  tenant, separately revocable; enforcement turns on with the first key; a tenant key never
  reads another tenant's workspace (REST, embed, MCP).
- **OpenAPI + clients**: `GET /api/v1/openapi.json` covers the whole v1.6.0 API (every
  operation with an operationId, tenant-key security schemes); minimal clients in
  `examples/clients/` (JS, Python, PHP, Go, cURL).
- **Website**: 7 GPT artworks in the Hermes style, Hermes layout (hero two columns,
  feature grid, Platform/Editor section with a real editor screenshot, 3-step How-it-works),
  stats strip updated to real numbers.
- **README**: "editor dokumen di browser, versi Dock" positioning, one-package list
  (CLI + MCP + REST + agent kit + AI chat + embeddable SDK + prompt pack), and a
  test-results section with real numbers from this release's runs.

### Fixed
- **Upload fidelity (gate before this release)**: documents now round-trip losslessly —
  pass-through for untouched ZIP entries and XML (fidelity suite 121/121); the editor
  preview shows the uploaded document as it is.
- **Final code review (#21)**: verify no longer treats ordinary words ("Nota",
  "Kontrak") as reference numbers (a duplicate "TA"/"KERJA" false FAIL is gone, a
  real duplicate "No. 123" is still caught); the editorial board resolves
  table-cell sources by block id, not table position (a source on a later table
  no longer hides an unsourced number in an earlier one); `dock refresh --all`
  refreshes every document in the workspace (spec story 17); a table spec with
  "headers" fails loudly with a hint instead of silently dropping the header row;
  `npm test` now runs every suite (708 checks).
- Footnote marker inside `word/footnotes.xml` is `<w:footnoteRef/>` (was
  `<w:footnoteReference>`), so LibreOffice 24.2 loads footnote documents again.
- `dock generate` with a `header` table field, `insert_table` empty cells, and the
  `w:ins` id collision are fixed; verify semantics are unified (effective text) across
  CLI, chat, MCP and REST.

### Tests
- 708 checks passing, 0 failing (all via `npm test`), e2e SKIP (no
  Playwright/Chromium in this environment). See README "Tests".


## 1.5.0 — 2026-12-01

### Added
- **Prompt pack** (`prompts/`): `system.md` (full agent prompt), `agents.md`, `skill.md`,
  `tasks.md` (8 paste-ready tasks), `platforms.md` (9 platforms), `README.md`.
- `GET /api/v1/prompts` and `GET /api/v1/prompts/<name>` — agents can fetch their own prompt.
- `install.sh` — one-line installer (downloads the latest release asset, `npm i -g`, verifies the binary).
- `Dockerfile` — `node:22-alpine`, health check, honours `PORT`/`HOST`.
- `dock kit` now writes the real prompt files instead of inline text.

### Fixed
- `dock serve` binds `HOST` (default `127.0.0.1`); containers work with `HOST=0.0.0.0`.
- Docker image ships `prompts/` so `/api/v1/prompts` is not empty.


## 1.4.0 — 2026-12-01

### Added
- **REST API** (`server/api.js`, `server/blocks.js`): `POST /api/v1/render` (docx · html · md · json),
  `POST /api/v1/convert` (md · csv · html · txt → document), `POST /api/v1/batch` (100 docs → zip),
  `GET /api/v1/templates`, `POST /api/v1/templates/<name>`, `GET /api/v1/schema`, `GET /api/v1/openapi.json`.
- **Block model**: one JSON spec (title, subtitle, heading, paragraph, list, table, pagebreak, spacer)
  renders to every format, and parses back from Markdown, CSV, HTML and text.
- **8 templates** (`server/templates.js`): invoice, surat, laporan, cv, proposal, notulen, kontrak, sop.
- **CLI**: `dock template`, `dock structure --json`, `dock preview`, `dock verify --json`, `dock kit`
  (writes AGENTS.md + `.agent/skills/dock-anything/SKILL.md` + `.mcp.json`).
- **MCP `dock_generate`** — agents can create a document from a block spec (15 tools total).
- Landing page: API section, template/agent-kit blocks, renumbered sections.

### Fixed
- Ribbon popovers (font colour, highlighting, lists, tables, margins, orientation, size) were mounted
  inside `.dock-ribbon` and clipped by its `overflow`, so they appeared hidden behind the canvas.
  They now mount on the dock root, clamp to the dock width, and ignore zero-size anchors.
- `toMarkdown`/`toHtml` now detect a parsed document (entries Map) instead of rebuilding it.

## 1.3.0 — 2026-12-01

### Added
- `dock` CLI: `serve`, `mcp`, `build`, `new`, `text`, `check`, `replace`, `version`.
- Landing page (`site/` → `docs/`) with a Hermes-derived red design system: Oswald display
  type (self-hosted), full-bleed red hero, paper sections, terminal blocks, scroll reveals.
- Hero line art generated by code (`scripts/make-art.mjs` → `site/art/hero.svg`) with
  self-contained SVG animations and `prefers-reduced-motion` support.
- Logo mark (`site/art/logo.svg`) used in the nav and as the favicon.
- "Bintang" menu + star band with a live GitHub star count.
- Responsive layout down to 390 px, including the embedded editor (ribbon scroll, hidden
  chrome) and horizontally scrollable tool table.
- Art/logo prompt gallery: `site/art/PROMPTS.md`.
- `tests/site.test.mjs` (landing page + responsive) and `tests/live.test.mjs` (published site).

### Changed
- Word-style editor: ribbon tabs (Home/Insert/Layout/Review/Help), font family and size,
  paragraph alignment/spacing/indent/shading, real OOXML bullets and numbering, table
  insertion, page setup (margins/orientation/Letter/A4), pagination, status bar and zoom.
- MCP server grew from 10 to 14 tools (`dock_set_paragraph`, `dock_set_list`,
  `dock_insert_table`, `dock_set_page`).

### Fixed
- `replaceInDoc` with `all:false` no longer replaces every occurrence.
- `setPage` swaps width/height when orientation and size are given together.
- Editor toolbar buttons keep the text selection (mousedown prevented).
- Mobile: ribbon/title bar no longer force the page to scroll horizontally.

## 1.2.0
- First packaged version: engine, editor, MCP server, HTTP server, demo, tests.

## 1.0.0
- Initial commit: own ZIP/XML/DOCX engine and tests.