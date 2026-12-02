# Changelog

## Unreleased

### Added
- **npm packaging** (`package.json`, `.npmignore`, `tests/npm-package.test.mjs`): the published tarball now contains every file `dock` reads at runtime — `demo/` (the page `dock serve` serves at `/` and `/doc`), `dist/dock-anything.embed.js` (served at `/dock-anything.embed.js`), and `site/` (`dock build` reads it via `scripts/build-site.cjs`); previously all three were missing from the tarball, so a global npm install served a broken editor. `dist/*.tgz` stays out, and the stale committed `dist/dock-anything-1.5.0.tgz` is removed. `prepublishOnly` runs the packaging test, which fails if any runtime file is dropped from `files`. Publish guide in README ("Publishing to npm (owner only)"); publishing itself is owner-only and has not been done.
- **`dock update` / `dock update --check`** (`lib/update.js`, `tests/update.test.mjs`): one-command self-update to the latest GitHub release — a git checkout updates with `git pull --ff-only` (master/main only), a global install updates from the release `.tgz` asset or a shallow clone of the tag (`npm pack` + `npm i -g --prefix` into the prefix the install came from); the new binary is verified (`--version`) before success is reported, and a failed verification rolls the old install back; `--check` only reports; an unknown install kind or a failed step refuses with the manual equivalent. User data is never touched. The package is not on the npm registry, so `npm install -g dock-anything@latest` is never attempted. Real sample outputs: `examples/update-sample.md`.
- **Universal import** (`lib/import.js`, `dock import`, MCP `dock_import`,
  `POST /api/v1/import`, editor Open): PDF, DOCX, ODT, RTF, DOC (legacy),
  TXT, MD, CSV, HTML → satu `.docx` yang bersih dan terverifikasi. Format
  dikenali dari magic bytes; `md`/`txt`/`csv`/`html` diparse engine,
  `docx` passthrough byte-identik, `pdf`/`odt`/`rtf`/`doc` lewat LibreOffice
  headless (eksternal, opsional — core tetap zero-dependency). Output hanya
  ditulis bila verify PASS; bila FAIL, tidak ada file dan laporan menyebut
  check yang gagal (`--force` untuk tetap menulis). Tanpa LibreOffice,
  import format tersebut gagal dengan pesan yang jelas (CLI exit 1, REST
  501, MCP `isError`). Format bisa dipaksa dengan `--from` (juga untuk file
  tanpa ekstensi); output yang sama dengan input ditolak; import yang tidak
  menghasilkan teks/tabel/gambar (mis. PDF hasil scan) ditolak — bukan
  dokumen kosong yang diklaim berhasil.
- **Engine: `word/styles.xml` untuk dokumen buatan engine** (`engine/docx.js`
  `ensureStyles`, dipanggil dari `server/blocks.js` `newDoc` dan `bin/dock.js`
  `blankDoc`, yang dipakai `dock template` dan `dock document new`): dokumen yang
  dibangun engine kini mendefinisikan style yang dirujuknya (Normal, Title,
  Heading1–3), sehingga Word/LibreOffice tidak lagi menjatuhkan heading ke
  Normal saat round-trip. Rel styles memakai id stabil `rIdStyles` agar
  tidak menggeser penomoran rel konten (`rId1`, `rId2`, …). Dokumen yang
  diparse tidak berubah — serialize tidak pernah menambah part ini.
- **Engine: teks di dalam text box terbaca** (`engine/docx.js`): paragraf
  yang isinya hanya text box (`w:txbxContent`, seperti hasil import PDF
  LibreOffice) kini menampilkan paragraf-paragraf box-nya (Choice yang berisi
  box, atau Fallback bila Choice kosong — bukan keduanya), termasuk tabel di
  dalam box, tanpa paragraf kosong sisa wrapper-nya. Run yang hanya spasi
  tidak dihitung sebagai isi.
- **One-click auto-connect for AI providers** (`editor/dock-anything.js`,
  `lib/ai-providers.js`, `POST /api/v1/settings/ai/test`): clicking a
  provider card now connects by itself — Dock probes the provider
  first (`GET {baseUrl}/models`) and switches the brain only when the
  probe passes; a failed probe leaves the old brain active and reports
  the reason. A provider without a stored key asks for it once inline
  — paste it, press Enter, and it connects automatically, no extra
  click. An unreachable local server (Hermes gateway / OpenCode Bridge
  not running) is reported as `unreachable` with a plain-language
  reason ("cannot reach … — is the server running?") and the
  provider's run command is shown next to the error. **Test
  connection** / **Save** stay as secondary options: Test checks
  whatever the form shows without switching, Save stores the form
  as-is.
- **One-click AI brain switching + Claude preset** (`lib/ai-providers.js`,
  Settings → AI in the editor, `server/chat.js`, `dock ai`,
  `GET`/`POST /api/v1/settings/ai`): every provider is a card — one
  click makes it the brain, no separate Save step; each provider keeps
  its own base URL, model and API key in
  `~/.config/dock-anything/config.json` (mode `0600`), so switching
  back needs no retyping (the flat fields still mirror the active
  provider for backward compatibility). New **Claude (Anthropic)**
  preset (`claude-sonnet-5-5`, model editable): Dock calls the native
  Anthropic Messages API (`POST /v1/messages`, `x-api-key` +
  `anthropic-version`, system prompt as a top-level field, text
  content blocks) — not the OpenAI-compatible path — and **Test
  connection** probes it the same way (`GET /v1/models` with
  `x-api-key`). Claude has no JSON mode, so Dock asks for JSON in the
  system prompt and parses leniently, like Hermes. Precedence change
  (deliberate): settings saved in Settings for a provider now win
  over the matching `DOCK_AI_*` env vars; env vars apply where
  nothing is saved for that provider, and `DOCK_AI_PROVIDER` still
  selects the provider when set — so a lingering `DOCK_AI_API_KEY`
  can no longer send the wrong provider's key after a one-click
  switch. When `DOCK_AI_PROVIDER` is set, a card click still saves
  the choice but the editor reports that the active brain stays the
  env provider.
- **AI provider settings** (`lib/ai-providers.js`, Settings → AI in the
  editor, `dock ai`, `GET`/`POST /api/v1/settings/ai`,
  `POST /api/v1/settings/ai/test`): provider presets — OpenAI, Hermes
  (Nous, local API server on `localhost:8642`), OpenCode (via the
  community Bridge on `127.0.0.1:8080`), Custom (any OpenAI-compatible
  server) — with base URL, model, and API key; **Test connection** really
  probes the provider (`GET {baseUrl}/models`) and reports ok + the model
  list or the failure reason; saving stores the key in
  `~/.config/dock-anything/config.json` (mode `0600`) and the next chat
  uses the saved provider — the key is never returned, logged, or stored
  in the browser. Hermes and OpenCode answer in plain text, so Dock sends
  no `response_format` for them and parses replies leniently. Env vars
  (`DOCK_AI_PROVIDER`, `DOCK_AI_BASE_URL`, `DOCK_AI_MODEL`,
  `DOCK_AI_API_KEY`): `DOCK_AI_PROVIDER` always selects the provider;
  for the other fields, saved Settings win over the matching env var,
  and env vars apply where nothing is saved for that provider (see the
  one-click switching entry above).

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