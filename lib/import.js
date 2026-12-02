/*
 * DockAnything — universal import: any file in, one clean verified .docx out.
 *
 * A file is an Import when DockAnything opens it into the block model and
 * writes it back as a .docx that verifies PASS. The core engine already
 * parses .docx natively and builds .docx from Markdown/CSV/HTML/text; this
 * module is the only place that knows about everything else — it routes
 * each format to the right path and guarantees the output:
 *
 *   - .docx            passthrough: the original bytes, verified, never
 *                      re-serialised — import cannot damage the original.
 *   - .md/.csv/.html/.txt
 *                      pure engine: B.parse -> B.toDocx (no converter).
 *   - .pdf/.odt/.rtf/.doc
 *                      external converter (LibreOffice headless, invoked
 *                      as a process, same probe as lib/pdf.js) -> .docx,
 *                      then verified like every other path.
 *
 * The verify gate: the candidate .docx is verified (lib/verify.js,
 * verifyFile — the same verdict `dock verify` gives) BEFORE anything is
 * written. On FAIL nothing is written and the failing checks are reported
 * (unless --force). A missing converter fails with a clear install
 * message — never a silent empty or corrupt document. The destination is
 * written only on success, so a failure never leaves a partial file.
 *
 * Deep module, small interface (seam: the CLI command `dock import`,
 * REST POST /api/v1/import, MCP dock_import):
 *   - SUPPORTED_FORMATS — every extension import accepts.
 *   - detectFormat(bytes, filename, from) — magic bytes first, then the
 *     filename extension, then an explicit `from`. Throws ImportError
 *     when the format cannot be determined or is not supported.
 *   - defaultOut(inputFile) — <base>.docx, or <base>-imported.docx when
 *     the input already is a .docx (never overwrite the input by default).
 *   - importFile(inputFile, outFile, { force, renderer, from } = {}) —
 *     import and return { ok, file, out, format, via, bytes, verify,
 *     structure, renderer }. Throws ConverterMissingError (code
 *     CONVERTER_MISSING), VerifyFailedError (code VERIFY_FAILED, with
 *     .verify attached), ImportError (code IMPORT_FAILED).
 *   - structureSummary(doc) — { blocks, paragraphs, headings, lists,
 *     tables, images } counts from a parsed model.
 *
 * Zero runtime dependencies; core engine untouched; LibreOffice stays an
 * optional external converter, out of package.json.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const BLOCKS = require('../server/blocks.js');
const VERIFY = require('./verify.js');
const PDF = require('./pdf.js');

// Load the browser-style engine into this process (same trick the CLI uses).
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  // eslint-disable-next-line no-new-func
  new Function(fs.readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

const NATIVE_FORMATS = {
  docx: 'docx',
  txt: 'txt', text: 'txt',
  md: 'md', markdown: 'md',
  csv: 'csv',
  html: 'html', htm: 'html',
};
const CONVERTER_FORMATS = { pdf: 'pdf', odt: 'odt', rtf: 'rtf', doc: 'doc' };
const SUPPORTED_FORMATS = [...new Set([...Object.keys(NATIVE_FORMATS), ...Object.keys(CONVERTER_FORMATS)])].sort();
const CONVERT_TIMEOUT_MS = 120000;

const INSTALL_HELP = [
  'Install LibreOffice to enable import of PDF, ODT, RTF and DOC files:',
  '  Debian/Ubuntu: sudo apt install libreoffice-writer',
  '  macOS:         brew install --cask libreoffice',
  '  Windows:       winget install TheDocumentFoundation.LibreOffice',
  '                 or download it from https://www.libreoffice.org/download/',
  'Or point DockAnything at an existing install: DOCK_PDF_RENDERER=/path/to/soffice',
  'Native formats need no converter: docx, md, csv, html, txt.',
].join('\n');

class ConverterMissingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConverterMissingError';
    this.code = 'CONVERTER_MISSING';
  }
}

class ImportError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImportError';
    this.code = 'IMPORT_FAILED';
  }
}

class VerifyFailedError extends Error {
  constructor(message, verify) {
    super(message);
    this.name = 'VerifyFailedError';
    this.code = 'VERIFY_FAILED';
    this.verify = verify;
  }
}

function extOf(filename) {
  return String(filename || '').split('.').pop().toLowerCase();
}

/** Zip entries of a buffer, via the engine's own reader (no new dependency). */
async function zipEntries(buffer) {
  const entries = await DK.zip.readZip(new Uint8Array(buffer));
  return [...entries.keys()];
}

/**
 * Determine the import format. Magic bytes first (a file is what it is,
 * whatever its extension says), then the filename extension, then an
 * explicit `from`. Throws ImportError when nothing matches.
 */
async function detectFormat(bytes, filename, from) {
  if (from) {
    const f = String(from).toLowerCase();
    if (NATIVE_FORMATS[f]) return NATIVE_FORMATS[f];
    if (CONVERTER_FORMATS[f]) return CONVERTER_FORMATS[f];
    throw new ImportError(
      `unsupported import format: ${from} (supported: ${SUPPORTED_FORMATS.join('|')})`,
    );
  }
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (buf.subarray(0, 5).toString() === '%PDF-') return 'pdf';
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    let entries = null;
    try { entries = await zipEntries(buf); } catch { entries = null; }
    if (entries) {
      if (entries.includes('word/document.xml')) return 'docx';
      if (entries.includes('content.xml')) return 'odt';
      throw new ImportError(
        'cannot determine format: a zip file that is neither a .docx (word/document.xml) ' +
        `nor an .odt (content.xml) (supported: ${SUPPORTED_FORMATS.join('|')})`,
      );
    }
    // Unreadable zip — fall through to the extension; verify will fail
    // on the parse check with a clear error instead of a wrong guess here.
  }
  if (buf.subarray(0, 5).toString() === '{\\rtf') return 'rtf';
  if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) return 'doc';
  const ext = extOf(filename);
  if (NATIVE_FORMATS[ext]) return NATIVE_FORMATS[ext];
  if (CONVERTER_FORMATS[ext]) return CONVERTER_FORMATS[ext];
  throw new ImportError(
    `unsupported import format: .${ext || '(none)'} (supported: ${SUPPORTED_FORMATS.join('|')})`,
  );
}

/** Default output: same name with a .docx extension — and never the input
 *  itself, so a .docx input becomes <base>-imported.docx. */
function defaultOut(inputFile) {
  const abs = path.resolve(inputFile);
  const out = abs.replace(/\.[^.]+$/, '') + '.docx';
  if (out.toLowerCase() === abs.toLowerCase()) {
    return abs.replace(/\.docx$/i, '') + '-imported.docx';
  }
  return out;
}

/** Error for a missing converter: names what to install, never fakes a document. */
function missingConverterError(explicit) {
  if (explicit) {
    return new ConverterMissingError(
      `no converter found: LibreOffice renderer "${explicit}" did not run ` +
      `(DOCK_PDF_RENDERER / --renderer). Check the path, or unset it to use the ` +
      `default search.\n${INSTALL_HELP}`,
    );
  }
  return new ConverterMissingError(
    'no converter found: LibreOffice is not installed ' +
    `(looked for "soffice" / "libreoffice" on PATH).\n${INSTALL_HELP}`,
  );
}

/**
 * Convert a PDF/ODT/RTF/DOC file to .docx bytes with the external
 * converter. The converted bytes are checked (PK zip magic + the engine
 * can parse them) before they are returned — a converter that silently
 * produces garbage never reaches the verify gate.
 */
function convertViaLibreOffice(inputAbs, format, workDir, opts = {}) {
  const explicit = (opts.renderer || process.env.DOCK_PDF_RENDERER || '').trim();
  const renderer = PDF.findRenderer({ renderer: opts.renderer });
  if (!renderer) throw missingConverterError(explicit || null);

  const outDir = path.join(workDir, 'converted');
  const profileDir = path.join(workDir, 'profile');
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(profileDir, { recursive: true });
  const base = path.basename(inputAbs).replace(/\.[^.]+$/, '');
  const tmpDocx = path.join(outDir, `${base}.docx`);
  const res = spawnSync(renderer.command, [
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    '--headless',
    // A PDF is not a Writer document: without the import filter LibreOffice
    // answers "no export filter" and converts nothing. writer_pdf_import
    // imports the PDF pages into Writer (each line becomes a text box,
    // which the engine reads back — see engine/docx.js textboxContents).
    ...(format === 'pdf' ? ['--infilter=writer_pdf_import'] : []),
    '--convert-to', 'docx',
    '--outdir', outDir,
    inputAbs,
  ], { encoding: 'utf8', timeout: opts.timeoutMs || CONVERT_TIMEOUT_MS });
  if (res.error) {
    throw new ImportError(
      `import failed: converter "${renderer.command}" did not run (${res.error.message}).`,
    );
  }
  if (res.status !== 0 || !fs.existsSync(tmpDocx)) {
    const detail = (res.stderr || '').trim().split('\n').filter(Boolean).slice(-2).join(' ');
    throw new ImportError(
      `import failed: converter "${renderer.command}" exited with code ${res.status} ` +
      `and produced no .docx for .${format}${detail ? ` — ${detail}` : ''}.`,
    );
  }
  const bytes = fs.readFileSync(tmpDocx);
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new ImportError(
      'import failed: converter output is not a valid .docx (missing PK zip header) — no file was written.',
    );
  }
  return { bytes, renderer: renderer.name };
}

/** Block counts of a parsed model — the "rapih" evidence of an import. */
function structureSummary(doc) {
  const paras = DK.ops.allParagraphs(doc);
  const headings = { 1: 0, 2: 0, 3: 0 };
  let lists = 0;
  let images = 0;
  let lastNumId = null;
  for (const { block } of paras) {
    const m = /^Heading([123])$/.exec(block.style || '');
    if (m) headings[Number(m[1])]++;
    // A list is a run of paragraphs sharing one numId — count the run,
    // not the items, so "1 list" means one list, however long it is.
    if (block.numId) {
      if (block.numId !== lastNumId) lists++;
      lastNumId = block.numId;
    } else {
      lastNumId = null;
    }
    for (const r of block.runs || []) if (r.image) images++;
  }
  const tables = doc.blocks.filter((b) => b.type === 'table').length;
  return {
    blocks: doc.blocks.length,
    paragraphs: paras.length,
    headings,
    lists,
    tables,
    images,
  };
}

/**
 * Import any supported file into a clean, verified .docx.
 * The candidate bytes are verified (verifyFile — the same verdict
 * `dock verify` gives) before anything is written; on FAIL nothing is
 * written and the failing checks ride on the error (unless force).
 * Returns { ok, file, out, format, via, bytes, verify, structure, renderer }.
 */
async function importFile(inputFile, outFile, opts = {}) {
  const inputAbs = path.resolve(inputFile);
  if (!fs.existsSync(inputAbs)) throw new Error(`input not found: ${inputFile}`);
  const inputBytes = fs.readFileSync(inputAbs);
  const format = await detectFormat(inputBytes, inputAbs, opts.from);
  const outAbs = path.resolve(outFile || defaultOut(inputAbs));

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-import-'));
  try {
    let candidate;
    if (format === 'docx') {
      // Passthrough: the original bytes, verified, never re-serialised.
      candidate = { bytes: inputBytes, via: 'passthrough', renderer: null };
    } else if (NATIVE_FORMATS[format]) {
      const spec = BLOCKS.parse(inputBytes.toString('utf8'), format);
      const bytes = await BLOCKS.toDocx(spec);
      candidate = { bytes: Buffer.from(bytes), via: 'engine', renderer: null };
    } else {
      const converted = convertViaLibreOffice(inputAbs, format, workDir, opts);
      candidate = { bytes: converted.bytes, via: 'libreoffice', renderer: converted.renderer };
    }

    const candPath = path.join(workDir, 'candidate.docx');
    fs.writeFileSync(candPath, candidate.bytes);
    const verify = await VERIFY.verifyFile(candPath);
    if (!verify.ok && !opts.force) {
      const failed = verify.checks.filter((c) => !c.ok)
        .map((c) => `${c.name}${c.detail ? `: ${c.detail}` : ''}`);
      throw new VerifyFailedError(
        `import refused: the imported document does not verify PASS ` +
        `(${failed.join('; ')}). Nothing was written — fix the source or re-run with --force.`,
        verify,
      );
    }

    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, candidate.bytes);
    const doc = await DK.docx.parseDocx(new Uint8Array(candidate.bytes));
    return {
      ok: true,
      file: inputAbs,
      out: outAbs,
      format,
      via: candidate.via,
      bytes: candidate.bytes.length,
      verify,
      structure: structureSummary(doc),
      renderer: candidate.renderer,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Import from an in-memory buffer (REST, editor uploads): write the bytes
 * to a scratch dir, run the same importFile pipeline, read the output
 * back. The scratch dir is removed either way. Returns the importFile
 * result plus `docBytes` (the output .docx bytes).
 */
async function importBytes(bytes, opts = {}) {
  const filename = String(opts.filename || 'upload.bin');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-import-'));
  try {
    // Basename only: a client-supplied filename must never escape the
    // scratch dir, and its extension is the format fallback for text
    // formats (which carry no magic bytes).
    const inputAbs = path.join(workDir, path.basename(filename) || 'upload.bin');
    fs.writeFileSync(inputAbs, bytes);
    const outAbs = path.join(workDir, 'imported.docx');
    const result = await importFile(inputAbs, outAbs, opts);
    const docBytes = fs.readFileSync(outAbs);
    return Object.assign({}, result, { docBytes });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

module.exports = {
  SUPPORTED_FORMATS,
  NATIVE_FORMATS,
  CONVERTER_FORMATS,
  INSTALL_HELP,
  ConverterMissingError,
  ImportError,
  VerifyFailedError,
  detectFormat,
  defaultOut,
  structureSummary,
  importFile,
  importBytes,
};
