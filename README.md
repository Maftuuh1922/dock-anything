<p align="center">
  <img src="https://raw.githubusercontent.com/Maftuuh1922/dock-anything/master/site/art/logo.svg" alt="DockAnything logo" width="96" height="96">
</p>

<h1 align="center">DockAnything</h1>

<p align="center">
  <strong>Word-style <code>.docx</code> editor, native OOXML engine, and AI document platform — zero dependencies, zero containers (MIT).</strong>
</p>

<p align="center">
  <a href="https://maftuuh1922.github.io/dock-anything/">Website</a> ·
  <a href="https://maftuuh1922.github.io/dock-anything/playground.html">Live Playground</a> ·
  <a href="https://github.com/Maftuuh1922/dock-anything/releases/latest">Releases</a> ·
  <a href="https://github.com/Maftuuh1922/dock-anything/blob/master/CHANGELOG.md">Changelog</a> ·
  <a href="https://www.npmjs.com/package/dock-anything">npm</a>
</p>

<p align="center">
  <a href="https://maftuuh1922.github.io/dock-anything/playground.html"><img src="https://img.shields.io/badge/try-live%20playground-185ABD?style=flat-square" alt="Live Playground"></a>
  <a href="https://github.com/Maftuuh1922/dock-anything/releases/latest"><img src="https://img.shields.io/github/v/release/Maftuuh1922/dock-anything?label=release&color=185ABD&style=flat-square" alt="Latest release"></a>
  <a href="https://www.npmjs.com/package/dock-anything"><img src="https://img.shields.io/npm/v/dock-anything?color=0A0A0A&style=flat-square" alt="npm version"></a>
  <a href="https://github.com/Maftuuh1922/dock-anything/blob/master/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/dependencies-zero-10B981?style=flat-square" alt="Zero Dependencies">
  <img src="https://img.shields.io/badge/tests-1%2C186%20passing-10B981?style=flat-square" alt="Tests Passing">
</p>

---

Open, edit, redline, mail-merge, cryptographically seal, and export `.docx` to PDF right in the **browser**, **terminal**, or **any programming language** — with **no LibreOffice, no Docker containers, and zero runtime dependencies**.

Built for both **humans** and **AI agents**: ships an authentic Microsoft Word Fluent UI editor (Light & Dark), a **44-tool AI Chat sidebar** with 5 built-in skills (works completely offline or with OpenAI, Claude, Hermes, Ollama, Gemini, Groq, OpenRouter, DeepSeek), and a **35-tool MCP server**.

![DockAnything Word-style Fluent Editor — Light Mode with Word Blue Title Bar, Ribbon, Horizontal Ruler, Track Changes & Form Fields](https://raw.githubusercontent.com/Maftuuh1922/dock-anything/master/site/assets/readme-editor.png)

## Highlights

| Feature | What you get |
| :--- | :--- |
| **Microsoft Word Fluent Editor** | Authentic Word Blue title bar, floating Fluent Ribbon, horizontal centimeter ruler with indent & tab-stop handles, Light & Dark modes, Track Changes (`w:ins`/`w:del`), threaded comments, 5 interactive SDT fields (text, checkbox, dropdown, date, signature), headers/footers, footnotes, and TOC. |
| **Hermes-class AI Chat** | Integrated AI sidebar with **44 native document tools**, **5 built-in skills**, `/` slash command palette, millisecond tool telemetry, and full **offline mode** — or connect any LLM provider in one click. |
| **35-Tool MCP Server** | Connect Hermes Agent, Claude Desktop, or Cursor directly to your `.docx` workspace (`dock mcp`) with 35 tools, 2 MCP Resources, and 3 MCP Prompts. |
| **Mail-Merge, Seal & Pure-JS PDF** | Render `{tags}`, `{#each}` table loops, and `{#if}` conditionals; sign with tamper-evident **Ed25519 + SHA-256** audit seals; export **native PDF 1.4** completely offline. |
| **Universal Import** | Convert `.docx`, legacy `.doc` (native OLE2 parser), `.pdf`, `.odt`, `.rtf`, `.md`, `.html`, `.csv`, or `.txt` into one verified `.docx`. |
| **1-Click Auto-Update** | Automatic update check in CLI (`dock update`) and Web Editor (`↑ v2.x` title-bar badge) — updates in place while preserving your documents and AI config. |
| **Any Language, Zero Containers** | Drop-in browser bundle (`182.3 KB gzip`), React / Vue 3 / Svelte wrappers, plus zero-dependency SDKs for **Node.js, Python, Ruby, Java, PHP, Go, and Rust** via `dock rpc` or the standalone native binary. |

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

**Zero-install (Browser):** open the [Live Playground](https://maftuuh1922.github.io/dock-anything/playground.html), or embed a single script (`dist/dock-anything.standalone.js`, `182.3 KB gzip`) in any HTML page.

**Docker (optional self-hosted server):**

```bash
docker run --rm -p 8000:8000 ghcr.io/maftuuh1922/dock-anything:latest
```

---

## Quick Start (CLI)

```bash
dock                                                # launch the web editor at http://localhost:8000
dock chat contract.docx                             # chat with AI on a document in the terminal
dock chat contract.docx -m "/skill contract-review" # run a built-in review playbook
dock mcp                                            # start the 35-tool MCP server (stdio)
dock mcp --hermes                                   # print ready-to-paste Hermes Agent MCP config
dock import report.pdf out.docx                     # import PDF/DOC/ODT/RTF/MD/HTML/CSV -> verified DOCX
dock merge tpl.docx --data data.json -o out.docx    # render Mail-Merge template
dock seal out.docx --signer "Legal Team"            # apply Ed25519 + SHA-256 audit seal
dock verify-seal out.docx                           # verify integrity & cryptographic signature
dock pdf out.docx --native                          # export Pure-JS PDF 1.4 (offline, zero deps)
dock doctor                                         # verify environment & AI connector readiness
dock update                                         # update in place to the latest release
```

---

## AI Chat & Built-in Skills

Open the **AI Chat** drawer in the editor (or run `dock chat file.docx`) to run multi-step document edits, audits, mail-merges, and cryptographic seals with real-time execution telemetry.

![DockAnything Dark Mode with AI Chat executing set_watermark, accept_changes, and seal_document](https://raw.githubusercontent.com/Maftuuh1922/dock-anything/master/site/assets/readme-hermes-chat-dark.png)

Type `/` in the composer to open the floating **Slash Command & Skills Palette**:

![DockAnything Slash Command and Built-in Agent Skills Popover](https://raw.githubusercontent.com/Maftuuh1922/dock-anything/master/site/assets/readme-hermes-chat-popover.png)

| Command / Skill | What it does |
| :--- | :--- |
| `/skill contract-review` | Audits risky clauses, scans placeholders, applies tracked redlines, adds legal comments, sets `DRAFT` watermark |
| `/skill mail-merge-seal` | Renders `{tags}` / `{#each}` / `{#if}`, applies Ed25519 + SHA-256 audit seal, exports Pure-JS PDF 1.4 |
| `/skill executive-polish` | Cleans heading hierarchy, rebuilds Table of Contents, adds header/footer + page numbers, polishes typography |
| `/skill compliance-audit` | Multi-role editorial review (drafter, fact, legal, style) + structural verification report |
| `/skill table-analytics` | Inspects tables, appends/updates rows & cells, formats headers, and summarizes tabular numbers |
| `/tools` · `/review` · `/toc` · `/landscape` · `/portrait` | Instant tool list, quick audit, TOC rebuild, and page orientation toggle |

<details>
<summary>Preview Light Mode (Word Blue Title Bar + AI Chat)</summary>
<br>

![DockAnything Light Mode with Word Blue Title Bar and AI Chat](https://raw.githubusercontent.com/Maftuuh1922/dock-anything/master/site/assets/readme-hermes-chat-light.png)

</details>

### Supported AI Providers (Optional — Works Offline by Default)

| Provider | API Key | How to connect |
| :--- | :--- | :--- |
| **Offline Agent** | None | Built-in default. Runs all 44 tools & 5 skills deterministically on-device. |
| **Ollama / LM Studio** | None (local) | Open **Settings** → Quick-Connect preset (`11434` / `1234`). |
| **Hermes / OpenCode** | Local | Open **Settings** → select `Hermes` or `OpenCode`, or run `dock ai set hermes`. |
| **OpenAI / Claude** | Required | Open **Settings** → paste key, or set `DOCK_AI_API_KEY` (saved with mode `0600`, never logged). |
| **Gemini / OpenRouter / Groq / DeepSeek** | Required | One-click Quick-Connect preset in **Settings**. |

---

## Connect to AI Agents (MCP)

DockAnything includes a **35-tool MCP server** (`stdio`) with **2 Resources** (`dock://workspace`, `dock://file/<name>`) and **3 Prompts** (`contract_review`, `mail_merge_and_seal`, `redline_compare`).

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
| :--- | :--- |
| **Create & Import** | `dock_generate`, `dock_import`, `dock_list`, `dock_open`, `dock_save` |
| **Read & Edit** | `dock_read`, `dock_structure`, `dock_replace`, `dock_insert_paragraph`, `dock_delete_block`, `dock_format`, `dock_set_paragraph`, `dock_set_list`, `dock_insert_table`, `dock_image_insert`, `dock_set_page` |
| **Word Parts & Review** | `dock_header_set`, `dock_footer_set`, `dock_footnote_add`, `dock_comment_add`, `dock_toc_update`, `dock_review`, `dock_compare`, `dock_watermark`, `dock_field` |
| **Document API & Enterprise** | `dock_doc_api`, `dock_mail_merge`, `dock_seal_sign`, `dock_seal_verify`, `dock_export_pdf` |
| **Agent Workflows & Data** | `dock_chat`, `dock_negotiate`, `dock_board`, `dock_bind`, `dock_refresh` |
| **Resources (2)** | `dock://workspace`, `dock://file/<name>` |
| **Prompts (3)** | `contract_review`, `mail_merge_and_seal`, `redline_compare` |

Paths are strictly confined to `DOCK_WORKSPACE` (path traversal is rejected), and every save validates ZIP/XML integrity before writing to disk.

</details>

---

## Programmatic Usage & Multi-Language SDKs

Render a template, apply a watermark and Ed25519 cryptographic seal, and export a Pure-JS PDF 1.4 in a few lines — **zero containers, zero LibreOffice**:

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

### Browser & Multi-Language Support

| Platform / Language | Package / Entry Point | Transport |
| :--- | :--- | :--- |
| **HTML / Vanilla JS** | `dist/dock-anything.standalone.js` (`182.3 KB gzip`) | Zero-server browser bundle |
| **React / Vue 3 / Svelte** | `dock-anything/react`, `dock-anything/vue`, `dock-anything/svelte` | Browser component wrappers |
| **Node.js / TypeScript** | `require('dock-anything')` / `import from 'dock-anything'` | Direct in-process |
| **Python 3** | `sdk/python/dock_anything.py` (stdlib only, 0 pip deps) | `dock rpc` stdio / HTTP / Native SEA binary |
| **Ruby 3** | `sdk/ruby/dock_anything.rb` (stdlib only, 0 gems) | `dock rpc` stdio / HTTP / Native SEA binary |
| **Java 17+** | `sdk/java/DockAnything.java` (stdlib only, 0 jars) | `dock rpc` stdio / HTTP / Native SEA binary |
| **PHP 8+** | `sdk/php/DockAnything.php` (stdlib only) | `dock rpc` stdio / HTTP / Native SEA binary |
| **Go 1.21+** | `sdk/go/dockanything.go` (stdlib only) | `dock rpc` stdio / HTTP / Native SEA binary |
| **Rust** | `sdk/rust/src/lib.rs` (stdlib only) | `dock rpc` stdio / HTTP / Native SEA binary |

<details>
<summary>View REST API &amp; Universal Import endpoints</summary>

Start the HTTP server with `dock serve` (default port `8000`, OpenAPI spec at `/openapi.json`):

| Endpoint | Purpose |
| :--- | :--- |
| `POST /api/v1/render` | JSON document spec → `.docx`, `.html`, `.md`, or `.pdf` |
| `POST /api/v1/import` | Upload `.pdf`, `.doc`, `.odt`, `.rtf`, `.md`, `.html`, `.csv`, `.txt` → verified `.docx` |
| `POST /api/v1/doc-api` | Canonical Document API (`Query -> Target -> Mutate -> Receipt`) |
| `POST /api/v1/chat` | Agentic AI chat (44 tools + 5 skills) against a document |
| `GET/POST /api/v1/settings/ai` | Read/save AI provider settings & test connection |
| `GET /api/v1/update/status` · `POST /api/v1/update/apply` | Check latest GitHub release & trigger 1-click in-place self-update |
| `POST /api/v1/bind` · `POST /api/v1/refresh` | Bind paragraphs/cells to live JSON/CSV/URL data and refresh |
| `POST /api/v1/negotiate` · `POST /api/v1/board` | Two-agent bounded negotiation & 4-role editorial board |

**Universal Import formats:** `.docx`, `.doc` (built-in OLE2 parser), `.md`, `.txt`, `.csv`, `.html` work with zero external tools. `.pdf`, `.odt`, and `.rtf` use optional LibreOffice or PyMuPDF when installed.

</details>

---

## Updating, Uninstalling & Troubleshooting

| Action | Command |
| :--- | :--- |
| **Update in place** (keeps docs & AI config) | `dock update` or click **`↑ v2.x`** in the Web Editor title bar (or `npm install -g dock-anything@latest`) |
| **Check version & health** | `dock --version && dock doctor` |
| **Uninstall** | `npm uninstall -g dock-anything` |

<details>
<summary>FAQ &amp; Troubleshooting</summary>

| Problem | Fix |
| :--- | :--- |
| `dock: command not found` | Open a new terminal, or ensure npm's global bin (`npm prefix -g`) is in your `PATH`. |
| AI Chat shows **Offline Agent** | Expected without an API key — all 44 tools & 5 skills still work offline. Click `Offline Agent ⌄` or **Settings** to connect OpenAI, Claude, Hermes, or Ollama. |
| PDF export fails with `no converter found` | Use the built-in zero-dependency writer: `dock pdf out.docx --native` (or `doc.export.toPdf()`). |
| `STALE_TARGET` error in API/SDK | Document revision changed after your query. Re-run `query.match(...)` to fetch fresh targets before mutating. |
| ZIP bomb or XML `DOCTYPE` rejected | Security hardening (`engine/zip.js`, `engine/xml.js`) blocks unsafe archives and XXE entities by default. |
| How to verify a signed `.docx`? | Run `dock verify-seal file.docx` (or `doc.seal.verify()`). Any byte edit after signing immediately marks `valid: false`. |

</details>

---

## Verification & Tests

Run `npm test` — verified on **v2.1.1 (15 December 2026)**: **1,186 checks passing, 0 failing across 32 suites** (`e2e` skipped when Playwright is absent). Every save path validates ZIP integrity, XML well-formedness, and untouched OOXML part preservation.

<details>
<summary>View breakdown of all 32 test suites (1,186 passing)</summary>

| Suite | Checks | Coverage |
| :--- | ---: | :--- |
| `editor` | 266/266 | Editor widget, Word Fluent Ribbon, Ruler, TOC, footnotes, comments, tracked replace, AI Chat |
| `ooxml-parts` | 138/138 | Headers/footers, footnotes, TOC, comments |
| `fidelity` | 121/121 | Round-trip OOXML fidelity: zero parts lost, untouched parts byte-identical |
| `mcp` | 100/100 | JSON-RPC stdio, 35 tools + 2 resources + 3 prompts, Mail-Merge, Seal, PDF, Compare |
| `engine` | 79/79 | OOXML engine round-trip, fonts, lists, tables, page setup, tracked find/replace |
| `images` | 62/62 | First-class OOXML drawings & media preservation |
| `ai-settings` | 50/50 | Multi-provider switching, presets, per-provider key storage |
| `api` | 39/39 | REST endpoints, doc-api, chat, import, update API, tenant auth |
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

## Acknowledgements & License

Agentic chat UX, skills, and slash-command architecture inspired by [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research.

MIT, © 2026 Maftuuh1922 / NeovarchLabs. See [LICENSE](https://github.com/Maftuuh1922/dock-anything/blob/master/LICENSE) and [CHANGELOG.md](https://github.com/Maftuuh1922/dock-anything/blob/master/CHANGELOG.md).
