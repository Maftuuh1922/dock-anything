# ADR 0010 — The embed packages the existing editor; it is not a second editor

- Status: accepted
- Date: 2026-12-02
- Deciders: v1.6.0 wave (ticket #16, Fase 7)
- Context: GLOSSARY.md "Embed", spec story 39–42

## Decision

The embed is packaging, not a product fork:

- `dist/dock-anything.embed.js` (built by `scripts/build-embed.cjs` from
  `editor/embed.js`) defines one web component, `<dock-anything-editor>`,
  and exposes the same URL/snippet helpers the CLI uses.
- The component mounts the editor inside a same-origin iframe in its
  shadow DOM. The iframe is the isolation mechanism: the host page's CSS
  and JS cannot reach into the editor, and the editor cannot leak into the
  host page.
- The iframe mode is the same URL as a raw `<iframe>` snippet, for hosts
  that do not want the component.
- `dock embed` generates both snippets from the same helpers, so the CLI
  output and the component can never drift apart.
- The editor page honours `?file=` (workspace-relative document, served
  by `GET /doc?file=` under the same confinement rule as the REST API)
  and `?key=` (tenant API key, enforced from ticket #17 onward).

## Why not inline mounting

The editor assumes a full document context: it scans `[data-dock-anything]`
on `DOMContentLoaded`, fetches its document from a relative URL, and owns
its own styles. Mounting it inline inside a host page (or a shadow root)
would mean re-parenting that whole lifecycle — a second, fragile editor.
The iframe keeps one editor and one lifecycle; the component is only a
declarative wrapper around it.

## Consequences

- One line in the host page, same editor inside: the snippet is
  `<script src="<server>/dock-anything.embed.js"></script>` +
  `<dock-anything-editor api="<server>" file="x.docx">`.
- The bundle is committed to `dist/` so a static host can serve it
  straight from a checkout; rebuild with `npm run build:embed`.
- A tenant key is only a pass-through in #16: the iframe URL carries
  `?key=`, the demo page stores it as `data-api-key`, and enforcement
  lands in #17. An embed without a key works against a server with no
  key enforcement.
- The `file` parameter only names documents the server may serve
  (workspace-confined, traversal rejected); the editor never fetches an
  arbitrary host URL.
