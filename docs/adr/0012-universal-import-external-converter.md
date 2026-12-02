# Universal import uses the same external converter as PDF export

Import is the inverse of **Render** (GLOSSARY.md): any supported file
becomes one clean, verified **Document**. Like PDF export (ADR 0009),
the core engine does not do the conversion for the formats it cannot
parse itself — `dock import` converts PDF, ODT, RTF, and DOC with
LibreOffice headless, invoked as a process by `lib/import.js` (which
reuses `lib/pdf.js`'s renderer probe). The converter stays outside the
zero-dependency core and out of `package.json` dependencies. Text
formats (MD, TXT, CSV, HTML) are parsed by the engine itself, and DOCX
passes through byte-identical.

## Considered Options

- **A parser library per format in the core** (a JS PDF parser, an
  RTF parser, an OLE reader for legacy DOC): the core gains several
  runtime dependencies and several format implementations to keep in
  sync with the OOXML model, for formats whose canonical reader is
  already the user's office suite. Rejected: same premise as ADR 0009.
- **Convert everything through the text parsers** (e.g. extract text
  from a PDF and treat it as plain text): the text comes out, but the
  structure the user asked to keep (headings, lists, tables) is gone
  by construction, and a PDF's text order is layout order, not reading
  order. Rejected: "hasilnya rapih" is the requirement, not "teksnya
  keluar".
- **Shell out to LibreOffice headless** (`soffice --headless
  --convert-to docx`, with `--infilter=writer_pdf_import` for PDF):
  the converter is the user's office suite, already installed
  wherever Word documents are a daily reality; the core only needs to
  find it, call it, and validate what comes back. Chosen — the same
  call ADR 0009 already trusts, in the other direction.

## Consequences

- The import is one pipeline behind every surface: `lib/import.js`
  owns detection, conversion, and the verify gate; `dock import`,
  `POST /api/v1/import`, MCP `dock_import`, and the editor's Open
  button all call it, so a format that works on the CLI works
  everywhere else too.
- Format detection: an explicit `from` wins over sniffing; otherwise it
  reads magic bytes first (a file is what it is, whatever its extension
  says), then the filename extension. Text formats carry no magic bytes,
  so they need the extension or `from`.
- The verify gate is the same gate as ADR 0002: the converted
  candidate is verified before anything is written, and a FAIL writes
  nothing — the caller gets the failing check by name. `--force`
  (CLI) / `?force=1` (REST) / `force` (MCP) is the only override, and
  it says so in its output.
- Absence is a clear error, never a fake document: without a renderer
  the import exits 1 (CLI), answers 501 (REST), or returns `isError`
  (MCP), names LibreOffice, and prints install instructions per OS.
  No output file is created.
- The exit code of the renderer proves nothing — LibreOffice exits 0
  even when the input cannot be loaded — so the candidate is checked
  for the PK zip magic and parsed by the engine before the verify
  gate runs. Every conversion runs with its own LibreOffice user
  profile (`-env:UserInstallation` in a temp dir), so parallel
  conversions never collide on the default profile lock.
- Two engine gaps had to be fixed for the round-trip to keep
  structure at all. First, engine-built documents referenced
  `Heading1`/`Heading2`/`Title` in `document.xml` but carried no
  `word/styles.xml`, so LibreOffice mapped every heading to Normal on
  import; `ensureStyles` (called from the document-creation paths,
  `blocks.newDoc` and the CLI `blankDoc`) now defines them, with the
  styles relationship on the stable id `rIdStyles` so content
  relationships keep their numbering. Second, LibreOffice's PDF import
  places every line in a positioned text box (`w:txbxContent`), which the
  parser never read; a paragraph with no text or image of its own now
  surfaces the box paragraphs instead (the Choice when it holds a box,
  the Fallback otherwise — never both), including a table inside a box.
- Known limitations, outside this ticket: a PDF carries no structure,
  so a PDF import keeps the text in reading order, not the headings,
  lists, or tables, and not the page layout; a scanned (image-only)
  PDF has no text to import and the import refuses it (the empty-import
  guard — a conversion with no text, tables, or images is not an import,
  it is a blank document that verify would pass vacuously). The import
  does not OCR.
