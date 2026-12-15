# Changelog

## 2.1.1 — 2026-12-15

### Docs & npm Package Polish
- **Fresh v2.1 Word Fluent UI screenshots:** Regenerated `readme-editor.png` (Word Blue Fluent Title Bar, Ribbon, Horizontal Ruler, Track Changes, SDT Fields), `readme-hermes-chat-dark.png`, `readme-hermes-chat-light.png`, and `readme-hermes-chat-popover.png` from the live v2.1 build.
- **npm README compatibility:** Switched all README images and documentation links (`CHANGELOG.md`, `LICENSE`) to absolute GitHub URLs so every image and link renders cleanly on both npmjs.com and GitHub, replaced raw HTML tables with clean Markdown tables, and synced bundle size (`182.3 KB gzip`) and test counts (`1,186 passing`).

## 2.1.0 — 2026-12-15

### Added
- **Authentic Microsoft Word (Office 365 / Fluent) Editor UI & Horizontal Ruler** (`editor/dock-anything.js`, `demo/index.html`):
  - Iconic Word royal-blue Title Bar with Quick Access Toolbar (`Save`, `Undo`, `Redo`), centered Tell-Me Search bar with magnifying glass icon, compact utility icons, and right-aligned collaboration pill cluster (`Comments`, `Editing ▾`, `Share ▾`).
  - Floating white rounded Fluent Ribbon card with zero horizontal overflow, authentic 5-group `Home` layout (`Clipboard` with tall `Paste ▾` + labeled `Cut`/`Copy`/`Format Painter`, `Font` with custom Fluent dropdown arrows & eraser Clear Formatting icon, `Paragraph` with working **`¶` Show/Hide formatting marks**, WYSIWYG `AaBbCc` **Styles Gallery** with `▲`/`▼`/`⏷` scroll/more controls, and `Editing`), plus Ribbon collapse toggle (`⌃`).
  - True Microsoft Word Horizontal Ruler: left tab-stop box (`└`), `0`-at-margin centimeter scale with `0.25 cm` / `0.5 cm` ticks, classic pentagon/triangle First-Line / Hanging / Left & Right indent handles, drag-to-resize page margins, and pixel-aligned placement inside the document column (never floats over the AI Chat sidebar).
  - Status Bar upgrades: proofing checkmark indicator, Read Mode / Print Layout / Web Layout view switchers, sleek custom Fluent zoom slider, and **`Dark Page / White Page`** toggle in Dark Mode with automatic contrast remapping for headings, body text, bullets, pilcrows, and tracked changes.
- **1-Click In-Place Auto-Update & Update Notifications** (`lib/update.js`, `server/api.js`, `server/http.js`, `bin/dock.js`, `editor/dock-anything.js`, `.github/workflows/release-binaries.yml`):
  - Non-blocking release check with 6-hour cache at `~/.config/dock-anything/update-cache.json` (offline-safe, opt-out via `DOCK_NO_UPDATE_CHECK=1`).
  - Subtle 1-line CLI update notice when a newer release is available.
  - REST endpoints `GET /api/v1/update/status` (`?force=1`) and `POST /api/v1/update/apply` with automatic graceful server restart hook (`server/http.js`).
  - Title bar Update Notification Pill (`↑ vX.Y.Z`) and 4-step interactive Update Modal (Detect → Install in-place without touching documents or AI config → Verify → Auto-restart & reload).
  - GitHub Release workflow now attaches the pre-packed npm tarball (`dock-anything-<version>.tgz`) alongside Linux/macOS/Windows SEA native binaries for fast ~2s in-place `dock update`.

### Fixed
- Track Changes left-margin red revision bars now align in a single vertical column in the outer left margin without colliding with bullet dots.
- Windows SEA native binary shebang stripping (CRLF-safe) in `scripts/build-binary.cjs` and PHP SDK CI check in `.github/workflows/ci-multilang.yml`.
- Added 3 unit tests for `getUpdateStatus` (6-hour cache hit/force refresh, `DOCK_NO_UPDATE_CHECK=1`, offline fallback) — **1,186 checks passing, 0 failing across 32 suites**.

## 2.0.0 — 2026-12-14

### Added
- **Hermes Desktop-Class AI Chat UI** (`editor/dock-anything.js`): obsidian dark (`#0b0d14`) & crisp light (`#ffffff`) themes, borderless assistant responses, single-line tool execution timeline rows with emerald checkmarks (`✓`), collapsible step traces & millisecond telemetry, unified 2-row floating composer with model switcher (`Offline Agent ⌄`), effort selector (`Low`/`Med`/`High`), stateful circular send button, and floating `/` Slash Command & Skills Popover with keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`).
- **44 Native AI Agent Tools + 5 Built-in Skills** (`server/chat.js` & browser standalone parity): expanded agent toolkit to 44 tools (`AGENT_TOOLS`) and 31 mutating ops (tables, threaded comments reply/resolve, footnotes, bookmarks, TOC, page setup, watermarks, SDT fields, mail-merge, crypto seal, PDF export), 5 built-in workflow skills (`contract-review`, `mail-merge-seal`, `executive-polish`, `compliance-audit`, `table-analytics`), slash commands (`/tools`, `/review`, `/skill <name>`, `/toc`, `/landscape`, `/portrait`), multi-turn native tool calling (OpenAI/Hermes/Ollama/Gemini/OpenRouter/Groq/DeepSeek `tool_calls` + Anthropic Claude `tool_use`), and an autonomous `verifyDoc` self-repair loop.
- **35-Tool MCP Server + Resources & Prompts** (`server/mcp.js`): expanded MCP surface to 35 tools (adding `dock_doc_api`, `dock_mail_merge`, `dock_seal_sign`, `dock_seal_verify`, `dock_export_pdf`, `dock_watermark`, `dock_field`, `dock_compare`), MCP Resources (`dock://workspace`, `dock://file/<name>`), MCP Prompts (`contract_review`, `mail_merge_and_seal`, `redline_compare`), and `dock mcp --hermes` ready-to-paste Hermes YAML generator.
- **Canonical SuperDoc-Class Document API** (`engine/doc-api.js`, `index.js`, `index.mjs`, `types/index.d.ts`): deterministic `Query -> Target -> Mutate -> Receipt` API with stale-target revision conflict protection (`STALE_TARGET`), 3 editing modes (`editing`, `suggesting`, `viewing`), per-change tracked changes (`w:ins`/`w:del`), threaded comments, bookmarks, watermarks, redline `compareWith`, and `createAgentToolkit()` exporters for OpenAI/Anthropic/Vercel AI SDK.
- **Pure-JS Native PDF 1.4 Writer** (`engine/pdf-writer.js`): zero-dependency offline PDF 1.4 generator (`doc.export.toPdf()`, `editor.exportPdf()`, `dock pdf <file> --native`, MCP `dock_export_pdf`) supporting pagination, styled tables, diagonal watermarks, signatures, and cryptographic seal footers across Browser, Node, SEA binary, and all 6 language SDKs.
- **Enterprise Mail-Merge & Tamper-Evident Cryptographic Seal** (`engine/doc-api.js`): `doc.renderTemplate(data)` supporting nested `{{client.name}}`, table row loops `{{#each items}}...{{/each}}`, block loops, and `{{#if}}`/`{{#unless}}` conditionals; pure-JS Ed25519 + SHA-256 tamper-evident audit seal persisted in `dock/audit-seal.json` (`doc.seal.sign()`, `doc.seal.verify()`, `dock seal`, `dock verify-seal`).
- **5 Interactive OOXML Content Control (SDT) Widgets** (`editor/dock-anything.js`, `engine/doc-api.js`): Text, Checkbox, Dropdown, Date Picker, and Signature Block (draw/cursive modal) with lock enforcement and round-trip OOXML fidelity.
- **Zero-Container Multi-Language SDKs, Framework Wrappers & Native SEA Binary** (`server/rpc.js`, `sdk/`, `wrappers/`, `scripts/build-binary.cjs`): stdlib-only SDKs for **Python, Ruby, Java, PHP, Go, and Rust** via `dock rpc` stdio or HTTP; zero-dep **React, Vue 3, and Svelte** wrappers (`dock-anything/react`, `dock-anything/vue`, `dock-anything/svelte`); Node SEA single-executable compiler (`npm run build:binary` → `dist/dock-rpc`); multi-language CI & release-binary GitHub Actions workflows.
- **Zero-Server Standalone Playground & CLI DX** (`dist/dock-anything.standalone.js`, `demo/standalone.html`, `docs/playground.html`, `bin/dock.js`): single-file zero-server browser bundle (170.8 KB gzip), `dock doctor` environment & AI readiness diagnostics, and deduplicated playground chrome with Modern / Dark / Classic themes.
- **SaaS Security Hardening** (`engine/zip.js`, `engine/xml.js`): ZIP-bomb protection (entry count, uncompressed size, and compression ratio caps) plus XML XXE/`DOCTYPE`/`ENTITY` rejection and 256 nesting-depth limit.

### Fixed
- Dark mode `Tracking: ON` badge contrast (`#450a0a`), white paper `color-scheme: light` rendering inside dark UI, singularized audit counts, and deduplicated Playground `AI Chat` / `Dark/Light` controls.
- Full verification across 32 test suites (**1,183 passing, 0 failing**, `e2e` SKIP without Playwright).


## 1.8.0 — 2026-12-03

### Added
- **Native `.doc` parser** (`lib/cfb-doc.js`): reads OLE2 → FIB → CLX piece table directly without LibreOffice or antiword.
- **PDF layout render**: renders PDF pages via optional PyMuPDF and imports them with page breaks to preserve layout/tables/images.
- **CRDT collaboration** (`lib/crdt.js`, `server/collab.js`): character-level RGA replica collaboration instead of last-write-wins.
- **Spellcheck dictionary**: 370k English + 195k KBBI Indonesian entries with Indonesian affix stemming and per-word UI suggestions.
- **Header & footer UI**, **version history & expiring share links** with audit log (`data/docs/audit.jsonl`), **server autosave** (3s idle), **side-by-side A/B translation**, **11 live feature switches**, **local drafts**, and ops scripts (`scripts/install-vendor.sh`, `scripts/backup.sh`).

## 1.7.0 — 2026-12-02

### Added
- **Accounts** (`lib/accounts.js`, `node:sqlite`, no new dependencies): signup, login, logout,
  `GET /auth/me`. Passwords use scrypt with a per-user salt; sessions are HttpOnly cookies or
  `Authorization: Bearer` tokens, 30 days, stored as SHA-256 hashes.
- **Per-account comments**: `GET/POST /api/v1/comments`, `PATCH/DELETE /api/v1/comments/<id>`.
  Only the author can resolve, edit or delete a comment; `mine` marks ownership per request.
- **Editor cloud comments**: with `data-comments-api` + `data-doc-id`, the Komentar panel shows a
  sign-in form, the document thread, resolve/delete for your own comments, and a compose box.
  Without those attributes it keeps the offline OOXML comment behaviour.
- CORS now reflects the caller's origin and sets `Access-Control-Allow-Credentials`, so an
  embedded editor on a commercial domain can talk to your DockAnything server.

### Notes
- Storage lives at `DOCK_ACCOUNTS_DB` (default `./data/accounts.db`); the `data/` directory is
  runtime state and is not shipped in the package.


## 1.6.4 — 2026-12-02

### Fixed
- **Docker image crashed on start** (`Cannot find module /app/lib/proof.js`): the Dockerfile
  copied the pre-merge layout and never learned about `lib/`, `demo/` or the embed bundle.
  All runtime directories are copied now; the container answers `/api/v1/health` and renders
  a DOCX through the mapped port.


## 1.6.3 — 2026-12-02

### Fixed
- **Installer picked the previous release.** GitHub's `releases/latest` redirect is CDN-cached;
  without a cache-buster the script installed `v1.6.1` right after `v1.6.2` shipped. The redirect
  is now requested with `Cache-Control: no-cache` and a timestamp, so `install.sh` lands on the
  newest tag.


## 1.6.2 — 2026-12-02

### Fixed
- **`install.sh` works for non-root users.** `npm i -g` fails without write access to the global
  prefix; the script now retries into `$HOME/.local`, prints the PATH line, and verifies the binary.
  It also reports the version it installed instead of the previous one.
- **Release resolution without the GitHub API.** Anonymous API calls are rate-limited (403); the
  fallback used to build `.../download/vlatest/dock-anything.tgz` and 404. The script now follows
  the `releases/latest` redirect to learn the tag, so the download works with no API quota.


## 1.6.1 — 2026-12-02

### Added
- **Browser PDF renderer as a fallback.** `dock export pdf` now uses LibreOffice when present and
  automatically falls back to Chromium (Playwright or a local Chrome binary) when it is not.
  `DOCK_PDF_BROWSER`/`DOCK_CHROME` are honoured; an explicitly pinned `--renderer` that is missing
  still fails loudly instead of silently switching engines.
- `/api/v1/render?format=pdf` through the same path, plus `chrome` in `/api/v1/health`.

### Fixed
- **Zoom step snapped to 5 %.** The slider used `min=25` with `step=10`, so `100 %` became `105 %`
  and `200 %` became `195 %`. Step is now 5, so every requested zoom lands exactly.
- Hero art is full-width on phones and tablets (bleeds to the viewport edges).
- Platform section names every surface (CLI, MCP, REST, AI chat, SDK, prompt pack).
- Removed the live GitHub star fetch that produced console 403s when the API was rate-limited.
- `server/api.js` was missing the `PDF` import after the upstream merge, which made
  `/api/v1/health` answer 500 and every API test time out.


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

### Fixed
- **Website responsiveness** (`site/index.html`, `editor/dock-anything.js`):
  - Hero no longer touches the viewport edges: the hero grid kept the page
    gutter (`var(--pad)`) instead of overriding it with `0`.
  - Header navigation no longer wraps at ~1024px and no longer vanishes on
    mobile: a hamburger button (≤1120px) opens the section links as a
    dropdown panel; tapping a link closes it.
  - Live demo editor fits the document to the canvas on narrow screens
    (auto fit-to-width zoom; manual zoom still wins; zoom range now
    25–200%) and centres the fitted page; the ribbon fades its right edge
    while more groups hide off-screen.
  - Buttons reach a 44px touch target on small screens (≤620px).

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