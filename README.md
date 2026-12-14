# DockAnything

**A full SuperDoc-class OOXML document platform & Hermes-grade AI editor — one zero-dependency, zero-container package: Browser Editor + 44-Tool Agentic AI Chat + 35-Tool MCP Server + Pure-JS PDF 1.4 + Mail-Merge + Ed25519 Seal + CLI + REST + 6 Language SDKs. MIT License.**

> **Live Demo:** <https://maftuuh1922.github.io/dock-anything/> &nbsp;·&nbsp; **Zero-Server Playground:** <https://maftuuh1922.github.io/dock-anything/playground.html> &nbsp;·&nbsp; **Changelog:** [CHANGELOG.md](CHANGELOG.md)

![DockAnything Playground with Hermes Desktop-class AI Chat](site/assets/readme-hermes-chat-dark.png)

*DockAnything v2.0 Playground (Dark theme): Master Services Agreement with Mail-Merge `{{tags}}`, diagonal `CONFIDENTIAL` watermark, Track Changes, and the Hermes Desktop-class AI Chat drawer with 44 native tools, 5 built-in skills, and step-by-step millisecond telemetry.*

![DockAnything editor](site/assets/readme-editor.png)

*The editor (shown in Indonesian locale): Word-style ribbon (File · Home · Insert · Layout · Review · Help), AI Chat and Settings in the title bar, paginated A4 pages with margins and shadows, and a Word status bar (page x of y, words, zoom).*

DockAnything reads, edits and writes Word (DOCX) files with its own ZIP parser, XML
parser, OOXML model, serializer and renderer — no Office, no ProseMirror,
no runtime dependencies. The concept is a Word editor in the browser; this is the
Dock version of it: not just an editor, but one package — a CLI, an MCP server,
a REST API, an agent kit, AI chat while you edit, an embeddable SDK for your
own SaaS, and a prompt pack for AI agents.

```
engine/zip.js             ZIP reader/writer (store + deflate, browser & Node)
engine/xml.js             XML parser/serializer for OOXML
engine/docx.js            document.xml ⇄ model, numbering part, page setup
engine/ops.js             text + Word-level operations
editor/dock-anything.js   Word-style editor widget (ribbon, pages, status bar)
editor/embed.js           one-line embed: <dock-anything-editor> web component
engine/doc-api.js         Canonical Document API (Query -> Target -> Mutate -> Receipt, Mail-Merge, Crypto Seal)
engine/pdf-writer.js      Pure-JS zero-dependency native PDF 1.4 generator (Browser, Node, SEA binary, all SDKs)
wrappers/                 Zero-dependency React, Vue 3, and Svelte editor wrappers
scripts/build-binary.cjs  Node SEA native single-executable compiler (`dist/dock-rpc`)
server/rpc.js             Container-free JSON-RPC 2.0 engine bridge (`dock rpc`)
index.js / index.mjs      Headless Node/TS SDK + AI Agent Toolkit
sdk/                      Zero-dependency SDKs: Python, Ruby, Java, PHP, Go, Rust
dist/dock-anything.standalone.js  Single-file zero-server browser editor (170.8 KB gzip)
server/mcp.js             MCP server (JSON-RPC over stdio, 35 tools + resources + prompts)
server/http.js            reference HTTP server + demo
lib/goal.js               goal loop: generate → verify → fix → verify
lib/proof.js              proof chain: provenance for numbers and clauses
lib/verify.js             verify is the gate: cross-consistency checks + evidence
lib/bindings.js           live documents: bindings to JSON/CSV/URL/command
lib/negotiate.js          multi-agent contract negotiation inside human bounds
lib/board.js              editorial board: drafter, fact, legal, style
lib/index.js              organisational memory: index of every document
lib/precedent.js          precedent warnings + cross-document audit
lib/tenant.js             per-tenant API keys + workspace isolation
lib/pdf.js                optional PDF export via an external renderer
server/chat.js            Hermes-grade AI chat (44 agent tools, 5 built-in skills, multi-provider + offline)
examples/clients/         minimal API clients: JS, Python, PHP, Go, cURL
demo/index.html           self-contained demo page
```


## Enterprise Capabilities (Zero-Container, Zero-Dependency, MIT)

| Capability | DockAnything | External Runtime Needed |
| --- | --- | --- |
| **Pure-JS Native PDF Export** | `doc.export.toPdf()` / `editor.exportPdf()` — direct OOXML -> PDF 1.4 with pagination, styled tables, watermarks, signatures & seal footer | **None** (runs offline in browser, Node, SEA binary, Python/Ruby/Java/PHP/Go/Rust) |
| **Enterprise Mail-Merge Template Engine** | `doc.renderTemplate(data)` — `{{client.name}}`, table row loops `{{#each items}}...{{/each}}`, block loops, `{{#if}}` / `{{#unless}}` | **None** |
| **Tamper-Evident Cryptographic Seal** | `doc.seal.sign()` & `doc.seal.verify()` — pure-JS SHA-256 + Ed25519 digital signature persisted in `dock/audit-seal.json` | **None** |
| **SaaS Security Hardening** | Built-in ZIP-bomb guards (entry count/size/ratio caps) + XML XXE/`DOCTYPE`/`ENTITY` rejection + 256 nesting-depth cap | **None** |
| **5 Interactive OOXML SDT Widgets** | Text, Checkbox, Dropdown, Date Picker, and Signature Block (draw/cursive modal) with round-trip OOXML fidelity | **None** |
| **Native Single-Executable Binary** | `npm run build:binary` -> `dist/dock-rpc` auto-detected via `DOCK_BIN` across all 6 SDKs | **Zero Node.js required** |
| **Framework Wrappers** | `dock-anything/react`, `dock-anything/vue`, `dock-anything/svelte`, plus `<dock-anything-editor standalone>` | **Zero npm dependencies** |

### Quick Example: Mail-Merge -> Cryptographic Seal -> Pure-JS PDF

```js
const { DockClient } = require('dock-anything');

const client = await new DockClient({ author: 'Legal Ops' }).connect();
const doc = await client.open('contract-template.docx');

// 1. Enterprise Mail-Merge (nested paths, table row loops, conditionals)
doc.renderTemplate({
  client: { name: 'PT Nusantara Teknologi', city: 'Jakarta' },
  includeWarranty: true,
  items: [
    { name: 'Core Engine License', qty: 1, fee: '$0 (MIT)' },
    { name: 'Multi-Language SDK', qty: 6, fee: 'Included' },
  ],
});

// 2. Cryptographic Tamper-Evident Audit Seal (Ed25519 + SHA-256)
doc.seal.sign({ signer: 'General Counsel', note: 'Final Executed Copy' });
console.log(doc.seal.verify()); // { valid: true, intact: true, signatureValid: true, ... }

// 3. Export Pure-JS Native PDF (zero Chromium, zero LibreOffice, zero Docker)
const pdfBytes = doc.export.toPdf({ title: 'Executed Agreement' });
require('node:fs').writeFileSync('executed.pdf', pdfBytes);
await doc.save('executed.docx');
```

## Modern SuperDoc Alternative — Zero Containers, Any Language

DockAnything delivers a full SuperDoc-class OOXML Document API and modern browser DOCX editor with **zero runtime dependencies, zero Docker containers, MIT license**, and **first-class zero-dependency SDKs for every major language**:

| Capability | DockAnything | Typical Heavy / Containerized Editors |
|---|---|---|
| **Runtime dependencies** | **0** (Node >= 18 stdlib only) | Hundreds of npm / native / LibreOffice deps |
| **Container / Docker required** | **No** — runs locally, serverless, or in-browser | Often requires Docker / remote sidecar |
| **Standalone Browser Bundle** | **170.8 KB gzip** single JS file, zero server | Multi-MB bundles or mandatory backend |
| **Document API** | Canonical `Query -> Target -> Mutate -> Receipt` with revision conflict protection | Proprietary / JS-only |
| **Editing Modes** | `editing` · `suggesting` (auto-tracked) · `viewing` (read-only) | Paid / gated tiers |
| **Tracked Changes** | Native `w:ins`/`w:del`, per-change Accept/Reject + bulk | Supported |
| **Threaded Comments & Content Controls** | Threaded reply/resolve + OOXML `<w:sdt>` fields with lock enforcement | Supported |
| **Multi-Language SDKs** | **Node/TS, Python, Ruby, Java, PHP, Go, Rust** (stdlib-only via `dock rpc` stdio or HTTP) | JS/TS only or REST-only |
| **License** | **MIT** | AGPL / Commercial |

### 1. Zero-Server Browser Editor (1 Script Tag)

Drop one file into any HTML, React, Vue, Svelte, Laravel, Django, Rails, Go, or Java page — opens, edits, tracks changes, fills fields, watermarks, and exports real `.docx` entirely in the browser:

```html
<script src="/dock-anything.standalone.js"></script>
<dock-anything-editor
  standalone
  theme="modern"
  mode="suggesting"
  author="Legal Counsel"
  src="/contract.docx">
</dock-anything-editor>
```

Modern UI includes **Modern / Dark / Classic themes**, **3 modes** (`editing` / `suggesting` / `viewing`), **horizontal page ruler**, **floating selection toolbar**, **per-change Review Drawer**, **live Content Controls (SDT Fields) panel**, and **Watermark modal + diagonal page overlay**. Try `demo/standalone.html` (or `GET /standalone`).

### 2. Headless Node.js / TypeScript SDK & AI Agent Toolkit

```js
import { DockClient, createAgentToolkit } from 'dock-anything';

const client = new DockClient({ author: 'Legal AI' });
const doc = await client.open('contract.docx', { mode: 'suggesting' });

// Canonical Query -> Target -> Mutate -> Receipt
const hit = doc.query.match({ type: 'text', pattern: '60 days' }, { require: 'first' });
const receipt = doc.replace({ target: hit.items[0].target, text: '30 days' });
// Stale targets throw STALE_TARGET automatically; receipt records revision & changeMode

// Per-change tracked changes, threaded comments, SDT fields, tables, watermarks, redline compare
doc.fields.create({ blockId: doc.model.blocks[0].id, tag: 'client_name', alias: 'Client' });
doc.fields.set('client_name', 'PT Nusantara Digital');
doc.fields.lock('client_name', 'sdtContentLocked');
doc.watermark.set({ text: 'CONFIDENTIAL' });
await doc.save({ out: 'contract-redlined.docx' });

// Ready-to-use tool definitions for OpenAI, Anthropic, Vercel AI SDK, or generic agents
const kit = createAgentToolkit(doc, { enforceChangeMode: 'tracked' });
const openAiTools = kit.toOpenAI();
```

### 3. Any Programming Language — Zero Containers (`dock rpc` stdio or HTTP)

Every language SDK in `sdk/` uses **only that language's standard library** (zero pip/gem/composer/jar/cargo deps) and communicates with `dock rpc` over stdin/stdout (no Docker, no open port) or optionally over HTTP `POST /api/v1/doc-api`:

- **Python 3** (`sdk/python/dock_anything.py`):
  ```python
  from dock_anything import DockClient
  with DockClient(author="Python Legal") as client:
      doc = client.open("contract.docx", mode="suggesting")
      hit = doc.query_match({"type": "text", "pattern": "60 days"}, require="first")
      doc.replace(hit["items"][0]["target"], "30 days")
      doc.set_watermark("CONFIDENTIAL")
      doc.save("contract-redlined.docx")
  ```
- **Ruby 3+** (`sdk/ruby/dock_anything.rb`): `DockAnything::Client.open { |c| ... }`
- **Java 11+** (`sdk/java/DockAnything.java`): `try (DockAnything.Client c = DockAnything.connect()) { ... }`
- **PHP 8+** (`sdk/php/DockAnything.php`): `$client = new DockClient();`
- **Go** (`sdk/go/dockanything.go`): `client, _ := dockanything.Connect("")`
- **Rust** (`sdk/rust/src/lib.rs`): `DockClient::connect()`

---

## Install

The fastest way — the package is live on npm:

```bash
npm install -g dock-anything
dock --version            # dock-anything 2.0.0
```

Package page: <https://www.npmjs.com/package/dock-anything>

Or from source:

```bash
git clone https://github.com/Maftuuh1922/dock-anything
cd dock-anything
npm link                      # registers `dock` (or: ln -s "$PWD/bin/dock.js" ~/.local/bin/dock)

dock serve 8000               # demo editor → http://127.0.0.1:8000
dock mcp ~/docs               # MCP server for AI agents (use --hermes for Hermes YAML config)
dock doctor                   # Zero-dep environment & AI readiness check
dock pdf contract.docx --native # Pure-JS offline PDF 1.4 export
dock seal contract.docx --signer "Legal" && dock verify-seal contract.docx
dock build                    # landing page → docs/
dock new notes.docx "Notes"   # create a document
dock check notes.docx         # structure report
dock replace notes.docx --find Draft --replace Final --all

bash scripts/install-vendor.sh   # opsional: PyMuPDF (render PDF), antiword (fallback .doc)
bash scripts/backup.sh           # arsip data/ + server/saved/ → backups/
```

Node 18+ is the only requirement for the core; the optional vendor helpers only
add PDF page rendering and a `.doc` fallback. LibreOffice **tidak** diunduh
otomatis — `.doc` dibaca oleh parser native `lib/cfb-doc.js` (OLE2 + FIB + piece
table).

## What's new in v2.0.0

| Feature | What it is |
|---|---|
| **Hermes Desktop-Class AI Chat UI** | Obsidian Dark (`#0b0d14`) & crisp Light (`#ffffff`) chat drawer, borderless timeline steps with emerald checkmarks (`✓`) & ms telemetry, unified 2-row floating composer (`Offline Agent ⌄`, `Low`/`Med`/`High` effort), and `/` slash command & skills popover |
| **44 Native AI Agent Tools + 5 Skills** | `server/chat.js` + standalone browser parity: 44 tools, 31 mutating ops (tables, threaded comments, footnotes, bookmarks, TOC, page setup, watermark, SDT fields, mail-merge, crypto seal, PDF), 5 skills (`contract-review`, `mail-merge-seal`, `executive-polish`, `compliance-audit`, `table-analytics`), slash commands (`/tools`, `/review`, `/skill`, `/toc`, `/landscape`, `/portrait`) |
| **35-Tool MCP + Resources & Prompts** | `server/mcp.js` exposes 35 native tools + `dock://workspace` & `dock://file/<name>` resources + `contract_review`/`mail_merge_and_seal`/`redline_compare` prompts + `dock mcp --hermes` config generator |
| **Canonical Document API** | `engine/doc-api.js` (`Query -> Target -> Mutate -> Receipt`) with `STALE_TARGET` revision guard, `editing`/`suggesting`/`viewing` modes, threaded comments, redline `compareWith`, and `createAgentToolkit()` |
| **Pure-JS Native PDF 1.4** | `engine/pdf-writer.js` — offline PDF 1.4 export (`doc.export.toPdf()`, `editor.exportPdf()`, `dock pdf --native`, `dock_export_pdf`) with zero LibreOffice, zero Chromium, zero Docker |
| **Enterprise Mail-Merge & Crypto Seal** | `{{client.name}}`, `{{#each items}}...{{/each}}`, `{{#if}}`/`{{#unless}}` template engine + pure-JS Ed25519 + SHA-256 tamper-evident audit seal (`dock/audit-seal.json`) |
| **5 Interactive OOXML SDT Widgets** | Text, Checkbox, Dropdown, Date Picker, and Signature Block (draw/cursive modal) with lock enforcement |
| **6 Zero-Dep Language SDKs + Wrappers** | Python, Ruby, Java, PHP, Go, Rust via `dock rpc` stdio/HTTP + React/Vue 3/Svelte wrappers + Node SEA single executable (`npm run build:binary`) |
| **SaaS Security & Zero-Server Playground** | ZIP-bomb guards, XML XXE/`DOCTYPE`/`ENTITY` rejection, 256 nesting-depth cap, `dist/dock-anything.standalone.js` (170.8 KB gzip), `docs/playground.html`, and `dock doctor` |

See full release history in [CHANGELOG.md](CHANGELOG.md).

## What's new in v1.8.0

| Feature | What it is |
|---|---|
| **Native `.doc` parser** | `lib/cfb-doc.js` reads OLE2 → FIB → CLX piece table → teks persis Word, tanpa LibreOffice/antiword |
| **PDF layout render** | Halaman PDF dirender (PyMuPDF) lalu diimpor sebagai gambar ber-page-break, jadi tabel/gambar/posisi tetap |
| **CRDT collaboration** | `lib/crdt.js` (RGA karakter) + `server/collab.js` memakai replika karakter, bukan last-write-wins |
| **Komentar per akun** | Sesi login, `author` terikat user, resolve hanya pemilik (403 untuk akun lain), fallback komentar lokal |
| **Kamus ejaan** | 370k kata Inggris + 195k entri KBBI, pemenggalan imbuhan ID, UI Ejaan per kata |
| **Header & footer** | Sisip dari UI, footer bernomor halaman (field `PAGE`) — part DOCX asli |
| **Versi & share** | Riwayat versi, share link dengan expiry + revoke, audit log `data/docs/audit.jsonl` |
| **Autosave server** | Simpan otomatis tiap 3 detik idle (`PUT /api/v1/docs/<id>`), status rev di titlebar |
| **Terjemahan A/B** | Dua kolom asli/terjemahan, tukar arah, sinkron gulir on/off, batch progresif |
| **Saklar fitur** | 11 switch di Pengaturan (AI, komentar, navigasi, presence, collab, draf, panduan, spellcheck, kamus, offline, autosave server) |
| **Draf lokal** | Autosave 1,2 detik, panel Draf (buka/hapus/simpan), bertahan setelah reload |
| **Ops** | `scripts/install-vendor.sh`, `scripts/backup.sh` (retensi 14 arsip) |

## Word-style editor

| Ribbon tab | Groups | Controls |
|---|---|---|
| **File** | — | New, New from Template, Open, Save, Download |
| **Home** | Clipboard | Paste, Cut, Copy, Format Painter |
| | Font | Font family, size, grow/shrink, **B** *I* <u>U</u> ~~S~~, x₂, x², font color, highlight, clear formatting |
| | Paragraph | Bullets, numbering, indent ±, align left/center/right/justify, line spacing, shading |
| | Styles | Normal · No Spacing · Heading 1–3 · Title · Subtitle gallery |
| | Editing | Find, Replace, Select All |
| **Insert** | Table / Pages / Symbol | 8×8 table picker, page break, date, symbol palette |
| | References | Footnote, Link, Table of Contents (insert or update) |
| **Layout** | Page Setup | Margins (Normal/Narrow/Wide), orientation, Letter/A4, indent |
| **Review** | Changes | Track Changes, Accept All, Reject All, Word Count |
| **Help** | — | About, keyboard shortcuts (the real list) |

Also: title bar with quick access (save/undo/redo), search, Comments/Editing/Share,
status bar with **Page x of y**, **word count**, language and **zoom slider (50–200 %)**,
Ctrl+B/I/U, Ctrl+Z/Y, Ctrl+F, Ctrl+H, Ctrl+S, Ctrl+A (select all), and pagination
that measures content and splits A4/Letter pages with real margins from `sectPr`.

### New file

![File tab: New, New from Template, Open, Save, Download](site/assets/readme-file-tab.png)

**File → New** opens a blank document; **File → New from Template** lists the
eight built-in templates (invoice, surat, laporan, CV, proposal, notulen,
kontrak, SOP) and renders the chosen one from the server
(`GET /api/v1/templates`, `POST /api/v1/templates/<name>`). If the current
document has unsaved changes, the editor asks first: **Save** (downloads the
old document when no save URL is configured — and only replaces it once the
save actually lands; a failed save keeps the old document), **Discard**, or
**Cancel**.
A new document resets the undo/redo stacks, the chat, the selection, the
dirty flag and the
title (`Untitled document`), and dispatches a `dock:new` event. The title of
a template document comes from the server filename, which is the slug of the
template title (invoice → `faktur.docx`). A blank document in the editor is a
single empty paragraph (the CLI's blank has a Title plus two empty paragraphs).
Widget API:
`dock.newDocument()` (blank) or `dock.newDocument({ template: 'invoice' })`;
`dock.newDocument({ force: true })` skips the dirty check. CLI:
`dock new <file.docx> [title]` creates a valid blank `.docx` (`dock verify`
PASS) and `dock template <name> [out.docx]` renders a template.

### Find & Replace (Search)

![Find & Replace: every match highlighted, position 1 / 6](site/assets/readme-find.png)

Title-bar **Search** and Ctrl+F open Find; Ctrl+H opens Find + Replace.
Find Next / Find Previous cycle through every match (wrapping around),
**all matches are highlighted** in the canvas (the current one distinctly),
the dialog shows the position as **n / N** (or `Not found`), typing the query
re-highlights live, and typing in the document or closing the dialog clears
the highlight. The highlight is visual only — saving never splits runs or
changes text. **Replace** changes only the current match (then moves to the
next; a replacement that contains the query is not re-found, and an empty
replacement deletes the match); **Replace All** replaces every occurrence and
reports how many (`Replaced N`). In Reviewing mode, Replace records the
change as tracked: the insertion is marked and the replaced text is kept as
a tracked deletion. Find covers body paragraphs (tables included); headers,
footers and footnotes are not searched yet.

### Engine features behind it

- **Round-trip safe**: unmodeled OOXML is preserved as raw XML; only
  `word/document.xml` is regenerated, every other part is copied byte-for-byte.
- **Character formatting**: bold, italic, underline, strike, sub/superscript, color,
  size, **font family (`w:rFonts`)**, highlight.
- **Paragraph formatting**: alignment, style (`w:pStyle`), spacing before/after/line,
  indent (`w:ind` left/right/first-line/hanging), shading, page-break-before.
- **Real lists**: bullets and numbering via `w:numPr`, with automatic `numbering.xml`
  injection (abstract definitions, `[Content_Types].xml` override and relationship)
  when the document has none — Word opens the result with proper list formatting.
- **Tables**: parse, render and insert (`w:tbl` + `w:tblGrid` + borders).
- **Page setup**: `w:pgSz` / `w:pgMar` parsed to a page model, edited from the Layout
  tab and serialized back (orientation swaps width/height).
- **Tracked changes**: `w:ins`/`w:del` with author + date, accept/reject flow.

## AI chat while editing (Hermes Desktop-Class)

**Hermes-grade Agentic AI Chat:** multi-turn native tool calling (OpenAI / Hermes / Ollama / Gemini / OpenRouter / Groq / DeepSeek `tool_calls` + Anthropic Claude `tool_use`), **44 native document tools** (31 mutating ops), **5 built-in skills**, slash command palette (`/`), autonomous `verifyDoc` self-repair loop, borderless step-timeline traces with millisecond telemetry, and 6 one-click Quick-Connect provider templates — with full browser standalone/offline parity.

![Hermes-class Slash Command & Skills Popover](site/assets/readme-hermes-chat-popover.png)

*Floating `/` Slash Command & Skills Palette with keyboard navigation (`↑`/`↓`/`Enter`/`Esc`), model switcher (`Offline Agent ⌄`), and reasoning effort control (`Low`/`Med`/`High`).*

![Hermes-class AI Chat in Light Mode](site/assets/readme-hermes-chat-light.png)

*Light theme parity: clean borderless timeline rows (`✓ Loaded skill: contract-review`, `>_ Ran set_watermark + 2 tools ▾`), structured document audit output, and crisp white A4 canvas.*

### Built-in Skills & Slash Commands

| Command / Skill | What it runs |
|---|---|
| `/skill contract-review` | Clause risk audit, placeholder scan, tracked redlines, threaded legal comments, `DRAFT` watermark |
| `/skill mail-merge-seal` | Render `{{tags}}` / `{{#each}}` / `{{#if}}`, apply Ed25519 + SHA-256 audit seal, export Pure-JS PDF 1.4 |
| `/skill executive-polish` | Heading hierarchy cleanup, TOC rebuild, header/footer + page numbering, typography & spacing polish |
| `/skill compliance-audit` | Editorial board multi-role review (drafter, fact, legal, style) + structural verification report |
| `/skill table-analytics` | Inspect, append/update rows & cells, format headers, and summarize tabular figures |
| `/tools` · `/review` · `/toc` · `/landscape` · `/portrait` | Instant catalog inspection, editorial audit, Table of Contents rebuild, and page orientation switches |

The same agentic chat runs in the browser editor, CLI, and REST API:

```bash
dock chat out.docx -m "ringkas dokumen ini"   # one shot
dock chat out.docx -m "/skill contract-review" # run a built-in skill
dock chat out.docx                             # interactive REPL
```

```bash
curl -X POST http://localhost:8000/api/v1/chat \
  -H 'content-type: application/json' \
  -d '{"file":"out.docx","message":"ganti \"apel\" dengan \"mangga\""}'
```

Chat uses any configured provider (OpenAI, Hermes, Claude, OpenCode, Ollama/Custom via Settings or `DOCK_AI_*` env vars) — keys are never logged or committed. Without a provider it runs in **Offline Agent mode** with full parity across all 44 tools and 5 built-in skills. Edits are applied as tracked changes (`w:ins`/`w:del`) when tracking is on and verified before anything is saved; a document that fails verification is never written.

## AI settings — connecting providers

The provider is no longer env-vars-only. Open **Settings** (the gear in the
title bar, or in the AI Chat panel header) → **AI**: every provider is a
card — **click a card and it connects by itself**: Dock tests the provider
first and switches the brain only when the test passes; a failed test
leaves the old brain active and says why. If a provider still needs a key,
the card asks for it once — paste it, press Enter, and it connects
automatically, no extra click. If a local server isn't running (Hermes
gateway, OpenCode Bridge), the card says the server is unreachable and
shows the command to start it. The form below the cards edits the
selected provider's base URL / model / API key — **Test connection** checks
whatever the form shows without switching, and **Save** stores the form
as-is; both stay as secondary options. Keys are stored per provider, so once a
provider is set up, switching to it and back is truly one click with no
retyping. The key is stored in `~/.config/dock-anything/config.json`
(mode `0600`) and is never returned by the API, never logged, and never
shown again — the key field is always empty when you reopen Settings;
saving without a key keeps the stored one. The same settings live on the
CLI (`dock ai status`, `dock ai providers`, `dock ai set --provider …`,
`dock ai test`) and the REST API (`GET`/`POST /api/v1/settings/ai`,
`POST /api/v1/settings/ai/test`). Environment variables:
`DOCK_AI_PROVIDER` always selects the provider. For base URL, model
and key, settings saved in Settings for that provider win over the
matching env var (`DOCK_AI_BASE_URL`, `DOCK_AI_MODEL`,
`DOCK_AI_API_KEY`); env vars apply where nothing is saved for that
provider. Settings shows which fields the environment actually
determines — so a lingering `DOCK_AI_API_KEY` can no longer send the
wrong provider's key after a one-click switch.

![Provider cards: OpenAI, Hermes (active brain), OpenCode, Custom, Claude](site/assets/readme-ai-cards.png)

![Claude connected as the active brain](site/assets/readme-ai-claude.png)

### Hermes (Nous)

1. Enable the Hermes API server: in `~/.hermes/.env` set
   `API_SERVER_ENABLED=true` and `API_SERVER_KEY=<a key you choose>`,
   then run `hermes gateway` — it listens on `127.0.0.1:8642`.
2. In Dock Settings → AI click the **Hermes (Nous)** card. Base URL
   `http://localhost:8642/v1` and model `hermes-agent` are prefilled.
3. Paste the same key as the API key (it must match `API_SERVER_KEY`),
   then press Enter — Dock tests the connection and makes Hermes the
   brain by itself (it should list `hermes-agent`). If the gateway
   isn't running, the card says the server is unreachable.

Hermes answers in plain text (its API docs do not document JSON mode), so
Dock does not send `response_format` for this preset and reads the reply
leniently: a JSON envelope inside the reply is used when present,
otherwise the text itself is the reply. Docs:
<https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server>

### OpenCode

OpenCode's own `opencode serve` (port 4096) is **not** OpenAI-compatible —
it speaks OpenCode's session API — so Dock talks to the community
**OpenCode Bridge** instead, which exposes OpenCode models over OpenAI
chat completions:

1. Install [OpenCode Bridge](https://github.com/bcfnjxbtd/opencode-bridge-landing)
   (needs Node.js 18+ and OpenCode v2). Run `opencode service start`,
   then start the Bridge (`node src/server.js` — it listens on
   `127.0.0.1:8080`).
2. Set the model to one the Bridge lists at `GET /v1/models`
   (e.g. `opencode/hy4-flash-free`).
3. In Dock Settings → AI click the **OpenCode (via Bridge)** card —
   no key is needed; Dock tests the Bridge and switches by itself.

Like Hermes, the Bridge answers in plain text, so Dock parses its replies
leniently and sends no `response_format`.

### OpenAI

Pick **OpenAI**, paste a key from
<https://platform.openai.com/api-keys>, keep the prefilled base URL
`https://api.openai.com/v1` and model `gpt-4o-mini` (or change the model),
then press Enter — Dock tests the key and connects by itself.

### Claude (Anthropic)

Claude speaks Anthropic's own Messages API — **not** OpenAI-compatible —
so Dock calls `POST https://api.anthropic.com/v1/messages` with
`x-api-key` + `anthropic-version` headers (never a Bearer token) and
reads the reply's text content blocks:

1. Get a key at <https://console.anthropic.com/settings/keys>.
2. In Dock Settings → AI click the **Claude (Anthropic)** card. Base URL
   `https://api.anthropic.com/v1` and model `claude-sonnet-5-5` are
   prefilled (Anthropic's docs, 2026-12-02: Sonnet 4.5 retired
   2026-11-30, replaced by Sonnet 5.5; change the model to any current
   Claude model, e.g. `claude-opus-5-5` or `claude-haiku-5-5`).
3. Paste the key, then press Enter — Dock tests it (it should list the
   Claude models) and connects by itself.

After that, clicking a card tests that provider and switches only when
the test passes; clicking Hermes switches back to Hermes, with each key
kept per provider. Like Hermes, Claude has no JSON mode, so Dock asks for JSON
in the system prompt and parses replies leniently.

### Custom (OpenAI-compatible)

Pick **Custom** for any server that speaks OpenAI chat completions —
Ollama, vLLM, LiteLLM, LM Studio, … — paste its base URL (with `/v1`),
model, and key if it needs one, then click the **Custom** card (or press
Enter in the key field) — Dock tests it and connects by itself.

## Import — semua jenis file

Satu file apa pun masuk, satu `.docx` yang bersih dan terverifikasi keluar.
`dock import` menerima PDF, DOCX, ODT, RTF, DOC (legacy), TXT, MD, CSV, dan
HTML — lewat CLI, REST, MCP, maupun editor, semuanya lewat jalur yang sama
(`lib/import.js`).

```bash
dock import laporan.pdf                 # -> laporan.docx
dock import data.csv hasil.docx --json   # laporan JSON: format, verify, struktur
dock import rusak.md out.docx --force    # tulis juga saat verify FAIL
```

| Format | Jalur | Syarat |
|---|---|---|
| `md`, `txt`, `csv`, `html` | Engine (tanpa converter) | — |
| `docx` | Passthrough byte-identik | — |
| `pdf`, `odt`, `rtf`, `doc` | LibreOffice headless → docx | LibreOffice terinstal |

Format dikenali dari isi file (magic bytes), bukan cuma ekstensi — jadi
`laporan` tanpa ekstensi yang isinya PDF tetap terbaca sebagai PDF. Untuk
format teks (`md`/`txt`/`csv`/`html`) yang tidak punya magic bytes, nama
file atau `--from` yang menentukan.

**Hasilnya rapih, atau tidak ditulis sama sekali.** Setiap import
melewati gerbang verify: struktur dipertahankan (heading, paragraf, list,
tabel) dan output hanya ditulis bila verify PASS. Bila verify FAIL,
tidak ada file yang dibuat — laporan menyebut check yang gagal, dan
`--force` adalah satu-satunya jalan untuk tetap menulis.

**Syarat LibreOffice** (hanya untuk `pdf`/`odt`/`rtf`/`doc`):

```bash
sudo apt install libreoffice-writer   # Debian/Ubuntu
brew install --cask libreoffice       # macOS
```

Tanpa LibreOffice, import format tersebut gagal dengan pesan yang jelas
menyebut apa yang kurang — tidak pernah diam-diam menghasilkan dokumen
kosong. `DOCK_PDF_RENDERER` / `--renderer` menunjuk ke binary tertentu.

**Lewat REST dan MCP:**

```bash
curl -X POST 'http://localhost:8000/api/v1/import?filename=laporan.pdf' \
  --data-binary @laporan.pdf -o laporan.docx
# Header respons: X-Dock-Verify: PASS, X-Dock-Import-Format: pdf,
# X-Dock-Import-Via: libreoffice, X-Dock-Structure: {...}
```

MCP: tool `dock_import` (`{file, out?, from?, force?}`) — output-nya
langsung terbuka untuk tool lain seperti dokumen hasil generate. Editor:
tombol Open menerima semua jenis di atas; `.docx` dibuka di browser,
sisanya diimpor lewat `POST /api/v1/import` dengan pesan progres dan
error yang jelas.

**Batasan yang jujur.** PDF tidak menyimpan struktur — heading, list, dan
tabel dari PDF tidak bisa dipulihkan sebagai heading/list/tabel; yang
dipertahankan adalah teksnya (urut bacaan) plus verify PASS. Posisi
absolut dan tata letak halaman juga hilang: hasil import adalah dokumen
yang rapi, bukan salinan tampilan PDF. PDF hasil scan (hanya gambar,
tanpa teks) tidak bisa diimpor — tidak ada teks untuk dibaca, dan import
menolaknya (dokumen kosong bukan hasil import; Dock tidak OCR).

## Responsive website

The landing page works from a phone to a desktop: the nav collapses into a
hamburger menu at 1120px and below (a 44×44px toggle), the live demo editor
fits the viewport width instead of overflowing it, and the layout tightens
again at 620px and below — no horizontal overflow at 390px or 768px widths.

![Landing page at 390px: hamburger menu, demo editor fits the width](site/assets/readme-site-mobile.png)

See it live: <https://maftuuh1922.github.io/dock-anything/>

## Responsive editor

The editor app fits phones and tablets too. Pages use fit-to-width zoom —
43% at 390px, 89% at 768px, 100% at desktop widths — and a manual zoom
always wins over the fit (click the % label or resize to refit). The AI
Chat toggle stays visible at 820px and below as a 44px icon button, the
ribbon fades instead of clipping, touch targets are 44px at 820px and
below, the Find dialog lives in the shell (not clipped by the canvas),
and modals fit small screens with scrolling. On mobile the chat panel
opens as an 88%-width drawer overlay, by design.

![Editor at 390px: page fits the width at 43% zoom](site/assets/readme-editor-mobile.png)

![Editor at 768px: page fits the width at 89% zoom](site/assets/readme-editor-tablet.png)

## Update

One command, from any terminal:

```bash
dock update --check   # only check: installed vs latest, changes nothing
dock update           # update to the latest release automatically
```

A git checkout updates with `git pull --ff-only` (only from `master`/`main` — on a feature branch it refuses and tells you to switch first; no rebuild step is needed — the runtime is zero-dependency pure JS, `dock build` only builds the landing site); a global install updates from the latest release (the release `.tgz` asset when it has one, otherwise a shallow clone of the tag, packed and installed with `npm i -g`) into the same prefix the install came from, so a `PREFIX` install is updated in place. The new binary is verified (`--version`) before success is reported, and when verification fails after the install changed, the old install is rolled back (git: reset to the pre-pull HEAD on a clean tree; global: the pre-install directory is restored). User data — documents, `~/.config/dock-anything` — is never touched. When the install kind is not recognised, or an update step fails, the command says so and prints the manual equivalent. `dock update` needs network; without it, it fails clearly. A global npm install can also be updated with `npm update -g dock-anything`. Real sample outputs: [examples/update-sample.md](examples/update-sample.md).

## Landing page

`npm run build` compiles `site/index.html` into `docs/index.html` (version and engine size
stamped), copies the demo document and screenshot, and GitHub Pages serves it from
`master:/docs`:

**https://maftuuh1922.github.io/dock-anything/**

The page ships a live editor demo, install tabs, the MCP configuration, and a tools table.

## Quick start — web

```html
<div id="editor" data-dock-anything
     data-src="/doc" data-save-url="/save"
     data-locale="id" style="height:100vh"></div>

<script src="engine/zip.js"></script>
<script src="engine/xml.js"></script>
<script src="engine/docx.js"></script>
<script src="engine/ops.js"></script>
<script src="editor/dock-anything.js"></script>
```

Your backend implements exactly two endpoints:

| Endpoint | Method | Body | Response |
|---|---|---|---|
| `/doc` | GET | — | raw `.docx` bytes |
| `/save` | POST | raw `.docx` bytes | `{"ok":true,"saved":"…","bytes":N}` |

Run the demo:

```bash
node server/http.js 8000     # http://127.0.0.1:8000
```

### Widget API

```js
const ed = DockAnythingEditor.mount('#editor', { src: '/doc', saveUrl: '/save' });
ed.document    // live model (blocks, runs, page, numbering)
ed.save();     // serialize + POST
ed.download(); // serialize + browser download
ed.undo(); ed.redo(); ed.setZoom(1.3);
ed.find(); ed.replace();
ed.pageCount;  // rendered page count
ed.destroy();
```

Events (bubble): `dock:ready`, `dock:save`, `dock:download`, `dock:open`,
`dock:change`, `dock:error`. Attributes: `data-dock-state`, `data-dock-save`,
`data-dock-dirty`.

## Quick start — AI agents (MCP)

```bash
node server/mcp.js                                  # stdio
DOCK_WORKSPACE=/path/to/docs node server/mcp.js     # restrict file access
```

Print ready-to-paste Hermes config (`dock mcp --hermes`) or register directly in `~/.hermes/config.yaml`:

```bash
hermes mcp add dock-anything --command node --args /path/to/server/mcp.js
hermes mcp test dock-anything
```

Any MCP client (Claude Code, opencode, Cursor):

```json
{ "mcpServers": { "dock-anything": {
    "command": "node",
    "args": ["/path/to/dock-anything/server/mcp.js"],
    "env": { "DOCK_WORKSPACE": "/path/to/docs" } } } }
```

### Tools (35 tools + 2 Resources + 3 Prompts)

| Tool | Purpose |
|---|---|
| `dock_doc_api` | Invoke the canonical SuperDoc-class Document API (`query`, `mutate`, `fields`, `comments`, `tracked`, `compare`) |
| `dock_generate` | create a document from a block spec — or from a `goal` (goal loop) |
| `dock_list` | list `.docx` files in the workspace |
| `dock_open` | open a file, return structure summary + document id |
| `dock_read` | full text, or one paragraph by id |
| `dock_structure` | every block with id/type/style/text |
| `dock_replace` | find & replace, optional tracked change |
| `dock_insert_paragraph` | insert after a block (optional style) |
| `dock_delete_block` | delete a top-level block |
| `dock_format` | bold/italic/underline/color/size on a character range |
| `dock_set_paragraph` | alignment, style, indent, line spacing, shading |
| `dock_set_list` | bullet / numbered list / remove list |
| `dock_insert_table` | insert a rows×cols table |
| `dock_image_insert` | insert a picture as a real OOXML image |
| `dock_header_set` / `dock_footer_set` | set header/footer text (footer: real PAGE field) |
| `dock_footnote_add` / `dock_comment_add` | footnote / comment anchored to a paragraph |
| `dock_toc_update` | rebuild the table of contents from headings |
| `dock_set_page` | margins, orientation, Letter/A4 |
| `dock_review` | accept or reject tracked changes |
| `dock_chat` | AI chat with an open document |
| `dock_mail_merge` | Render `{{var}}`, `{{#each}}`, `{{#if}}` templates into a merged DOCX |
| `dock_seal_sign` | Apply tamper-evident Ed25519 + SHA-256 audit seal inside the DOCX |
| `dock_seal_verify` | Verify cryptographic seal integrity & signature authenticity |
| `dock_export_pdf` | Export Pure-JS offline PDF 1.4 (zero LibreOffice, zero Docker) |
| `dock_watermark` | Set or remove Word-compatible OOXML page watermark |
| `dock_field` | List, create, fill, sign, or lock interactive OOXML Content Controls (SDT) |
| `dock_compare` | Generate native Word Redline DOCX (`<w:ins>` / `<w:del>`) from two versions |
| `dock_negotiate` | two agents redline two drafts inside human bounds |
| `dock_board` | editorial board review (drafter, fact, legal, style) |
| `dock_bind` / `dock_refresh` | bind a block to a data source / refresh + re-verify |
| `dock_import` | import any supported file → one clean, verified `.docx` |
| `dock_save` | write the document back to disk |

**MCP Resources:** `dock://workspace` (live workspace file listing) and `dock://file/<name>` (document structure & text).  
**MCP Prompts:** `contract_review`, `mail_merge_and_seal`, and `redline_compare`.

Paths are confined to `DOCK_WORKSPACE` (`../../etc/passwd` is rejected); edits stay in
memory until `dock_save`.

## Example: an AI agent edits a resume

`examples/resume.docx` is generated by the engine itself (`node scripts/make-resume.mjs`).
`tests/resume-agent.test.mjs` drives the MCP server exactly like Hermes or Claude Code:

| Step | MCP call | Result |
|---|---|---|
| open | `dock_open` | 23 paragraphs, 5 sections detected |
| headline | `dock_replace` | “Product Designer” → “Lead Product Designer” |
| achievement | `dock_insert_paragraph` + `dock_set_list` | new bullet under the current role |
| tracked edit | `dock_replace` with `tracked:true` | `w:ins` authored by `AI-Recruiter` |
| save | `dock_save` | 2.5 KB DOCX, validated by Python |

![Resume in DockAnything](tests/resume-editor.png)

## REST API — one JSON in, any format out

```bash
dock serve 8000
```

| Endpoint | What it does |
|---|---|
| `POST /api/v1/render?format=docx\|html\|md\|json\|pdf` | Render a block spec to a file (PDF needs a local Chrome/Chromium) |
| `POST /api/v1/convert?from=md\|csv\|html\|txt&to=docx` | Convert a document into DockAnything |
| `POST /api/v1/import?filename=<name>` | Import any supported file → one clean, verified `.docx` |
| `POST /api/v1/batch` | Up to 100 documents → one `.zip` |
| `GET /api/v1/chat` · `POST /api/v1/chat` | AI chat with a document (probe · chat + edit) |
| `POST /api/v1/goal` | Goal loop: generate → verify → fix → verify + report |
| `POST /api/v1/bind` · `POST /api/v1/refresh` | Bind a block to a data source · refresh + re-verify |
| `GET /api/v1/settings/ai` · `POST /api/v1/settings/ai` | Read / save the AI provider settings |
| `POST /api/v1/settings/ai/test` | Test a provider connection without switching |
| `GET /api/v1/templates` | The eight built-in templates |
| `POST /api/v1/templates/<name>` | Render one template |
| `GET /api/v1/prompts` · `GET /api/v1/prompts/<name>` | Ready-to-use agent prompts |
| `GET /api/v1/schema` · `GET /api/v1/openapi.json` | Machine-readable contract |

When tenant keys exist, send one per request as `Authorization: Bearer <key>`
or `X-API-Key: <key>` (`dock keys create <tenant>`). `GET /api/v1/health` and
`GET /api/v1/openapi.json` stay public. Minimal clients in every language live
in [examples/clients/](examples/clients/) — JS, Python, PHP, Go, cURL — each
one rendering a document with a single request.

```bash
curl -X POST 'http://localhost:8000/api/v1/render?format=docx' \
  -H 'content-type: application/json' \
  -d '{"title":"Faktur","blocks":[{"type":"paragraph","text":"Halo"},
       {"type":"table","header":["Item","Qty"],"rows":[["Kopi","3"]]}]}' \
  -o faktur.docx
```

Block types: `title`, `subtitle`, `heading {level}`, `paragraph {align,bold}`,
`list {ordered,items}`, `table {header,rows}`, `pagebreak`, `spacer`.

## New endpoints in v1.8.0

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/docs` · `PUT /api/v1/docs/<id>` | buat dokumen / simpan versi baru (DOCX) |
| `GET /api/v1/docs/<id>` · `GET /api/v1/docs/<id>/versions[/<rev>]` | DOCX terbaru / daftar & unduh versi |
| `POST /api/v1/docs/<id>/share` `{mode,ttlDays}` | share link (view/comment, expiry) |
| `DELETE /api/v1/share/<token>` | cabut share link |
| `POST /api/v1/translate` `{texts,from,to}` | terjemahan batch lewat provider AI |
| `POST /api/v1/spell` `{text,lang,custom}` | kamus EN/KBBI |
| `GET /api/v1/collab/<doc>` · `POST` | SSE + kirim paragraf (CRDT) |
| `GET /api/v1/presence/<doc>` · `POST` | presence & kursor |
| `GET/POST /api/v1/comments` · `PATCH /api/v1/comments/<id>` | komentar ber-akun + resolve |

## Embed in your SaaS

One line puts the editor in your own product — see
[docs/embed.md](docs/embed.md) ("Pasang di SaaS kamu"):

```bash
dock embed --api https://docs.contoh.com --file kontrak.docx
# <script src="https://docs.contoh.com/dock-anything.embed.js"></script><dock-anything-editor api="https://docs.contoh.com" file="kontrak.docx"></dock-anything-editor>
```

Or the iframe form, isolated from your page's CSS/JS:

```html
<iframe src="https://docs.contoh.com/?file=kontrak.docx" width="100%" height="600" frameborder="0"></iframe>
```

Per-tenant keys keep customers apart: `dock keys create acme --workspace
/srv/docs/acme`, then `dock embed … --key dk_acme_…`. A revoked key is
rejected on every surface (embed, REST, MCP).

## Templates and the agent kit

```bash
dock template                 # list the 8 built-in templates
dock template invoice out.docx --title "PT Senja"
dock structure out.docx --json   # block ids + styles, for agents
dock preview out.docx            # standalone HTML preview
dock pdf out.docx                # PDF through local Chrome/Chromium
dock verify out.docx --json      # empty cells, placeholders, page size → exit code
dock kit .                       # AGENTS.md + .agent/skills/dock-anything/SKILL.md + .mcp.json
```

`dock kit` is the "make this repo agent-native" switch: one command writes the agent
notes, a SKILL.md for Hermes/Claude/OpenCode, and the MCP server entry.

### PDF export — Pure-JS Native (default offline) & optional external renderers

**Zero-dependency Pure-JS PDF 1.4** (`engine/pdf-writer.js`) works completely offline with **no LibreOffice, no Chromium, and no Docker** — in the browser, Node, SEA binary, MCP (`dock_export_pdf`), and all 6 language SDKs:

```bash
dock pdf out.docx --native            # Pure-JS offline PDF 1.4 (zero external deps)
```

For pixel-exact external rendering via LibreOffice headless or local Chromium (optional):

```bash
dock export pdf out.docx              # → out.pdf (uses LibreOffice / Chromium fallback)
dock export pdf out.docx faktur.pdf   # explicit output
dock export pdf out.docx --json       # { file, out, bytes, pages, renderer }
```

External PDF rendering delegates to LibreOffice headless (or local Chromium) so the core stays zero-dependency and
`package.json` gains no dependency. Without LibreOffice the command
fails with a clear error naming what to install, and writes no file:

```bash
sudo apt install libreoffice-writer                 # Debian/Ubuntu
brew install --cask libreoffice                     # macOS
winget install TheDocumentFoundation.LibreOffice    # Windows
```

If LibreOffice lives outside PATH, point at it with
`DOCK_PDF_RENDERER=/path/to/soffice` or `dock export pdf … --renderer <bin>`.

## Accounts and per-account comments

Documents get real identity: sign up, sign in, and leave comments tied to an account.
Storage is SQLite (Node's built-in `node:sqlite`), passwords use scrypt, sessions are
HttpOnly cookies or `Authorization: Bearer <token>`.

```bash
curl -s -X POST localhost:8000/api/v1/auth/signup \
  -H 'content-type: application/json' \
  -d '{"email":"ror@example.com","password":"rahasia123","name":"Ror"}'
# → { "user": {...}, "token": "..." }

curl -s -X POST localhost:8000/api/v1/comments \
  -H 'authorization: Bearer <token>' -H 'content-type: application/json' \
  -d '{"doc":"kontrak-2026","blockId":"dk7","body":"Cek pasal 4"}'
```

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/auth/signup` · `/login` · `/logout` | account lifecycle |
| `GET /api/v1/auth/me` | current account (401 when signed out) |
| `GET /api/v1/comments?doc=<id>` | thread for one document |
| `POST /api/v1/comments` | add `{doc, blockId, body}` |
| `PATCH /api/v1/comments/<id>` | resolve / edit (author only) |
| `DELETE /api/v1/comments/<id>` | delete (author only) |

The editor picks this up with two attributes, so the same build works on a commercial site:

```html
<div data-dock-anything data-src="/doc"
     data-comments-api="/api/v1" data-doc-id="kontrak-2026"></div>
```

`DOCK_ACCOUNTS_DB` points the database at a writable path (default `./data/accounts.db`);
CORS reflects the caller's origin and allows credentials, so an embedded editor on another
domain can talk to your server.

## Share links and version history

```bash
# read-only link anyone can open (revoked by the owner)
curl -X POST localhost:8000/api/v1/docs/kontrak/shares -H "authorization: Bearer ***"
# → { "share": { "token": "...", "url": "/api/v1/shares/<token>" } }
curl localhost:8000/api/v1/shares/<token>          # doc, owner, comments, readOnly

# snapshots (raw .docx in the body)
curl -X POST localhost:8000/api/v1/docs/kontrak/versions \
  -H "authorization: Bearer ***" -H 'x-label: sebelum edit' \
  -H 'content-type: application/octet-stream' --data-binary @kontrak.docx
curl localhost:8000/api/v1/docs/kontrak/versions -H "authorization: Bearer ***"
curl -X POST localhost:8000/api/v1/docs/kontrak/versions/1/restore -H "authorization: Bearer ***"
```

The editor's **Bagikan** button creates the share link and copies it (falling back to a modal);
`data-share-base` overrides where the link points on a commercial site.

## Presence, PNG export, mail merge

```bash
# who is in the document (server-sent events) and where their caret is
curl -N "localhost:8000/api/v1/presence/kontrak?id=p1&name=Ror"
curl -X POST localhost:8000/api/v1/presence/kontrak -H 'content-type: application/json' \
  -d '{"id":"p1","name":"Ror","cursor":{"blockId":"dk4","offset":12}}'

# raster export of the same block model
curl -X POST 'localhost:8000/api/v1/render?format=png' -H 'content-type: application/json' \
  -d '{"title":"Faktur","blocks":[]}' -o faktur.png

# mail merge: {{field}} placeholders + CSV → one docx per row
dock merge surat.docx penerima.csv --out hasil --name "surat-{nama}.docx"
curl -X POST localhost:8000/api/v1/merge -H 'content-type: application/json' \
  -d '{"template":"surat.docx","csv":"nama,kota\nBudi,Bandung\n"}' -o hasil.zip
```

## Drafts, empty canvas, and feature switches

- **Drafts** — typing autosaves a local draft (2 s after you stop, and every 6 s while dirty). The `Draf` button lists saved drafts with open/delete and "save now".
- **Blank canvas** — a new document shows a `Kanvas kosong` card with "Mulai menulis" and "Pilih template".
- **Settings → Fitur** — eight switches, persisted in `localStorage['dock.features.v1']` and applied live: Chat AI, Komentar, Navigasi, Kehadiran, Co-editing, Draf otomatis, Panduan kanvas, Spellcheck browser.

## Live co-editing (block-level)

```bash
# stream a document room (SSE): init snapshot, then update events
curl -N "localhost:8000/api/v1/collab/kontrak?id=p1"

# publish the paragraphs this client just edited (last-write-wins per block)
curl -X POST localhost:8000/api/v1/collab/kontrak -H 'content-type: application/json' \
  -d '{"id":"p1","blocks":[{"id":"dk4","runs":[{"text":"Halo"}],"rev":1700000000000}]}'
```

The editor joins the room automatically when it is mounted with a `cloud` config,
sends the focused paragraph 350 ms after typing stops, and patches remote
paragraphs in place. When two people edit the **same** paragraph from the same
revision, the server three-way merges the two texts (`lib/diffmerge.js`) and
rebuilds the runs so formatting survives; only genuinely overlapping rewrites
fall back to one side and are reported as `conflicts`.

## SVG export and proofing

```bash
curl -X POST 'localhost:8000/api/v1/render?format=svg' -H 'content-type: application/json' \
  -d '{"title":"Faktur","blocks":[]}' -o faktur.svg      # text stays selectable

dock proof surat.docx        # doubled words, spacing, brackets, quotes
dock proof surat.docx --json # { ok, issues:[{blockId, rule, message, sample}] }
```

`/api/v1/render` now answers `docx`, `html`, `md`, `json`, `pdf`, `png` and `svg`.

## Tests

Run the full suite with `npm test` (exit 0), or one suite with
`node tests/<suite>.test.mjs`. Counts below are from the full `npm test`
run on the v2.0.0 tree (14 December 2026) — **1,183 passing, 0 failing across 32 suites**,
`e2e` SKIP (no Playwright/Chromium in this environment).

| Suite | Checks | What it covers |
|---|---|---|
| `engine` | 79/79 | round-trip, fonts, spacing, lists, tables, page setup, find + replace-range (incl. tracked replace, marker preservation) |
| `import` | 27/27 | universal import: pdf/docx/odt/rtf/doc/txt/md/csv/html, format sniffing, verify gate, no file on FAIL |
| `mcp` | 100/100 | real JSON-RPC stdio, 35 tools + 2 resources + 3 prompts, Mail-Merge, Ed25519 Seal, Offline PDF, Redline Compare |
| `api` | 39/39 | REST render/convert/batch/chat/goal/bind/refresh/import/settings/doc-api + tenant auth |
| `cli` | 19/19 | generate/verify/goal/board/keys/embed/import/ai/update and friends |
| `goal` | 14/14 | goal loop: generate → verify → fix → verify |
| `negotiation` | 16/16 | two agents redline inside human bounds |
| `board` | 14/14 | editorial board (drafter, fact, legal, style) |
| `proof` | 39/39 | provenance + round-trip-stable block identity |
| `bindings` | 12/12 | bind/refresh against JSON/CSV/URL/command, incl. `refresh --all` |
| `evidence-report` | 17/17 | every verify check cites block + source |
| `index` | 8/8 | organisational memory index |
| `embed` | 7/7 | bundle + web component + iframe + `dock embed` |
| `tenant` | 9/9 | per-tenant keys, cross-tenant rejection, revoked keys |
| `openapi` | 6/6 | OpenAPI validity + all five client examples render |
| `pdf` | 9/9 | optional PDF export via LibreOffice / Chromium fallback |
| `precedent` | 22/22 | precedent warnings + cross-document audit |
| `editor` | 266/266 | editor widget in DOM shim (ribbon, TOC, footnotes, New file, Search, comments, tracked replace, AI Chat composer, all-buttons-wired audit) |
| `images` | 62/62 | OOXML images as first-class model content |
| `ooxml-parts` | 138/138 | headers/footers, footnotes, TOC, comments |
| `fidelity` | 121/121 | `.docx` round-trip: no part lost, untouched parts byte-identical |
| `chat` | 25/25 | AI chat: local intents, provider envelope, verify-before-save |
| `ai-settings` | 50/50 | AI provider settings: one-click brain switching, presets, per-provider keys |
| `site-assets` | 16/16 | landing-page art + assets + built `docs/` parity |
| `update` | 30/30 | `dock update`: git + npm-global paths, version verify, rollback |
| `doc-api` | 7/7 | Canonical Document API (`Query -> Target -> Mutate -> Receipt`, `STALE_TARGET`, modes, SDT, comments, watermarks, redline) |
| `multilang-rpc` | 5/5 | `dock rpc` stdio bridge + multi-language SDK execution |
| `enterprise-upgrade` | 5/5 | 5 interactive SDT widgets, live collab presence, framework wrappers, SEA binary |
| `npm-package` | 4/4 | tarball contains every runtime file, excludes dev/junk |
| `untouchable` | 5/5 | Pure-JS PDF 1.4 writer, Mail-Merge loops/conditionals, Ed25519+SHA-256 seal, ZIP-bomb & XML XXE guards |
| `ai-connectors-and-dx` | 12/12 | 44 agent tools, 5 built-in skills, `/tools`, `/review`, extended mutating ops, `dock doctor`, `dock mcp --hermes` |
| `e2e` | SKIP | no Playwright/Chromium in this environment |

**Total: 1,183 checks passing, 0 failing** (all via `npm test`), `e2e` SKIP. Every
save path is cross-checked: ZIP integrity, XML well-formedness, and OOXML part preservation.

## Design notes

- **Why hand-rolled?** DOCX is a ZIP of XML. Owning the parser means no 300 MB
  dependency tree, no bundler, and behaviour you can debug down to the byte.
- **Pagination** measures real block heights against the page content box, so pages
  break like Word instead of at fixed element counts.
- **Lists** are written as genuine OOXML numbering, not fake “•” characters: the label
  is rendered for display, the document stores `w:numPr` pointing at injected
  `abstractNum` definitions.

## Publishing to npm (owner only)

Publishing is done by the owner only — never by an agent, and never
without the owner's go-ahead. The package is live:
`dock-anything` on the npm registry —
<https://www.npmjs.com/package/dock-anything> — installable with
`npm install -g dock-anything`.

```bash
npm login                     # owner npm account, once per machine
npm run build:embed           # refresh dist/dock-anything.embed.js
npm test                      # includes tests/npm-package.test.mjs:
                              # the tarball must contain every runtime file
npm publish --dry-run         # inspect the tarball; prepublishOnly runs
                              # the packaging test first and aborts on failure
npm publish                   # publishes the version in package.json
```

Version rules: bump `version` in `package.json` for every publish, add a
`CHANGELOG.md` entry, and tag the release on GitHub (`vX.Y.Z`) per the
repo release flow. Never publish a version that is already on the
registry — npm rejects re-publishing the same version. Never store npm
credentials in the repo or in any config file; `npm login` keeps the
token in the user's own `~/.npmrc`.

Note: direct publishing with a granular token that bypasses 2FA ends in
January 2027. After that, use trusted publishing (OIDC via GitHub
Actions) or staged publishing with a maintainer approval.

## License

MIT — see [LICENSE](LICENSE).
