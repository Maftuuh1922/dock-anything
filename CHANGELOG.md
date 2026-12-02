# Changelog

## Unreleased

### Fixed — responsive editor app (`editor/dock-anything.js`, `demo/index.html`)
- **Fit-to-width**: the page scales down so its full width is visible on narrow
  screens (43% at 390px, 89% at 768px) instead of showing only the middle slice;
  the canvas is centred on the fitted page. A manual zoom (slider, +/−, `dock`
  `setZoom`) always wins; clicking the zoom % label fits again. Zoom range is now
  25–200% (`api.fitToWidth` is public; re-fits on canvas resize via ResizeObserver).
- **AI Chat reachable on mobile**: the ≤820px media query hid every title-bar
  button, including the chat toggle — it now stays visible as an icon-only button.
- **Ribbon scroll hint**: the ribbon's right edge fades (mask) while groups hide
  off-screen, refreshed on scroll, tab switch, and resize.
- **44px touch targets at ≤820px**: ribbon/title-bar/status-bar buttons, selects,
  tabs, style chips, menu rows, and chat/dialog inputs (one `--dk-touch` variable);
  title-bar grows to 48px, status-bar to 44px min, zoom slider shrinks to 64px so
  it still fits. Dense picker grids (colour swatches and table cells, 28px) get a
  smaller bump — 44px cells would make the 8×8 table picker wider than a 390px
  viewport.
- **Find dialog**: inputs no longer stick out 12px (border-box) and the dialog
  moved from the scrolling canvas to the editor shell, so fit-to-width's canvas
  scroll no longer pushes it off-screen; its top tracks the canvas below the ribbon.
- **Modal card**: `width:min(420px, calc(100% - 32px))` with a 280px minimum and a
  `max-height:calc(100% - 32px)` scroll cap, so a short modal no longer renders as
  a 127px sliver on a phone.
- **Demo page**: `.wrap` padding 12px → 8px at ≤820px.

Measured with headless Firefox + an audit harness (before → after): page left
edge −213px → +20px at 390px (page fully visible, 351px wide at 43%) and −24px →
+21px at 768px (726px at 89%); 100% at 1024/1440; page `overflowX` 0 and elements
out of viewport 0 at all four widths. (The fitted page keeps a layout
`scrollWidth` of 825px vs a 364px canvas — the (100/zoom)% wrapper the scale
needs — so the canvas is centred on it; that is by design, not overflow.)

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