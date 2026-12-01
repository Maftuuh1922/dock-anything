# One model, many renderings

DOCX, HTML, Markdown (and PDF via an external renderer) are renders of
one block model, never separate files or per-format pipelines. The block
model (`server/blocks.js`) is the single JSON spec that builds every
format, and every parser (Markdown, CSV, HTML, text) routes back into the
same tree.

## Considered Options

- Per-format converters: a Markdown writer, an HTML writer, each with its
  own document model.
- Storing the document as OOXML and converting on demand, with the DOCX
  bytes as the source of truth.

## Consequences

A new block type lands once in the model and appears in every render; a
new format is a new renderer, not a new model. The cost is that the model
must express everything every format needs — OOXML features with no model
home (images, headers/footers, footnotes, table of contents, comments)
stay raw XML until Fase 6 gives them one.
