# PDF export uses an external renderer

PDF is a **Render** (GLOSSARY.md) of the same block model — never a
second document — but the core engine does not produce it. `dock export
pdf` converts the `.docx` with LibreOffice headless, invoked as a
process by `lib/pdf.js`. PDF stays outside the zero-dependency core and
out of `package.json` dependencies.

## Considered Options

- **A PDF library in the core** (e.g. a JS PDF writer): the core
  gains a runtime dependency and a second layout engine to keep in
  sync with the OOXML model. Rejected: the zero-dependency core is
  the product's premise, and PDF layout (pagination, fonts) is a
  renderer problem, not an engine problem.
- **Render PDF from the HTML render via headless Chromium**: heavier
  than LibreOffice, not installed on most machines that already have
  an office suite, and the HTML render is a preview, not the paginated
  document. Rejected.
- **Shell out to LibreOffice headless** (`soffice --headless
  --convert-to pdf`): the renderer is the user's office suite, already
  installed wherever Word documents are a daily reality; the core
  only needs to find it, call it, and validate what comes back.
  Chosen.

## Consequences

- The renderer is a deep module behind the CLI seam: `lib/pdf.js`
  owns detection (`findRenderer`), conversion (`exportPdf`), and
  output validation; `dock export pdf` is the only caller. An
  explicit renderer (`DOCK_PDF_RENDERER` / `--renderer`) wins over the
  PATH search for `soffice` then `libreoffice`.
- Absence is a clear error, never a fake PDF: without a renderer the
  command exits 1, names LibreOffice, and prints install instructions
  per OS. No output file is created.
- The exit code of the renderer proves nothing — LibreOffice exits 0
  even when the input cannot be loaded, and writes a valid-looking PDF
  even for garbage input — so `exportPdf` checks that the input
  exists, that the expected output file appears, and that it starts
  with the `%PDF-` magic before anything is moved into place. The
  destination is written only on success, so a failure never leaves a
  corrupt or partial file behind.
- Every conversion runs with its own LibreOffice user profile
  (`-env:UserInstallation` in a temp dir), so parallel conversions
  never collide on the default profile lock.
- Page count is read from the PDF's `/Type /Page` entries
  (cross-checked against `pdfinfo` during development), not from the
  renderer.
- Known limitation, outside this ticket: a document carrying a
  footnote added by `dock footnote add` does not load in LibreOffice
  24.2 — the engine writes `<w:footnoteReference w:id="N"/>` inside
  the footnote's own paragraph in `word/footnotes.xml`, where
  Word/LibreOffice expect `<w:footnoteRef/>` (verified by patching
  just that element). That is ticket #14's engine scope; the PDF test
  document covers the other Fase 6 features (header, footer with a
  real PAGE field, table of contents, comment, image) until it is
  fixed, and the footnote is re-added to the test document then.
