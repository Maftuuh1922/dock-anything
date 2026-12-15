<p align="center">
  <img src="site/art/logo.svg" alt="DockAnything logo" width="128" height="128">
</p>

<h1 align="center">DockAnything</h1>

<p align="center">
  <a href="https://maftuuh1922.github.io/dock-anything/">Website</a> ·
  <a href="https://maftuuh1922.github.io/dock-anything/playground.html">Live Playground</a> ·
  <a href="https://github.com/Maftuuh1922/dock-anything/releases/latest">Releases</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://www.npmjs.com/package/dock-anything">npm</a>
</p>

<p align="center">
  <a href="https://maftuuh1922.github.io/dock-anything/playground.html"><img src="https://img.shields.io/badge/try-live%20playground-B00020" alt="Live Playground"></a>
  <a href="https://github.com/Maftuuh1922/dock-anything/releases/latest"><img src="https://img.shields.io/github/v/release/Maftuuh1922/dock-anything?label=release&color=B00020" alt="Latest release"></a>
  <a href="https://www.npmjs.com/package/dock-anything"><img src="https://img.shields.io/npm/v/dock-anything?color=0A0A0A" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-informational" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/dependencies-zero-10B981" alt="Zero Dependencies">
  <img src="https://img.shields.io/badge/tests-1%2C183%20passing-10B981" alt="Tests">
</p>

**A Word-style `.docx` editor, own OOXML engine, and AI document toolkit in one zero-dependency package (MIT).
Open, edit, mail-merge, cryptographically seal, and export `.docx` to PDF right in the browser, terminal, or from any programming language — with no LibreOffice, no Docker containers, and no external servers required.
Built for both humans and AI agents: includes a Hermes-class AI Chat sidebar (44 tools + 5 built-in skills) and a 35-tool MCP server.**

Use any model that speaks OpenAI or Anthropic APIs — OpenAI, Hermes, Claude, OpenCode, Ollama, LM Studio, Gemini, OpenRouter, Groq, or DeepSeek — or run completely **offline** with zero API key.

<table>
  <tr>
    <td><b>Word-style editor</b></td>
    <td>Browser editor with Ribbon, Track Changes (<code>w:ins</code>/<code>w:del</code>), threaded comments, 5 interactive SDT fields (text, checkbox, dropdown, date, signature), headers/footers, footnotes, and TOC.</td>
  </tr>
  <tr>
    <td><b>Hermes-class AI Chat</b></td>
    <td>Dark &amp; Light AI sidebar with 44 native document tools, 5 built-in skills, <code>/</code> slash command palette, step telemetry, and full offline mode — or connect any LLM provider in one click.</td>
  </tr>
  <tr>
    <td><b>35-tool MCP server</b></td>
    <td>Let Hermes Agent, Claude Desktop, or Cursor read, edit, redline, mail-merge, seal, and export real <code>.docx</code> files directly (<code>dock mcp</code>), plus 2 MCP Resources and 3 MCP Prompts.</td>
  </tr>
  <tr>
    <td><b>Mail-Merge, Seal &amp; PDF</b></td>
    <td>Render <code>{{tags}}</code>, <code>{{#each}}</code> table loops, and <code>{{#if}}</code> conditionals; sign with a tamper-evident Ed25519 + SHA-256 audit seal; export native PDF 1.4 completely offline.</td>
  </tr>
  <tr>
    <td><b>Universal import</b></td>
    <td>Import <code>.docx</code>, legacy <code>.doc</code> (native parser), <code>.pdf</code>, <code>.odt</code>, <code>.rtf</code>, <code>.md</code>, <code>.html</code>, <code>.csv</code>, or <code>.txt</code> into one verified <code>.docx</code>.</td>
  </tr>
  <tr>
    <td><b>Any language, zero containers</b></td>
    <td>Embed in React, Vue 3, Svelte, or plain HTML (<code>170.8 KB gzip</code>), or call from <b>Node.js, Python, Ruby, Java, PHP, Go, and Rust</b> via <code>dock rpc</code> or the standalone native binary.</td>
  </tr>
</table>

<p align="center">
  <img src="site/assets/readme-hermes-chat-dark.png" alt="DockAnything v2.0 Playground with Hermes-class AI Chat" width="880">
</p>

---

## Quick Install

**npm (Node.js 18+):**

```bash
npm install -g dock-anything
```

**One-line installer (Linux / macOS):**

```bash
curl -fsSL https://raw.githubusercontent.com/Maftuuh1922/dock-anything/master/install.sh | sh
```

**No install (try in browser):** open the [Live Playground](https://maftuuh1922.github.io/dock-anything/playground.html), or drop one script tag (`dist/dock-anything.standalone.js`, `170.8 KB gzip`) into any HTML page.

**Docker (optional self-hosted server):**

```bash
docker run --rm -p 8000:8000 ghcr.io/maftuuh1922/dock-anything:latest
```

---

## Getting Started

```bash
dock                                            # open the web editor at http://localhost:8000
dock chat contract.docx                         # chat with AI on a document in the terminal
dock chat contract.docx -m "/skill contract-review"  # run a built-in review skill
dock mcp                                        # start the 35-tool MCP server (stdio)
dock mcp --hermes                               # print ready-to-paste Hermes Agent MCP config
dock import report.pdf out.docx                 # import PDF/DOC/ODT/RTF/MD/HTML/CSV -> verified DOCX
dock merge tpl.docx --data data.json -o out.docx  # run Mail-Merge template
dock seal out.docx --signer "Legal Team"        # apply Ed25519 + SHA-256 audit seal
dock verify-seal out.docx                       # verify document integrity & signature
dock pdf out.docx --native                      # export Pure-JS PDF 1.4 (offline, zero deps)
dock doctor                                     # check environment & AI connector readiness
dock update                                     # update in place to the latest release
```

Live demo & zero-server playground: <https://maftuuh1922.github.io/dock-anything/playground.html>

---

## Documentation

A plain-language guide. Pick only the part you need.

### What is DockAnything?

<table>
  <tr><td><b>What it is</b></td><td>A complete Word (<code>.docx</code>) editor and automation engine built from scratch in pure JavaScript with zero npm dependencies.</td></tr>
  <tr><td><b>Your machine is the engine</b></td><td>Parsing, editing, mail-merge, cryptographic sealing, and PDF 1.4 export all run locally in your browser or Node process — no cloud lock-in, no LibreOffice container.</td></tr>
  <tr><td><b>Works for humans &amp; AI</b></td><td>Humans get a familiar Word-style editor + AI chat sidebar; AI agents get a deterministic <code>Query -&gt; Target -&gt; Mutate -&gt; Receipt</code> API and 35 MCP tools.</td></tr>
  <tr><td><b>What leaves your PC</b></td><td>Nothing by default. Data only leaves your machine if you connect an online AI provider for chat.</td></tr>
</table>

### Step 1: Open the Editor

| Way to use | How |
|---|---|
| **Local web editor** | Run `dock` in your terminal and open `http://localhost:8000`. |
| **Zero-server Playground** | Open [Playground](https://maftuuh1922.github.io/dock-anything/playground.html) — runs 100% in your browser tab. |
| **Embed in HTML** | Include `dist/dock-anything.standalone.js` and call `DockAnything.mount(el, { docx })`. |
| **React / Vue / Svelte** | Import from `dock-anything/react`, `dock-anything/vue`, or `dock-anything/svelte`. |

<p align="center">
  <img src="site/assets/readme-editor.png" alt="DockAnything Word-style browser editor" width="840">
</p>

### Step 2: Chat with AI & Built-in Skills

Open the **AI Chat** drawer in the editor (or run `dock chat file.docx`). Type `/` to open the floating **Slash Command & Skills Palette**.

<p align="center">
  <img src="site/assets/readme-hermes-chat-popover.png" alt="Hermes-class Slash Command & Skills Popover" width="840">
</p>

| Command / Skill | What it does |
|---|---|
| `/skill contract-review` | Audits risky clauses, scans placeholders, applies tracked redlines, adds legal comments, sets `DRAFT` watermark |
| `/skill mail-merge-seal` | Renders `{{tags}}` / `{{#each}}` / `{{#if}}`, applies Ed25519 + SHA-256 audit seal, exports Pure-JS PDF 1.4 |
| `/skill executive-polish` | Cleans heading hierarchy, rebuilds Table of Contents, adds header/footer + page numbers, polishes typography |
| `/skill compliance-audit` | Multi-role editorial review (drafter, fact, legal, style) + structural verification report |
| `/skill table-analytics` | Inspects tables, appends/updates rows & cells, formats headers, and summarizes tabular numbers |
| `/tools` · `/review` · `/toc` · `/landscape` · `/portrait` | Instant tool list, quick audit, TOC rebuild, and page orientation toggle |

**Connect an AI provider (optional — works offline without one):**

| Provider | Key needed? | How to connect |
|---|---|---|
| **Offline Agent** | **No** | Built-in default. Runs all 44 tools & 5 skills deterministically on-device. |
| **Ollama / LM Studio** | **No, free** | Click **AI Settings** → Quick-Connect template (local `11434` / `1234`). |
| **Hermes / OpenCode** | Local | Click **AI Settings** → select `Hermes` or `OpenCode`, or `dock ai set hermes`. |
| **OpenAI / Claude** | Yes | Click **AI Settings** → paste key, or set `DOCK_AI_API_KEY` (stored with mode `0600`, never logged). |
| **Gemini / OpenRouter / Groq / DeepSeek** | Yes | One-click Quick-Connect preset in **AI Settings**. |

<details>
<summary>Preview Light theme AI Chat</summary>
<br>
<p align="center">
  <img src="site/assets/readme-hermes-chat-light.png" alt="DockAnything Hermes-class AI Chat in Light Mode" width="840">
</p>
</details>

### Step 3: Connect to AI Agents (MCP)

DockAnything ships a **35-tool MCP server** (`stdio`) with **2 Resources** (`dock://workspace`, `dock://file/<name>`) and **3 Prompts** (`contract_review`, `mail_merge_and_seal`, `redline_compare`).

**Hermes Agent (one command):**

```bash
dock mcp --hermes
```

**Claude Desktop / Cursor (`mcpServers`):**

```json
{
  "mcpServers": {
    "dock-anything": {
      "command": "dock",
      "args": ["mcp"],
      "env": { "DOCK_WORKSPACE": "/path/to/your/docs" }
    }
  }
}
```

<details>
<summary>View all 35 MCP tools, 2 Resources &amp; 3 Prompts</summary>

| Category | Tools |
|---|---|
| **Create & Import** | `dock_generate`, `dock_import`, `dock_list`, `dock_open`, `dock_save` |
| **Read & Edit** | `dock_read`, `dock_structure`, `dock_replace`, `dock_insert_paragraph`, `dock_delete_block`, `dock_format`, `dock_set_paragraph`, `dock_set_list`, `dock_insert_table`, `dock_image_insert`, `dock_set_page` |
| **Word Parts & Review** | `dock_header_set`, `dock_footer_set`, `dock_footnote_add`, `dock_comment_add`, `dock_toc_update`, `dock_review`, `dock_compare`, `dock_watermark`, `dock_field` |
| **Enterprise & Document API** | `dock_doc_api`, `dock_mail_merge`, `dock_seal_sign`, `dock_seal_verify`, `dock_export_pdf` |
| **Agent Workflows & Data** | `dock_chat`, `dock_negotiate`, `dock_board`, `dock_bind`, `dock_refresh` |
| **Resources (2)** | `dock://workspace`, `dock://file/<name>` |
| **Prompts (3)** | `contract_review`, `mail_merge_and_seal`, `redline_compare` |

Paths are strictly confined to `DOCK_WORKSPACE` (path traversal is rejected), and every save verifies ZIP/XML integrity before writing to disk.

</details>

### Step 4: Automate Documents (Code, Mail-Merge, Seal & PDF)

Generate a contract from a template, sign it with an Ed25519 + SHA-256 audit seal, and export a Pure-JS PDF 1.4 — **zero containers, zero LibreOffice**:

```js
const fs = require('node:fs');
const { openDocument } = require('dock-anything');

const doc = await openDocument('./msa-template.docx');
doc.renderTemplate({
  client: { name: 'PT Nusantara Digital' },
  items: [
    { name: 'Platform License', qty: 1, price: '$4,800' },
    { name: 'Priority Support', qty: 12, price: '$1,200' },
  ],
  includeSla: true,
});
doc.watermark.set({ text: 'EXECUTED', diagonal: true });
const seal = doc.seal.sign({ signer: 'Legal Automation Bot' });

fs.writeFileSync('msa-final.docx', await doc.export.toDocx());
fs.writeFileSync('msa-final.pdf', await doc.export.toPdf()); // Pure-JS PDF 1.4 offline
console.log(doc.seal.verify().valid, seal.digest);
```

**Call from any programming language (zero containers):**

| Language | Package / File | Transport |
|---|---|---|
| **JavaScript / TypeScript** | `require('dock-anything')` / `import from 'dock-anything'` | Direct in-process (Node & Browser) |
| **React / Vue 3 / Svelte** | `dock-anything/react`, `dock-anything/vue`, `dock-anything/svelte` | Browser component wrappers |
| **Python 3** | `sdk/python/dock_anything.py` (stdlib only, 0 pip deps) | `dock rpc` stdio / HTTP / Native SEA binary |
| **Ruby 3** | `sdk/ruby/dock_anything.rb` (stdlib only, 0 gems) | `dock rpc` stdio / HTTP / Native SEA binary |
| **Java 17+** | `sdk/java/DockAnything.java` (stdlib only, 0 jars) | `dock rpc` stdio / HTTP / Native SEA binary |
| **PHP 8+** | `sdk/php/DockAnything.php` (stdlib only) | `dock rpc` stdio / HTTP / Native SEA binary |
| **Go 1.21+** | `sdk/go/dockanything.go` (stdlib only) | `dock rpc` stdio / HTTP / Native SEA binary |
| **Rust** | `sdk/rust/src/lib.rs` (stdlib only) | `dock rpc` stdio / HTTP / Native SEA binary |

<details>
<summary>View REST API &amp; Universal Import details</summary>

Start the HTTP server with `dock serve` (default port `8000`, OpenAPI spec at `/openapi.json`):

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/render` | JSON document spec → `.docx`, `.html`, `.md`, or `.pdf` |
| `POST /api/v1/import` | Upload `.pdf`, `.doc`, `.odt`, `.rtf`, `.md`, `.html`, `.csv`, `.txt` → verified `.docx` |
| `POST /api/v1/doc-api` | Canonical Document API (`Query -> Target -> Mutate -> Receipt`) |
| `POST /api/v1/chat` | Agentic AI chat (44 tools + 5 skills) against a document |
| `GET /api/v1/settings/ai` · `POST /api/v1/settings/ai` | Read/save AI provider settings & test connection |
| `POST /api/v1/bind` · `POST /api/v1/refresh` | Bind paragraphs/cells to live JSON/CSV/URL data and refresh |
| `POST /api/v1/negotiate` · `POST /api/v1/board` | Two-agent bounded negotiation & 4-role editorial board |

**Universal Import formats:** `.docx`, `.doc` (built-in OLE2 parser), `.md`, `.txt`, `.csv`, `.html` work with zero external tools. `.pdf`, `.odt`, and `.rtf` use optional LibreOffice or PyMuPDF when installed.

</details>

### Updating and Uninstalling

| Action | Command |
|---|---|
| **Update** (keeps config & docs) | `dock update` (or `npm install -g dock-anything@latest`) |
| **Check version & health** | `dock --version && dock doctor` |
| **Uninstall** | `npm uninstall -g dock-anything` |

### FAQ and Troubleshooting

| Problem | Fix |
|---|---|
| `dock: command not found` | Open a new terminal, or ensure npm's global bin (`npm prefix -g`) is in your `PATH`. |
| AI Chat says **Offline Agent** | That's normal without an API key — all 44 tools & 5 skills still work offline. Click the model pill (`Offline Agent ⌄`) or **AI Settings** to connect OpenAI, Claude, Hermes, or local Ollama. |
| PDF export fails with `no converter found` | Use the built-in zero-dependency writer: `dock pdf out.docx --native` (or `doc.export.toPdf()`). Only `dock export pdf` requires optional LibreOffice. |
| `STALE_TARGET` error in API/SDK | Document revision changed after your query. Re-run `query.match(...)` to fetch fresh targets before mutating. |
| ZIP bomb or XML `DOCTYPE` rejected | Security hardening (`engine/zip.js`, `engine/xml.js`) blocks unsafe archives and XXE entities by default. |
| How do I verify a signed `.docx`? | Run `dock verify-seal file.docx` (or `doc.seal.verify()`). Any byte edit after signing immediately marks `valid: false`. |

Still stuck? Open an [issue on GitHub](https://github.com/Maftuuh1922/dock-anything/issues) or inspect [CHANGELOG.md](CHANGELOG.md).

---

## Verification & Tests

Run `npm test` — verified on **v2.1.0 (15 December 2026)**: **1,186 checks passing, 0 failing across 32 suites** (`e2e` skipped when Playwright is absent). Every save path validates ZIP integrity, XML well-formedness, and untouched OOXML part preservation.

<details>
<summary>View breakdown of all 32 test suites (1,186 passing)</summary>

| Suite | Checks | Coverage |
|---|---:|---|
| `editor` | 266/266 | Editor widget, Ribbon, TOC, footnotes, comments, tracked replace, AI Chat composer |
| `ooxml-parts` | 138/138 | Headers/footers, footnotes, TOC, comments |
| `fidelity` | 121/121 | Round-trip OOXML fidelity: zero parts lost, untouched parts byte-identical |
| `mcp` | 100/100 | JSON-RPC stdio, 35 tools + 2 resources + 3 prompts, Mail-Merge, Seal, PDF, Compare |
| `engine` | 79/79 | OOXML engine round-trip, fonts, lists, tables, page setup, tracked find/replace |
| `images` | 62/62 | First-class OOXML drawings & media preservation |
| `ai-settings` | 50/50 | Multi-provider switching, presets, per-provider key storage |
| `api` | 39/39 | REST endpoints, doc-api, chat, import, tenant auth |
| `proof` | 39/39 | Provenance & round-trip-stable block IDs |
| `update` | 33/33 | `dock update` self-updater, 6h cache, offline fallback, version verify & rollback |
| `import` | 27/27 | Universal import sniffing, verify gate, fail-safe writes |
| `chat` | 25/25 | Agentic chat, local intents, provider envelopes, verify-before-save |
| `precedent` | 22/22 | Precedent warnings & cross-document audit |
| `cli` | 19/19 | CLI subcommands & JSON output |
| `evidence-report` | 17/17 | Block-cited verification reports |
| `negotiation` | 16/16 | Two-agent bounded contract negotiation |
| `site-assets` | 16/16 | Landing page art, assets & `docs/` build parity |
| `goal` · `board` | 14 + 14 | Autonomous goal loop & 4-role editorial board |
| `bindings` · `ai-connectors-and-dx` | 12 + 12 | Live data bindings, 44 agent tools, 5 skills, `dock doctor`, `dock mcp --hermes` |
| `tenant` · `pdf` · `index` · `embed` · `doc-api` · `openapi` | 9+9+8+7+7+6 | Multi-tenant keys, PDF export, memory index, embeds, Document API, OpenAPI |
| `multilang-rpc` · `enterprise-upgrade` · `untouchable` · `npm-package` | 5+5+5+4 | 6 language SDKs, SDT widgets, Pure-JS PDF 1.4, Mail-Merge, Ed25519 Seal, ZIP/XXE guards, tarball checks |
| `e2e` | SKIP | Browser E2E (runs when Playwright/Chromium is installed) |

</details>

---

## Acknowledgements

Agentic chat UX, skills, and slash-command architecture inspired by [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research.

---

## License

MIT, © 2026 Maftuuh1922 / NeovarchLabs. See [`LICENSE`](LICENSE) and [`CHANGELOG.md`](CHANGELOG.md).
