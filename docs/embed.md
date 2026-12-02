# Pasang di SaaS kamu — DockAnything embed (Fase 7)

DockAnything is a document editor in the browser, the Dock way — one
package (CLI + MCP + REST + agent kit + AI chat + embeddable SDK + prompt
pack). This page is the embed part: put a Word view + agent into your own
SaaS or website with one line, from any stack.

## 1. Run the server

```sh
npx dock-anything serve 8000        # or: node server/http.js 8000
# DOCK_WORKSPACE=/srv/docs node server/http.js 8000   # serve documents from here
```

The server serves the editor at `/`, the bundle at
`/dock-anything.embed.js`, and the REST API at `/api/v1`.

## 2. Generate your snippet

```sh
dock embed --api https://docs.contoh.com --file kontrak.docx
```

Output (paste it into your page — it is one line):

```html
<script src="https://docs.contoh.com/dock-anything.embed.js"></script><dock-anything-editor api="https://docs.contoh.com" file="kontrak.docx"></dock-anything-editor>
```

That is the whole install. The element mounts the editor inside an
isolated iframe, so your page's CSS and JS cannot break it (and it cannot
break your page).

## 3. Iframe mode (no web component)

If you prefer raw HTML, or your stack strips custom elements:

```html
<iframe src="https://docs.contoh.com/?file=kontrak.docx" width="100%" height="600" frameborder="0" allowfullscreen></iframe>
```

`dock embed` prints this form too.

## 4. Per-tenant keys

Give each customer their own key so one tenant can never read another's
documents (see `dock keys --help`):

```sh
dock keys create acme --workspace /srv/docs/acme
dock embed --api https://docs.contoh.com --file kontrak.docx --key dk_acme_…
```

The key travels as `?key=` in the editor URL and is enforced by the
server on every surface (embed, REST, MCP). A revoked key is rejected
everywhere. Without a key the embed works against a server with no key
enforcement.

## 5. Call the API from any language

The REST API is the language-agnostic contract — see
`GET /api/v1/openapi.json` and the minimal clients in
`examples/clients/` (JS, Python, PHP, Go, cURL). Each one renders a
document with a single request:

```sh
curl -s -X POST https://docs.contoh.com/api/v1/render \
  -H 'content-type: application/json' \
  -d '{"title":"Kontrak","blocks":[{"type":"paragraph","text":"Halo."}]}' \
  -o kontrak.docx
```

The agent works the same way from any language: MCP `dock_generate`
(give it a `goal` and it loops generate → verify → fix → verify) and
REST `POST /api/v1/chat` (chat with a document while editing) accept the
same JSON from every client.

## 6. What the embed does — and does not do

- It packages the existing editor; there is no second editor to keep in
  sync (ADR 0010).
- `file` names a document inside the server workspace (traversal is
  rejected); the editor never fetches an arbitrary URL.
- The editor page loads the document you name; without `file` it opens
  the sample document.
- The bundle is `dist/dock-anything.embed.js` — rebuild it after pulling
  with `npm run build:embed`. Serve it from any static host; the `api`
  attribute tells the element where the DockAnything server lives.
