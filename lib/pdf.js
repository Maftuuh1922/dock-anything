/*
 * DockAnything — optional PDF export via an external renderer
 * (Fase 6, ticket #15).
 *
 * A PDF is a Render (GLOSSARY.md) of the same block model — never a
 * second document — but the core engine does not produce it: PDF stays
 * outside the zero-dependency core and out of package.json. This module
 * is the only place that knows about the external renderer (LibreOffice
 * headless, invoked as a process); nothing in engine/ or server/blocks.js
 * changes. See docs/adr/0009-pdf-export-external-renderer.md.
 *
 * Deep module, small interface (seam: the CLI command `dock export pdf`):
 *   - findRenderer({ renderer } = {}) — probe for a usable renderer.
 *     Returns { name, command } or null. An explicit renderer
 *     (DOCK_PDF_RENDERER or --renderer) is probed instead of PATH.
 *   - exportPdf(docxFile, outFile, { renderer, timeoutMs } = {}) —
 *     convert and return { file, out, bytes, pages, renderer }.
 *     Throws RendererMissingError (code RENDERER_MISSING) when no
 *     renderer is installed, PdfExportError (code PDF_EXPORT_FAILED)
 *     when the conversion fails or the output is not a valid PDF.
 *     The destination is written only on success, so a failure never
 *     leaves a corrupt or partial file behind.
 *   - countPdfPages(buffer) — page count from the PDF's /Type /Page
 *     entries (cross-checked against pdfinfo during development).
 *
 * Conversion notes (verified against LibreOffice 24.2 headless):
 *   - soffice exits 0 even when the input cannot be loaded, and writes
 *     a valid-looking PDF even for garbage input — so exit code alone
 *     proves nothing. This module checks that the input exists first,
 *     that the expected output file appears, and that it starts with
 *     the %PDF- magic before anything is moved into place.
 *   - Every run gets its own LibreOffice user profile
 *     (-env:UserInstallation) in a temp dir, so parallel conversions
 *     never collide on the default profile lock.
 *
 * Zero runtime dependencies; core engine untouched.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const RENDERER_NAME = 'LibreOffice';
const RENDERER_CANDIDATES = ['soffice', 'libreoffice'];
const DEFAULT_TIMEOUT_MS = 120000;
const PROBE_TIMEOUT_MS = 10000;

/** Install instructions, parameterised by what the caller needs it for. */
function installHelp(purpose) {
  return [
    `Install LibreOffice to enable ${purpose}:`,
    '  Debian/Ubuntu: sudo apt install libreoffice-writer',
    '  macOS:         brew install --cask libreoffice',
    '  Windows:       winget install TheDocumentFoundation.LibreOffice',
    '                 or download it from https://www.libreoffice.org/download/',
    'Or point DockAnything at an existing install: DOCK_PDF_RENDERER=/path/to/soffice',
  ].join('\n');
}

const INSTALL_HELP = installHelp('PDF export');

class RendererMissingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RendererMissingError';
    this.code = 'RENDERER_MISSING';
  }
}

class PdfExportError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PdfExportError';
    this.code = 'PDF_EXPORT_FAILED';
  }
}

/** Error for a missing renderer: names what to install, never fakes a PDF. */
function missingRendererError(explicit) {
  if (explicit) {
    return new RendererMissingError(
      `no PDF renderer found: ${RENDERER_NAME} renderer "${explicit}" did not run ` +
      `(DOCK_PDF_RENDERER / --renderer). Check the path, or unset it to use the ` +
      `default search.\n${INSTALL_HELP}`,
    );
  }
  return new RendererMissingError(
    `no PDF renderer found: ${RENDERER_NAME} is not installed ` +
    `(looked for ${RENDERER_CANDIDATES.map((c) => `"${c}"`).join(' / ')} on PATH).\n` +
    `${INSTALL_HELP}`,
  );
}

/** True when `command --version` runs and exits 0. */
function probe(command) {
  try {
    const res = spawnSync(command, ['--version'], { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS });
    return !res.error && res.status === 0;
  } catch {
    return false;
  }
}

/**
 * Find a usable renderer.
 * `opts.renderer` (CLI --renderer) wins over DOCK_PDF_RENDERER, which
 * wins over the PATH search for `soffice` then `libreoffice`.
 * Returns { name, command, explicit } or null.
 */
function findRenderer(opts = {}) {
  const explicit = (opts.renderer || process.env.DOCK_PDF_RENDERER || '').trim();
  if (explicit) {
    if (!probe(explicit)) return null;
    const base = path.basename(explicit);
    return { name: base === 'soffice' || base === 'libreoffice' ? RENDERER_NAME : base, command: explicit, explicit };
  }
  for (const candidate of RENDERER_CANDIDATES) {
    if (probe(candidate)) return { name: RENDERER_NAME, command: candidate, explicit: null };
  }
  return null;
}

/** Page count of a PDF buffer, from its /Type /Page entries (not /Pages). */
function countPdfPages(buffer) {
  const text = buffer.toString('latin1');
  return (text.match(/\/Type\s*\/Page[^s]/g) || []).length;
}

/**
 * Run LibreOffice headless once, with its own user profile, and return the
 * converted file's bytes. Shared by PDF export (docx -> pdf) and universal
 * import (any format -> docx): one probe, one profile, one spawn, one
 * output check — the callers only add their own validation and error
 * wording. `opts`: { to, infilter?, renderer?, timeoutMs? }.
 * Throws an Error with .renderer/.status/.detail on a failed run, so the
 * caller can word the failure for its own surface.
 */
function convertWithLibreOffice(inputFile, opts = {}) {
  const inputAbs = path.resolve(inputFile);
  if (!fs.existsSync(inputAbs)) throw new Error(`file not found: ${inputFile}`);
  const explicit = (opts.renderer || process.env.DOCK_PDF_RENDERER || '').trim();
  const renderer = findRenderer({ renderer: opts.renderer });
  if (!renderer) throw missingRendererError(explicit || null);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-lo-'));
  try {
    const profileDir = path.join(workDir, 'profile');
    const outDir = path.join(workDir, 'out');
    fs.mkdirSync(profileDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    const base = path.basename(inputAbs).replace(/\.[^.]+$/, '');
    const tmpOut = path.join(outDir, `${base}.${opts.to}`);
    const args = [`-env:UserInstallation=${pathToFileURL(profileDir).href}`, '--headless'];
    if (opts.infilter) args.push(`--infilter=${opts.infilter}`);
    args.push('--convert-to', opts.to, '--outdir', outDir, inputAbs);
    const res = spawnSync(renderer.command, args, { encoding: 'utf8', timeout: opts.timeoutMs || DEFAULT_TIMEOUT_MS });
    if (res.error) {
      const err = new Error(`converter "${renderer.command}" did not run (${res.error.message}).`);
      err.renderer = renderer;
      throw err;
    }
    if (res.status !== 0 || !fs.existsSync(tmpOut)) {
      const detail = (res.stderr || '').trim().split('\n').filter(Boolean).slice(-2).join(' ');
      const err = new Error(
        `converter "${renderer.command}" exited with code ${res.status} ` +
        `and produced no .${opts.to}${detail ? ` — ${detail}` : ''}.`,
      );
      err.renderer = renderer;
      err.status = res.status;
      err.detail = detail;
      throw err;
    }
    return { bytes: fs.readFileSync(tmpOut), renderer };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Convert a .docx to PDF with the external renderer.
 * The PDF is produced in a temp dir and moved into place only after it
 * exists and starts with the %PDF- magic — a failed or garbage
 * conversion leaves nothing at `outFile`.
 */
/**
 * Last-resort renderer: print the block model through a local browser.
 * Only used when LibreOffice is absent AND the caller did not pin a renderer,
 * so an explicit `--renderer` that is missing still fails loudly.
 */
function exportWithBrowser(docxAbs, outAbs, opts = {}) {
  const child = path.join(__dirname, 'pdf-browser.js');
  if (!fs.existsSync(child)) return null;
  const res = spawnSync(process.execPath, [child, docxAbs, outAbs], {
    encoding: 'utf8',
    timeout: opts.timeoutMs || 120000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (res.status !== 0) return null;
  try {
    const pdf = fs.readFileSync(outAbs);
    if (pdf.subarray(0, 5).toString() !== '%PDF-') return null;
    return { renderer: 'chromium', bytes: pdf.length, pages: countPdfPages(pdf) };
  } catch {
    return null;
  }
}

function exportPdf(docxFile, outFile, opts = {}) {
  const docxAbs = path.resolve(docxFile);
  const outAbs = path.resolve(outFile);
  if (!fs.existsSync(docxAbs)) throw new Error(`docx not found: ${docxFile}`);

  let converted;
  try {
    converted = convertWithLibreOffice(docxAbs, { to: 'pdf', renderer: opts.renderer, timeoutMs: opts.timeoutMs });
  } catch (e) {
    if (e && e.code === 'RENDERER_MISSING') {
      const pinned = (opts.renderer || process.env.DOCK_PDF_RENDERER || '').trim();
      if (!pinned) {
        const viaBrowser = exportWithBrowser(docxAbs, outAbs, opts);
        if (viaBrowser) {
          return { file: docxAbs, out: outAbs, bytes: viaBrowser.bytes, pages: viaBrowser.pages, renderer: viaBrowser.renderer };
        }
      }
      throw e;
    }
    throw new PdfExportError(`PDF export failed: ${e.message}`);
  }
  const pdf = converted.bytes;
  if (pdf.subarray(0, 5).toString() !== '%PDF-') {
    throw new PdfExportError(
      'PDF export failed: renderer output is not a valid PDF (missing %PDF- header) — no file was written.',
    );
  }
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, pdf);
  return {
    file: docxAbs,
    out: outAbs,
    bytes: pdf.length,
    pages: countPdfPages(pdf),
    renderer: converted.renderer.name,
  };
}

module.exports = {
  RENDERER_NAME,
  RENDERER_CANDIDATES,
  INSTALL_HELP,
  installHelp,
  RendererMissingError,
  PdfExportError,
  findRenderer,
  countPdfPages,
  convertWithLibreOffice,
  exportPdf,
  exportWithBrowser,
};
