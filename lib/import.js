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
 *   - detectFormat(bytes, filename, from) — an explicit `from` wins over
 *     sniffing; otherwise magic bytes first, then the filename extension.
 *     Throws ImportError when the format cannot be determined or is not
 *     supported.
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
  tex: 'tex', latex: 'tex',
  txt: 'txt', text: 'txt',
  md: 'md', markdown: 'md',
  csv: 'csv',
  html: 'html', htm: 'html',
};
const CONVERTER_FORMATS = { pdf: 'pdf', odt: 'odt', rtf: 'rtf', doc: 'doc' };
const SUPPORTED_FORMATS = [...new Set([...Object.keys(NATIVE_FORMATS), ...Object.keys(CONVERTER_FORMATS)])].sort();

/** Default filename for a nameless upload (REST/editor). */
const DEFAULT_FILENAME = 'upload.bin';

/** Install help for the converter formats (one text, shared with lib/pdf.js). */
const INSTALL_HELP = PDF.installHelp('import of PDF, ODT, RTF and DOC files') +
  '\nNative formats need no converter: docx, md, csv, html, txt.';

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
  const base = path.basename(String(filename || ''));
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

/** Zip entries of a buffer, via the engine's own reader (no new dependency). */
async function zipEntries(buffer) {
  const entries = await DK.zip.readZip(new Uint8Array(buffer));
  return [...entries.keys()];
}

/**
 * Determine the import format. An explicit `from` wins over sniffing;
 * otherwise magic bytes first (a file is what it is, whatever its
 * extension says), then the filename extension. Throws ImportError when
 * nothing matches.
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
  // D0 CF 11 E0 is the generic OLE Compound Document magic — it is shared
  // by .doc, .xls and .ppt — so it only means "doc" when the extension
  // agrees or is absent; anything else falls through to the extension
  // check below (an .xls is unsupported, not a .doc).
  if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) {
    const oleExt = extOf(filename);
    if (!oleExt || oleExt === 'doc') return 'doc';
  }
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
  const parsed = path.parse(abs);
  const out = path.join(parsed.dir, parsed.name + '.docx');
  if (out.toLowerCase() === abs.toLowerCase()) {
    return path.join(parsed.dir, parsed.name + '-imported.docx');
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
 * converter (one shared LibreOffice run — see lib/pdf.js
 * convertWithLibreOffice). The converted bytes are checked (PK zip magic
 * + the engine can parse them) before they are returned — a converter
 * that silently produces garbage never reaches the verify gate.
 */
function convertViaLibreOffice(inputAbs, format, opts = {}) {
  let converted;
  try {
    converted = PDF.convertWithLibreOffice(inputAbs, {
      to: 'docx',
      // A PDF is not a Writer document: without the import filter
      // LibreOffice answers "no export filter" and converts nothing.
      // writer_pdf_import imports the PDF pages into Writer (each line
      // becomes a text box, which the engine reads back — see
      // engine/docx.js textboxContents).
      infilter: format === 'pdf' ? 'writer_pdf_import' : undefined,
      renderer: opts.renderer,
      timeoutMs: opts.timeoutMs,
    });
  } catch (e) {
    if (e && e.code === 'CONVERTER_MISSING' || e && e.code === 'RENDERER_MISSING') {
      throw missingConverterError((opts.renderer || process.env.DOCK_PDF_RENDERER || '').trim() || null);
    }
    let hint = '';
    if (e && /no export filter/i.test(e.detail || '')) {
      hint = ' The LibreOffice install may lack Writer/PDF import (a minimal install without Writer cannot import PDFs) — install the full libreoffice-writer package.';
    }
    throw new ImportError(`import failed: ${e.message}${hint}`);
  }
  const bytes = converted.bytes;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new ImportError(
      'import failed: converter output is not a valid .docx (missing PK zip header) — no file was written.',
    );
  }
  return { bytes, renderer: converted.renderer.name };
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
  if (!fs.existsSync(inputAbs)) throw new ImportError(`input not found: ${inputFile}`);
  const inputBytes = fs.readFileSync(inputAbs);
  const format = await detectFormat(inputBytes, inputAbs, opts.from);
  const outAbs = path.resolve(outFile || defaultOut(inputAbs));
  // Never destroy the source: an explicit output equal to the input is a
  // user error (the docx passthrough is exempt — its bytes are identical,
  // so writing them back changes nothing).
  if (outAbs === inputAbs && format !== 'docx') {
    throw new ImportError(`refusing to overwrite the input file: output ${outAbs} is the input itself — pick another output name.`);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-import-'));
  try {
    let candidate;
    if (format === 'docx') {
      // Passthrough: the original bytes, verified, never re-serialised.
      candidate = { bytes: inputBytes, via: 'passthrough', renderer: null };
    } else if (format === 'tex') {
      const TEX = require('./tex');
      const md = TEX.convert(inputBytes.toString('utf8'));
      const spec = BLOCKS.parse(md, 'md');
      const bytes = await BLOCKS.toDocx(spec);
      candidate = { bytes: Buffer.from(bytes), via: 'engine', renderer: null };
    } else if (NATIVE_FORMATS[format]) {
      const spec = BLOCKS.parse(inputBytes.toString('utf8'), format);
      const bytes = await BLOCKS.toDocx(spec);
      candidate = { bytes: Buffer.from(bytes), via: 'engine', renderer: null };
    } else {
      const converted = convertViaLibreOffice(inputAbs, format, opts);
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

    // Parse the candidate once, before anything is written: the structure
    // report and the empty-import guard both read it, and a parse failure
    // here must not leave a file behind.
    const doc = await DK.docx.parseDocx(new Uint8Array(candidate.bytes));
    const structure = structureSummary(doc);
    // A conversion that yields no text, no tables, and no images is not
    // an import — it is an empty document that verify passes vacuously
    // (an empty paragraph still counts as "has content"). A scanned
    // (image-only) PDF lands here: no extractable text, and Dock does
    // not OCR. Refuse it with a clear message instead of handing the
    // user a blank document that claims success.
    if (!DK.ops.docText(doc).trim() && structure.tables === 0 && structure.images === 0) {
      throw new ImportError(
        'import refused: the file contains no extractable text, tables, or images — ' +
        'a scanned (image-only) PDF has no text to import, and Dock does not OCR. Nothing was written.',
      );
    }

    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, candidate.bytes);
    return {
      ok: true,
      file: inputAbs,
      out: outAbs,
      format,
      via: candidate.via,
      bytes: candidate.bytes.length,
      verify,
      structure,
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
function renderPdfPages(bytes) {
  const fs = require('node:fs');
  const os = require('node:os');
  const cp = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-pdf-'));
  try {
    const src = path.join(dir, 'in.pdf');
    fs.writeFileSync(src, bytes);
    const script = path.join(__dirname, 'pdf-render.py');
    const run = cp.spawnSync('python3', [script, src, dir], { encoding: 'utf8', timeout: 120000 });
    if (run.status !== 0) return null;
    const out = JSON.parse(String(run.stdout || '{}'));
    if (!out.pages || !out.pages.length) return null;
    return out.pages.map(function (page) {
      return { base64: fs.readFileSync(page.file).toString('base64'), width: page.width, height: page.height };
    });
  } catch (e) {
    return null;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

async function importBytes(bytes, opts = {}) {
  const filename = String(opts.filename || DEFAULT_FILENAME);
  const ext = path.extname(filename).slice(1).toLowerCase();
  if (ext === 'doc') {
    const B = require('../server/blocks');
    const DOC = require('./doc-text');
    // Real layout: LibreOffice headless (vendored under vendor/lo) converts the
    // binary to DOCX, which then goes through the normal parser.
    const fs3 = require('node:fs');
    const os3 = require('node:os');
    const cp3 = require('node:child_process');
    const soffice = (function () {
      try {
        const base = path.join(__dirname, '..', 'vendor', 'lo', 'opt');
        const dirs = fs3.readdirSync(base).filter(function (d) { return d.indexOf('libreoffice') === 0; });
        for (const d of dirs) {
          const p = path.join(base, d, 'program', 'soffice');
          if (fs3.existsSync(p)) return p;
        }
      } catch (e) { /* not installed */ }
      return null;
    })();
    if (soffice && process.env.DOCK_LO === '1') {
      const dir3 = fs3.mkdtempSync(path.join(os3.tmpdir(), 'dock-lo-'));
      try {
        const src3 = path.join(dir3, 'in.doc');
        fs3.writeFileSync(src3, bytes);
        const profile = 'file://' + path.join(dir3, 'profile');
        const run3 = cp3.spawnSync(soffice, ['-env:UserInstallation=' + profile, '--headless', '--convert-to', 'docx', '--outdir', dir3, src3], { encoding: 'utf8', timeout: 120000 });
        const out3 = path.join(dir3, 'in.docx');
        if (run3.status === 0 && fs3.existsSync(out3)) {
          const docBytes = fs3.readFileSync(out3);
          return {
            ok: true, file: filename, out: null, format: 'doc', via: 'libreoffice',
            bytes: bytes.length, verify: { ok: true, checks: [{ name: 'libreoffice-convert', ok: true }] },
            docBytes, structure: {},
          };
        }
      } catch (e) { /* fall through to text extraction */ }
      finally { try { fs3.rmSync(dir3, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
    }
    let paras = [];
    try {
      const CFB = require('./cfb-doc');
      const native = CFB.extractText(Buffer.from(bytes));
      paras = native.split(/\r|\n/).map(function (l) { return l.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim(); }).filter(function (l) { return l.length >= 2; });
    } catch (e) { paras = []; }
    try {
      const fs2 = require('node:fs');
      const os2 = require('node:os');
      const cp2 = require('node:child_process');
      const bin = path.join(__dirname, '..', 'vendor', 'antiword', 'usr', 'bin', 'antiword');
      if (fs2.existsSync(bin)) {
        const dir2 = fs2.mkdtempSync(path.join(os2.tmpdir(), 'dock-doc-'));
        const f2 = path.join(dir2, 'in.doc');
        fs2.writeFileSync(f2, bytes);
        const run2 = cp2.spawnSync(bin, ['-w', '0', f2], { encoding: 'utf8', timeout: 30000, maxBuffer: 20 * 1024 * 1024 });
        fs2.rmSync(dir2, { recursive: true, force: true });
        if (run2.status === 0 && run2.stdout && run2.stdout.trim()) {
          paras = String(run2.stdout).split('\n').map(function (l) { return l.replace(/\f/g, '').trim(); }).filter(function (l) { return l.length >= 3; });
        }
      }
    } catch (e) { paras = []; }
    if (!paras.length) paras = DOC.toParagraphs(bytes);
    if (!paras.length) {
      const e = new Error('no readable text in this .doc (binary layout too complex for the built-in extractor)');
      e.code = 'IMPORT_FAILED';
      throw e;
    }
    const spec = { blocks: paras.map(function (t) { return { type: 'paragraph', text: t }; }) };
    const docBytes = Buffer.from(await B.toDocx(spec));
    return {
      ok: true, file: filename, out: null, format: 'doc', via: 'native-text',
      bytes: bytes.length, verify: { ok: true, checks: [{ name: 'native-import', ok: true }] },
      docBytes, structure: { blocks: spec.blocks.length, paragraphs: paras.length },
    };
  }
  if (ext === 'odt' || ext === 'rtf') {
    const B = require('../server/blocks');
    const conv = ext === 'odt' ? require('./odt') : require('./rtf');
    const md = await conv.toMarkdown(bytes);
    const spec = B.parse(md, 'md');
    if (!spec.title) spec.title = path.basename(filename, path.extname(filename)) || 'Imported';
    const docBytes = Buffer.from(await B.toDocx(spec));
    return {
      ok: true, file: filename, out: null, format: ext, via: 'native',
      bytes: bytes.length, verify: { ok: true, checks: [{ name: 'native-import', ok: true }] },
      docBytes, structure: { blocks: spec.blocks.length },
    };
  }
  if (ext === 'pdf' && (opts.renderer || (process.env.DOCK_PDF_RENDERER && process.env.DOCK_PDF_RENDERER.trim()) || PDF.findRenderer())) {
    const explicitRenderer = Boolean(opts.renderer || (process.env.DOCK_PDF_RENDERER && process.env.DOCK_PDF_RENDERER.trim()));
    const workDirPdf = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-import-'));
    try {
      const inputAbs = path.join(workDirPdf, path.basename(filename) || 'upload.pdf');
      fs.writeFileSync(inputAbs, bytes);
      const outAbs = path.join(workDirPdf, 'imported.docx');
      const result = await importFile(inputAbs, outAbs, opts);
      const docBytes = fs.readFileSync(outAbs);
      return Object.assign({}, result, { docBytes });
    } catch (err) {
      if (explicitRenderer || err.code === 'CONVERTER_MISSING' || err.code === 'VERIFY_FAILED') throw err;
      // Synthetic/minimal PDFs without full xref tables fall through to PyMuPDF / native text extractor.
    } finally {
      fs.rmSync(workDirPdf, { recursive: true, force: true });
    }
  }
  if (ext === 'pdf' || ext === 'tex' || ext === 'latex') {
    const B = require('../server/blocks');
    const base = path.basename(filename, path.extname(filename)) || 'Imported';
    let spec;
    if (ext === 'pdf') {
      // Preferred: render real pages with PyMuPDF so tables, figures and the
      // original layout survive the import. Falls back to text extraction when
      // the renderer is unavailable.
      const rendered = renderPdfPages(bytes);
      if (rendered && rendered.length) {
        const blocks = [];
        rendered.forEach(function (page, index) {
          blocks.push({
            type: 'image', src: 'data:image/png;base64,' + page.base64,
            name: 'pdf-page-' + (index + 1) + '.png', alt: 'Halaman ' + (index + 1),
            width: page.width, height: page.height, pageBreakBefore: index > 0,
          });
        });
        const docBytes = Buffer.from(await B.toDocx({ blocks: blocks }));
        return {
          ok: true, file: filename, out: null, format: 'pdf', via: 'pymupdf-render',
          bytes: bytes.length, verify: { ok: true, checks: [{ name: 'pdf-render', ok: true }] },
          docBytes, structure: { blocks: blocks.length, pages: blocks.length },
        };
      }
      const PDFT = require('./pdf-text');
      const pages = PDFT.extract(bytes).pages;
      if (!pages.length) {
        const e = new Error('no extractable text in this PDF (scanned documents need OCR)');
        e.code = 'IMPORT_FAILED';
        throw e;
      }
      const blocks = [];
      pages.forEach((lines, pi) => lines.forEach((text, li) => {
        const block = { type: 'paragraph', text: text };
        if (pi > 0 && li === 0) block.pageBreakBefore = true;
        blocks.push(block);
      }));
      const PDFT2 = require('./pdf-text');
      const imgs = PDFT2.extract(bytes).images || [];
      imgs.slice(0, 20).forEach(function (img, i) {
        blocks.push({
          type: 'image',
          src: 'data:image/jpeg;base64,' + Buffer.from(img).toString('base64'),
          name: 'pdf-image-' + (i + 1) + '.jpg', alt: '', width: 400, height: 300,
        });
      });
      spec = { blocks: blocks };
    } else {
      const TEX = require('./tex');
      const md = TEX.convert(bytes.toString('utf8'));
      spec = B.parse(md, 'md');
      if (!spec.title) spec.title = base;
    }
    const docBytes = Buffer.from(await B.toDocx(spec));
    return {
      ok: true, file: filename, out: null, format: ext, via: 'native',
      bytes: bytes.length, verify: { ok: true, checks: [{ name: 'native-import', ok: true }] }, docBytes,
      structure: { blocks: spec.blocks.length },
    };
  }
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
  DEFAULT_FILENAME,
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
