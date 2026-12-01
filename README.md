# DockAnything

**Document engine, editor, and MCP server — built from scratch, not a wrapper.**

![DockAnything editor](docs/screenshot.png)

*The editor rendering a real DOCX: own ZIP+XML parser, own OOXML serializer, own
renderer — typing, bold toolbar, tracked save (`dock:save` → 22.5 KB) all live in
this frame.*

DockAnything reads, edits, and writes Word (DOCX) files with its own ZIP parser,
XML parser, OOXML model, serializer, and browser renderer. It ships as:

- an **engine** you can run in Node or the browser (zero dependencies),
- an **embeddable web editor** (own renderer, not ProseMirror, not SuperDoc),
- an **MCP server** so AI agents (Hermes, opencode, Claude Code, Cursor…) can read
  and edit DOCX files with tracked changes,
- a **CLI-style HTTP contract** any backend can serve: `GET` a file, `POST` a file.

```
engine/zip.js      ZIP reader/writer (store + deflate, browser & Node)
engine/xml.js      XML parser/serializer for OOXML
engine/docx.js     document.xml -> model -> document.xml (round-trip safe)
engine/ops.js      replace / tracked changes / format / insert / delete
editor/dock-anything.js   browser widget (render, edit, toolbar, save)
server/mcp.js      MCP server (JSON-RPC over stdio, 10 tools)
server/http.js     reference HTTP server + demo
demo/index.html    self-contained demo page
```

## Engine guarantees (tested)

- **Round-trip fidelity**: parse a real DOCX → serialize → parse again → identical
  text, paragraph count, bold runs, and tables. Unmodeled OOXML constructs are kept
  as raw XML, so nothing is silently dropped.
- **Valid output**: written files pass Python `zipfile.testzip()` + XML
  well-formedness checks, and reopen in the engine.
- **Tracked changes**: `w:ins` / `w:del` with author + date, accept/reject flow.

## Quick start — web

```html
<div id="editor" data-dock-anything
     data-src="/doc" data-save-url="/save"
     data-locale="id" style="height:80vh"></div>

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
| `/save` | POST | raw `.docx` bytes (`Content-Type: …wordprocessingml.document`) | `{"ok":true,"saved":"…","bytes":N}` |

Run the demo:

```bash
node server/http.js 8000     # then open http://127.0.0.1:8000
```

### Widget API

```js
const ed = DockAnythingEditor.mount('#editor', { src: '/doc', saveUrl: '/save' });
ed.document    // live model (blocks/paragraphs/runs)
ed.save();      // serialize + POST
ed.download();  // serialize + browser download
ed.reload();    // re-fetch data-src
ed.destroy();
```

Events (all bubble): `dock:ready`, `dock:save`, `dock:download`, `dock:open`,
`dock:change`, `dock:error`. State attributes: `data-dock-state`,
`data-dock-save`, `data-dock-dirty`.

## Quick start — AI agents (MCP)

```bash
node server/mcp.js                    # stdio transport
DOCK_WORKSPACE=/path/to/docs node server/mcp.js   # restrict file access
```

Register with Hermes:

```bash
hermes mcp add dock-anything --command node --args /data/home/dock-anything/server/mcp.js
hermes mcp test dock-anything
```

Or with any other MCP client (Claude Code, opencode, Cursor):

```json
{ "mcpServers": { "dock-anything": {
    "command": "node",
    "args": ["/path/to/dock-anything/server/mcp.js"],
    "env": { "DOCK_WORKSPACE": "/path/to/docs" } } } }
```

### Tools (10)

| Tool | Purpose |
|---|---|
| `dock_list` | list `.docx` files in the workspace |
| `dock_open` | open a file, return structure summary + document id |
| `dock_read` | full text, or one paragraph by id |
| `dock_structure` | every block with id/type/style/text |
| `dock_replace` | find & replace; `tracked:true` records a Word tracked change |
| `dock_insert_paragraph` | insert after a block id (optional `style: "Heading1"`) |
| `dock_delete_block` | delete a top-level block |
| `dock_format` | bold/italic/underline/strike/color/size on a character range |
| `dock_review` | accept or reject all tracked changes |
| `dock_save` | write the document back to disk |

Security: every path is confined to `DOCK_WORKSPACE` — `../../etc/passwd` is
rejected. Edits are in-memory until `dock_save`.

Example agent flow:

> "Open contract.docx, replace 'Party A' with 'PT Maju Jaya' as a tracked change
> authored by 'Legal-Bot', then save."

## Tests

```bash
node tests/engine.test.mjs   # 20 checks: round-trip, tracked changes, python zip validation
node tests/mcp.test.mjs      # 19 checks: real JSON-RPC handshake, 10 tools, path escape
node tests/e2e.test.mjs      # 14 checks: real Chromium, render, type, bold, save, python check
```

## Design notes

- **Why hand-rolled?** DOCX is a ZIP of XML. Owning the parser means no 300 MB
  dependency tree, no bundler, and behavior you can debug down to the byte.
- **Round-trip strategy**: only `word/document.xml` is regenerated; every other
  package part (styles, numbering, media, headers) is copied byte-for-byte.
  Inside `document.xml`, elements the model does not understand are preserved as
  raw XML at their original position.
- **Tracked changes** map 1:1 to OOXML `w:ins`/`w:del`, so Word's Review pane
  shows them natively.

## License

MIT — see [LICENSE](LICENSE).
