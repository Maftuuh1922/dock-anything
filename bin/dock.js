#!/usr/bin/env node
/*
 * dock — DockAnything CLI (zero dependencies).
 *
 *   dock serve [port]              reference HTTP server + demo editor
 *   dock mcp [workspace]           MCP server over stdio (for Hermes/Claude/opencode)
 *   dock build [outdir]            build the landing page into docs/ (or outdir)
 *   dock embed [--api URL] [--file F] [--key K] [--width W] [--height H] [--out f] [--json]
 *                                  one-line embed snippet + iframe snippet for
 *                                  your SaaS page (Fase 7); the snippet loads
 *                                  dist/dock-anything.embed.js and mounts
 *                                  <dock-anything-editor> (docs/embed.md)
 *   dock keys create <tenant> [--workspace dir] [--json]
 *   dock keys list [--json]
 *   dock keys revoke <tenant|key-id> [--json]
 *                                  per-tenant API keys (Fase 7): one key per
 *                                  tenant, separately revocable; creating the
 *                                  first key turns enforcement on — the key
 *                                  is shown once, only its hash is stored
 *   dock new <file.docx> [title]   create a new document
 *   dock template [name] [out]     list or render a built-in template
 *   dock structure <file.docx>     list blocks (ids, styles, text) as a table
 *   dock preview <file.docx>        render a standalone HTML preview
 *   dock pdf <file.docx> [out.pdf] [--native] [--json]
 *                                  export a PDF (Pure-JS native offline PDF 1.4 with
 *                                  --native or automatic fallback when Chrome is absent)
 *   dock compare <a.docx> <b.docx>  block-level diff (--json)
 *   dock merge <tpl.docx> <data.json|data.csv> [--out file.docx|dir|file.zip]
 *                                  mail merge ({{var}}, {{#each}}, {{#if}} for JSON or CSV)
 *   dock seal <file.docx> [--signer Name] [--note Text] [--out f] [--json]
 *                                  embed Ed25519 + SHA-256 cryptographic audit seal
 *   dock verify-seal <file.docx> [--json]
 *                                  verify embedded audit seal integrity (exit 1 if tampered)
 *   dock doctor [--json]           check engine, Pure-JS PDF, SEA binary & AI providers
 *   dock proof <file.docx>         mechanical proofing checks (--json)
 *   dock verify <file.docx>        check package, empty cells, placeholders
 *   dock bind <file.docx> <block-id|table-id/rNcM> --json-file <file> [--path p]
 *                                  bind a paragraph/table cell to a data
 *                                  source (JSON/CSV file, URL, command output)
 *   dock refresh <file.docx>       re-resolve bindings, rewrite the document,
 *                                  re-run verification (never writes on FAIL)
 *   dock refresh --all             refresh every .docx in the workspace
 *                                  (spec story 17 — one failure never aborts
 *                                  the rest; exit 1 if any file failed)
 *   dock kit [dir]                 write AGENTS.md + SKILL.md + .mcp.json
 *   dock text <file.docx>          print plain text
 *   dock check <file.docx>         validate package + report structure
 *   dock replace <in> --find A --replace B [--out file] [--all] [--track]
 *   dock generate <spec.json> <out.docx> [--json]
 *                                  build a document from a block spec + verify it
 *   dock image insert <file.docx> <image.png> [--after <block-id>] [--alt <text>]
 *                                  [--width <px>] [--height <px>] [--out f] [--project P]
 *                                  insert an image (png, jpg, gif, bmp) as a real
 *                                  OOXML picture (word/media + relationship)
 *   dock header set <file.docx> <text> [--type default|first|even] [--out f] [--project P]
 *                                  set the header text (creates the header part
 *                                  when the document has none)
 *   dock footer set <file.docx> <text> [--type default|first|even] [--page-number]
 *                                  [--out f] [--project P]
 *                                  set the footer text; --page-number appends
 *                                  a real PAGE field ("Page N")
 *   dock footnote add <file.docx> --block <id> --text <text> [--out f] [--project P]
 *                                  add a footnote anchored to a paragraph
 *   dock comment add <file.docx> --block <id> --text <text> [--author <name>]
 *                                  [--out f] [--project P]
 *                                  add a comment anchored to a paragraph
 *   dock toc update <file.docx> [--out f] [--project P]
 *                                  rebuild the table of contents from the
 *                                  document's headings (inserts one when missing)
 *   dock parts <file.docx> [--json]
 *                                  list headers, footers, footnotes, comments
 *                                  and the table of contents
 *   dock goal "<tujuan>" [out.docx] [--max-iterations N] [--json]
 *                                  generate → verify → fix → verify loop until
 *                                  PASS or the iteration limit, then report the
 *                                  remaining placeholders and human decisions
 *   dock project new <file.docx> [-o project.json]
 *                                  bind a .docx to a session project (undo history)
 *   dock session status|undo|redo|history --project <project.json>
 *   dock writer <sub> <file.docx> [args] [--project P] [--out f]
 *                                  add-paragraph|add-heading|add-list|add-table|
 *                                  add-page-break|remove|list|set-text|
 *                                  set-paragraph|format|set-list
 *   dock export render <file.docx> <out> [--format md|html]
 *   dock export pdf <file.docx> [out.pdf] [--renderer <bin>] [--json]
 *                                  render the document to PDF with an
 *                                  external renderer (LibreOffice
 *                                  headless); fails clearly when none is
 *                                  installed — PDF is optional, the core
 *                                  stays zero-dependency
 *   dock export presets            list export formats
 *   dock import <file> [out.docx] [--json] [--force] [--renderer <bin>]
 *                                  universal import: pdf, docx, odt, rtf,
 *                                  doc, txt, md, csv, html -> one clean,
 *                                  verified .docx (PDF/ODT/RTF/DOC via an
 *                                  external converter, LibreOffice
 *                                  headless); writes only on verify PASS
 *   dock document import <file.md|csv|html|txt> [-o file.docx]
 *   dock document new|open|save|info|json <file.docx>
 *   dock review accept|reject <file.docx>
 *                                  accept/reject all tracked changes
 *   dock negotiate <a.docx> <b.docx> --bounds <bounds.json> [--out f] [--max-rounds N] [--json]
 *                                  two agents redline the drafts toward the
 *                                  middle inside human-set bounds; the final
 *                                  diff is tracked changes for `dock review`
 *   dock board <file.docx> [--out f] [--json]
 *                                  editorial board (drafter, fact, legal,
 *                                  style) reviews one document; findings are
 *                                  block + reason + evidence, fixes are
 *                                  tracked changes for `dock review`
 *   dock index [dir] [--out file] [--json] [--force]
 *                                  build the organisational memory index
 *                                  (.dock-index.json) from every .docx in
 *                                  the workspace: content, parties, dates,
 *                                  clauses, verify results, past problems
 *   dock precedent <file.docx> [--index f] [--json]
 *                                  warn a document from past problems in
 *                                  the index (same clause, same party/kind)
 *   dock audit [--party X] [--kind K] [--past-due] [--before DATE]
 *                                  [--problem CHECK] [--index f] [--json]
 *                                  cross-document audit from the index:
 *                                  matching documents + repeated patterns
 *   dock chat <file.docx> [-m "..."] [--json]
 *                                  AI chat saat pengeditan (mode lokal bila
 *                                  tanpa DOCK_AI_API_KEY; tanpa -m = interaktif)
 *   dock update [--check] [--json] one-command self-update: check the latest
 *                                  GitHub release and bring this install to
 *                                  it (git checkout → git pull; global install
 *                                  → release tarball or shallow clone + npm
 *                                  i -g); --check only reports, changes
 *                                  nothing; the new binary is verified
 *                                  (--version) before success is reported;
 *                                  user data is never touched
 *   dock ai [status|providers|set|test]
 *                                  AI provider settings (Settings → AI di
 *                                  editor): status, daftar preset, simpan
 *                                  provider/base URL/model/key, test koneksi
 *   Global: --dry-run              mutating commands only print what they
 *                                  would do; no files are written, no snapshot
 *   dock version
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const pkg = require(path.join(__dirname, '..', 'package.json'));
const ROOT = path.join(__dirname, '..');

// Load the browser-style engine into this process.
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js', 'pdf-writer.js', 'doc-api.js']) {
  new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;
const COMPARE = require(path.join(ROOT, 'lib', 'compare.js'));
const MERGE = require(path.join(ROOT, 'lib', 'merge.js'));
const PROOFING = require(path.join(ROOT, 'lib', 'proofing.js'));
const BLOCKS = require(path.join(ROOT, 'server', 'blocks.js'));
const TEMPLATES = require(path.join(ROOT, 'server', 'templates.js'));
const VERIFY = require(path.join(ROOT, 'lib', 'verify.js'));
const REPORT = require(path.join(ROOT, 'lib', 'verify-report.js'));
const BINDINGS = require(path.join(ROOT, 'lib', 'bindings.js'));
const SESSION = require(path.join(ROOT, 'lib', 'session.js'));
const CHAT_CLI = require(path.join(ROOT, 'server', 'chat-cli.js'));
const AI_CLI = require(path.join(ROOT, 'server', 'ai-cli.js'));
const EMBED = require(path.join(ROOT, 'editor', 'embed.js'));
const TENANT = require(path.join(ROOT, 'lib', 'tenant.js'));

let DRY_RUN = false;
/** True when --dry-run is on (message already printed). Mutating handlers bail out. */
function dryRun(desc) {
  if (!DRY_RUN) return false;
  console.log(`DRY-RUN: would ${desc}`);
  return true;
}

/** Group thousands with spaces, like the DONE line in prompts/system.md. */
function num(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }

function countTracked(doc) {
  let ins = 0;
  let del = 0;
  for (const { block } of DK.ops.allParagraphs(doc)) {
    for (const r of block.runs || []) {
      if (r.insAuthor) ins++;
      if (r.delAuthor) del++;
    }
  }
  return { ins, del, total: ins + del };
}

/** Final report for `dock goal`: DONE + verify + placeholders + decisions + assumptions. */
function printGoalReport(r, warnings) {
  console.log(`DONE ${path.relative(process.cwd(), r.file)} (${num(r.bytes)} bytes)`);
  console.log(`verify: ${r.verify.ok ? 'PASS' : 'FAIL'}`);
  if (r.placeholders.length) {
    console.log('placeholder:');
    for (const p of r.placeholders) console.log(`  • "${p.context}" — ${p.decision}`);
  } else {
    console.log('placeholder: tidak ada');
  }
  if (r.decisions.length) {
    console.log('keputusan manusia:');
    for (const d of r.decisions) console.log(`  • ${d}`);
  } else {
    console.log('keputusan manusia: tidak ada');
  }
  if (r.assumptions.length) {
    console.log('asumsi:');
    for (const a of r.assumptions) console.log(`  • ${a}`);
  }
  // Precedent warnings ride along when the index holds a matching past
  // problem (Fase 5, ticket #12); silence when there is no index or no
  // match — a warning is advisory, never a second verdict.
  if (warnings && warnings.length) {
    console.log(`peringatan preseden (${warnings.length}):`);
    for (const w of warnings) {
      for (const line of w.message.split('\n')) console.log(`  ${line}`);
    }
  }
}

/** Find the index store for a directory, or null when there is none. */
function findIndexFile(dir) {
  const INDEX = require(path.join(ROOT, 'lib', 'index.js'));
  const cands = [];
  if (dir) cands.push(path.join(path.resolve(dir), INDEX.DEFAULT_FILENAME));
  if (process.env.DOCK_WORKSPACE) cands.push(path.join(path.resolve(process.env.DOCK_WORKSPACE), INDEX.DEFAULT_FILENAME));
  cands.push(path.join(process.cwd(), INDEX.DEFAULT_FILENAME));
  for (const c of cands) if (fs.existsSync(c)) return c;
  return null;
}

/**
 * Precedent warnings for a written .docx, from the nearest index.
 * Advisory only: no index, an unreadable index, or no match all mean no
 * warnings — never a failure of the command that produced the document.
 */
async function warningsForFile(fileAbs, kind) {
  try {
    const indexFile = findIndexFile(path.dirname(fileAbs));
    if (!indexFile) return [];
    const INDEX = require(path.join(ROOT, 'lib', 'index.js'));
    const PRECEDENT = require(path.join(ROOT, 'lib', 'precedent.js'));
    const store = INDEX.loadIndex(indexFile);
    const { doc } = await readDoc(fileAbs);
    const facts = INDEX.extractFacts(doc);
    let rel = path.relative(store.workspace, fileAbs).split(path.sep).join('/');
    if (rel.startsWith('..')) rel = null;
    return PRECEDENT.findWarnings(store, Object.assign({}, facts, {
      kind: kind || undefined, path: rel || undefined,
    }));
  } catch (e) {
    return [];
  }
}

/** Blank document model (shared by `dock new` and `dock document new`). */
function blankDoc(title) {
  const doc = {
    blocks: [
      Object.assign(DK.ops.newParagraph(title, 'Title'), {}),
      Object.assign(DK.ops.newParagraph(''), {}),
      DK.ops.newParagraph(''),
    ],
    page: DK.docx.parseSectPr(null),
    numbering: { abstract: [], nums: {} },
    entries: new Map([
      ['[Content_Types].xml', { data: enc(CT) }],
      ['_rels/.rels', { data: enc(RELS) }],
    ]),
    rootAttrs: [['xmlns:w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main']],
  };
  // The Title paragraph above needs a styles part to mean anything: without
  // word/styles.xml a reader (LibreOffice, Word) flattens Title/Heading to
  // Normal. ensureStyles adds the part and its relationship (same fix as
  // server/blocks.js newDoc).
  DK.docx.ensureStyles(doc);
  return doc;
}

/** Text of a block for listings: image runs show as [gambar: name]. */
function blockText(b) {
  return (b.runs || []).map((r) => (r.image ? `[gambar: ${r.image.name || r.image.target}]` : (r.text || ''))).join('');
}

async function checkInfo(file) {
  const { doc, bytes } = await readDoc(file);
  const paras = DK.ops.allParagraphs(doc);
  const tables = doc.blocks.filter((b) => b.type === 'table').length;
  const wc = DK.ops.wordCount(doc);
  const numbers = doc.numbering && doc.numbering.abstract.length;
  return {
    file: path.basename(file),
    bytes: bytes.length,
    blocks: doc.blocks.length,
    paragraphs: paras.length,
    tables,
    words: wc.words,
    page: { w: doc.page.w, h: doc.page.h, orient: doc.page.orient,
      margins: [doc.page.top, doc.page.right, doc.page.bottom, doc.page.left] },
    numberingDefinitions: numbers || 0,
    ok: true,
  };
}

/** Resolve a writer/review target: --project wins, else the positional file. */
function resolveTarget(fileArg) {
  const proj = arg('--project');
  if (proj) {
    const p = SESSION.loadProject(path.resolve(proj));
    return { file: p.docx, project: path.resolve(proj) };
  }
  if (!fileArg) throw new Error('usage: pass a <file.docx> or --project <project.json>');
  return { file: path.resolve(fileArg), project: null };
}

/** Snapshot the current docx before a mutation, when a project is bound. */
function maybeSnapshot(target) {
  if (!target.project || DRY_RUN) return null;
  const snap = SESSION.snapshot(target.project);
  console.log(`snapshot: ${snap.snapshot} (${snap.levels} level(s))`);
  return snap;
}

/** Serialize a doc model and write it to `out` (default: the target file). */
async function writeDoc(doc, out) {
  const bytes = await DK.docx.serializeDocx(doc);
  fs.writeFileSync(out, Buffer.from(bytes));
  return bytes;
}

/** Boolean flag that also accepts --flag=false. */
function boolFlag(name) {
  if (process.argv.includes(`${name}=false`) || process.argv.includes(`${name}=0`)) return false;
  return process.argv.includes(name);
}

function intArg(name, fallback) {
  const v = arg(name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got: ${v}`);
  return n;
}

function usage() {
  const src = fs.readFileSync(__filename, 'utf8').split('\n');
  const end = src.findIndex((l, i) => i > 2 && l.trim().startsWith('*/'));
  const lines = src.slice(3, end).map((l) => l.replace(/^ \* ?/, ''));
  console.log(lines.join('\n'));
}

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

function flag(name) {
  return process.argv.includes(name);
}

/** Human source reference for `dock bind` output: `data.json:harga`. */
function sourceDesc(source) {
  if (source.kind === 'json' || source.kind === 'url') {
    return source.ref + (source.path ? ':' + source.path : '');
  }
  if (source.kind === 'csv') return `${source.ref}:row ${source.row + 1}, kolom ${source.column}`;
  return source.ref + (source.path ? ' #' + source.path : '');
}

async function readDoc(file) {
  const bytes = new Uint8Array(fs.readFileSync(file));
  return { doc: await DK.docx.parseDocx(bytes), bytes };
}

async function main() {
  // Global --dry-run: strip it before dispatch; mutating handlers check DRY_RUN.
  if (process.argv.includes('--dry-run')) {
    DRY_RUN = true;
    process.argv = process.argv.filter((a) => a !== '--dry-run');
  }
  const cmd = process.argv[2] || 'help';

  if (cmd === 'version' || cmd === '-v' || cmd === '--version') {
    console.log(`dock-anything ${pkg.version}`);
    return;
  }

  if (cmd === 'update') {
    // One-command self-update: check the latest GitHub release and bring
    // this install to it. --check only reports. Errors carry a hint with
    // the manual equivalent, printed here (the global catch prints only
    // the message).
    const UPDATE = require(path.join(ROOT, 'lib', 'update.js'));
    if (dryRun('check the latest release and update this install to it')) return;
    const checkOnly = flag('--check');
    const asJson = flag('--json');
    try {
      const res = await UPDATE.runUpdate({ root: ROOT, current: pkg.version, checkOnly });
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      if (checkOnly) {
        console.log(`terinstal: ${res.current}`);
        console.log(`terbaru:   ${res.latest} (${res.tag})`);
        console.log(res.available ? 'update tersedia: ya — jalankan `dock update`' : 'update tersedia: tidak — sudah versi terbaru');
        return;
      }
      if (!res.updated) {
        console.log(`dock-anything ${res.current} — sudah versi terbaru (${res.tag})`);
        return;
      }
      console.log(`updated: ${res.current} → ${res.newVersion} (terverifikasi: dock-anything ${res.newVersion})`);
    } catch (e) {
      console.error(e.message);
      if (e.hint) console.error(e.hint);
      return 1;
    }
    return;
  }

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    usage();
    return 0;
  }

  if (cmd === 'serve') {
    process.argv[3] = process.argv[3] || '8000';
    // Non-blocking background update notice when starting the local server
    try {
      const UPDATE = require(path.join(ROOT, 'lib', 'update.js'));
      UPDATE.getUpdateStatus({ root: ROOT, current: pkg.version }).then((st) => {
        if (st && st.available) {
          console.error(`  ⬆ Update tersedia: ${st.current} → ${st.latest} — jalankan \`dock update\` atau klik tombol Perbarui di editor`);
        }
      }).catch(() => {});
    } catch (_) {}
    require(path.join(ROOT, 'server', 'http.js'));
    return;
  }

  if (cmd === 'mcp') {
    const wsFlag = arg('--workspace', null);
    const posWs = process.argv.slice(3).find((a) => !a.startsWith('-'));
    const ws = path.resolve(wsFlag || posWs || process.cwd());
    const mcpEntry = path.join(ROOT, 'server', 'mcp.js');
    if (flag('--hermes') || flag('--config')) {
      const yaml = [
        'mcp_servers:',
        '  dock-anything:',
        '    command: "node"',
        `    args: ["${mcpEntry}"]`,
        '    env:',
        `      DOCK_WORKSPACE: "${ws}"`,
      ].join('\n');
      if (flag('--hermes') && !flag('--config')) {
        console.log('# Paste into ~/.hermes/config.yaml (35 MCP tools + resources + prompts)');
        console.log(yaml);
        return;
      }
      const mcpJson = JSON.stringify({
        mcpServers: {
          'dock-anything': {
            command: 'node',
            args: [mcpEntry],
            env: { DOCK_WORKSPACE: ws },
          },
        },
      }, null, 2);
      console.log('# 1) Hermes Agent (~/.hermes/config.yaml):');
      console.log(yaml);
      console.log('\n# 2) Claude Code / Cursor / Windsurf (.mcp.json):');
      console.log(mcpJson);
      return;
    }
    process.env.DOCK_WORKSPACE = ws;
    require(mcpEntry);
    return;
  }

  if (cmd === 'rpc') {
    const ws = process.argv[3] && !process.argv[3].startsWith('-') ? path.resolve(process.argv[3]) : (process.env.DOCK_WORKSPACE || null);
    const { runStdio } = require(path.join(ROOT, 'server', 'rpc.js'));
    runStdio({ workspace: ws });
    return;
  }

  if (cmd === 'build') {
    if (dryRun('build the landing page into docs/ (or --out)')) return;
    const out = path.resolve(arg('--out', process.argv[3] || path.join(ROOT, 'docs')));
    const { buildSite } = require(path.join(ROOT, 'scripts', 'build-site.cjs'));
    const res = await buildSite(out);
    console.log(`site built → ${path.relative(process.cwd(), res.index)} (${res.bytes} bytes)`);
    console.log(`assets: ${res.assets.join(', ')}`);
    return;
  }

  if (cmd === 'embed') {
    // Fase 7 (ticket #16): the snippet is built by the same helpers the
    // web component uses (editor/embed.js), so CLI output and component
    // behaviour can never drift apart. --key is a tenant API key (ticket
    // #17); without it the snippet works against a server with no key
    // enforcement. --out writes the snippet + iframe snippet to a file.
    const api = arg('--api', process.env.DOCK_API_URL || 'http://127.0.0.1:8000');
    const opts = {
      api,
      file: arg('--file', undefined),
      key: arg('--key', undefined),
      width: arg('--width', undefined),
      height: arg('--height', undefined),
    };
    const result = {
      api,
      url: EMBED.editorUrl(api, opts),
      file: opts.file || null,
      key: opts.key || null,
      snippet: EMBED.snippet(opts),
      iframe: EMBED.iframeSnippet(opts),
    };
    const out = arg('--out', undefined);
    if (out) {
      if (dryRun('write the embed snippet to ' + out)) return;
      fs.writeFileSync(path.resolve(out), result.snippet + '\n' + result.iframe + '\n');
    }
    if (flag('--json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log('one-line embed (paste into your page):');
      console.log(result.snippet);
      console.log('\niframe mode (isolated from your page CSS/JS):');
      console.log(result.iframe);
      console.log('\neditor URL: ' + result.url);
      if (!opts.key) console.log('no --key: works against a server without tenant-key enforcement (see `dock keys`, ticket #17).');
      if (out) console.log('snippet written to ' + out);
    }
    return;
  }

  if (cmd === 'keys') {
    // Fase 7 (ticket #17): per-tenant API keys. The key is printed once
    // on create — only its hash is stored, so it cannot be recovered.
    const sub = process.argv[3];
    const keysFile = arg('--keys-file', undefined);
    const opts = keysFile ? { keysFile } : {};
    if (sub === 'create') {
      const tenant = process.argv[4];
      if (!tenant) throw new Error('usage: dock keys create <tenant> [--workspace dir] [--json]');
      const rec = TENANT.createKey(Object.assign({}, opts, { tenant, workspace: arg('--workspace', undefined) }));
      if (flag('--json')) {
        console.log(JSON.stringify(rec, null, 2));
      } else {
        console.log(`key for tenant '${rec.tenant}' (workspace ${rec.workspace}):`);
        console.log(rec.key);
        console.log('store it now — it is shown only once. Creating the first key turns API-key enforcement on.');
      }
      return;
    }
    if (sub === 'list') {
      const list = TENANT.listKeys(opts);
      if (flag('--json')) {
        console.log(JSON.stringify(list, null, 2));
      } else if (!list.length) {
        console.log('no tenant keys yet — create one with: dock keys create <tenant>');
      } else {
        console.log('tenant\t\tid\t\tworkspace\t\tstatus');
        list.forEach((r) => console.log(`${r.tenant}\t\t${r.id}\t${r.workspace}\t\t${r.revoked ? 'revoked' : 'active'}`));
      }
      return;
    }
    if (sub === 'revoke') {
      const q = process.argv[4];
      if (!q) throw new Error('usage: dock keys revoke <tenant|key-id> [--json]');
      const rec = TENANT.revokeKey(Object.assign({}, opts, { tenant: q }));
      if (flag('--json')) console.log(JSON.stringify(rec, null, 2));
      else console.log(`revoked key ${rec.id} for tenant '${rec.tenant}'`);
      return;
    }
    throw new Error('usage: dock keys create <tenant> [--workspace dir] | dock keys list | dock keys revoke <tenant|key-id>');
  }

  if (cmd === 'new') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock new <file.docx> [title]');
    const title = process.argv[4] || 'Untitled document';
    if (dryRun(`create ${file} (${JSON.stringify(title)})`)) return;
    const doc = blankDoc(title);
    const bytes = await DK.docx.serializeDocx(doc);
    fs.writeFileSync(path.resolve(file), Buffer.from(bytes));
    console.log(`${file}: ${bytes.length} bytes`);
    return;
  }

  if (cmd === 'template') {
    const name = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : null;
    if (!name || name === 'list') {
      if (flag('--json')) console.log(JSON.stringify(TEMPLATES.list(), null, 2));
      else TEMPLATES.list().forEach((t) => console.log(`  ${t.id.padEnd(9)} ${t.label}`));
      if (!name) console.log('\nusage: dock template <name> [out.docx] [--title "..."]');
      return;
    }
    const spec = TEMPLATES.get(name, { topic: arg('--title'), client: arg('--title'), name: arg('--title') });
    const bytes = await BLOCKS.toDocx(spec);
    const out = path.resolve(process.argv[4] && !process.argv[4].startsWith('--') ? process.argv[4] : `${name}.docx`);
    if (dryRun(`render template ${name} → ${path.relative(process.cwd(), out)} (${bytes.length} bytes)`)) return;
    fs.writeFileSync(out, Buffer.from(bytes));
    const precedentWarnings = await warningsForFile(out, name);
    if (flag('--json')) console.log(JSON.stringify({ template: name, file: out, bytes: bytes.length, precedentWarnings }, null, 2));
    else {
      console.log(`${path.relative(process.cwd(), out)}: ${bytes.length} bytes (template: ${name})`);
      if (precedentWarnings.length) {
        console.log(`peringatan preseden (${precedentWarnings.length}):`);
        for (const w of precedentWarnings) {
          for (const line of w.message.split('\n')) console.log(`  ${line}`);
        }
      }
    }
    return;
  }

  if (cmd === 'structure') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock structure <file.docx> [--json]');
    const { doc } = await readDoc(file);
    const rows = doc.blocks.map((b, i) => {
      if (b.type === 'table') {
        return { index: i, id: b.id, type: 'table', style: null, text: `${b.rows.length} baris x ${b.rows[0] ? b.rows[0].length : 0} kolom` };
      }
      return { index: i, id: b.id, type: b.type, style: b.style || null, text: blockText(b).slice(0, 80) };
    });
    if (flag('--json')) { console.log(JSON.stringify({ file, blocks: rows }, null, 2)); return; }
    console.log(`${rows.length} block(s) in ${file}`);
    for (const r of rows) console.log(`  ${String(r.index).padStart(3)} ${r.id.padEnd(8)} ${String(r.type).padEnd(9)} ${String(r.style || '-').padEnd(10)} ${r.text}`);
    return;
  }

  if (cmd === 'preview') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock preview <file.docx> [--out preview.html]');
    const { doc } = await readDoc(file);
    const html = BLOCKS.toHtml(doc, { isDoc: true, title: path.basename(file) });
    const out = path.resolve(arg('--out', file.replace(/\.docx$/i, '') + '.html'));
    if (dryRun(`render HTML preview → ${path.relative(process.cwd(), out)}`)) return;
    fs.writeFileSync(out, html);
    if (flag('--json')) console.log(JSON.stringify({ file, preview: out, bytes: Buffer.byteLength(html) }, null, 2));
    else console.log(`preview → ${path.relative(process.cwd(), out)} (${Buffer.byteLength(html)} bytes)`);
    return;
  }

  if (cmd === 'proof') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock proof <file.docx> [--json]');
    const report = await PROOFING.checkFile(path.resolve(file));
    if (flag('--json')) console.log(JSON.stringify(report, null, 2));
    else console.log(PROOFING.toText(report));
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'merge') {
    const tpl = process.argv[3], dataFile = process.argv[4];
    if (!tpl || !dataFile) throw new Error('usage: dock merge <template.docx> <data.json|data.csv> [--out out.docx|dir|file.zip] [--name "surat-{nama}.docx"]');
    const data = fs.readFileSync(path.resolve(dataFile), 'utf8');
    const trimmedData = data.trim();
    const isJson = /\.json$/i.test(dataFile) || trimmedData.startsWith('{') || trimmedData.startsWith('[');
    if (isJson) {
      const parsed = JSON.parse(trimmedData);
      const tplBytes = new Uint8Array(fs.readFileSync(path.resolve(tpl)));
      const outArg = arg('--out', null);
      const keepUnresolved = flag('--keep-unresolved');
      if (Array.isArray(parsed)) {
        const dir = path.resolve(outArg || 'merged');
        fs.mkdirSync(dir, { recursive: true });
        const files = [];
        for (let i = 0; i < parsed.length; i++) {
          const session = await DK.api.open(tplBytes);
          const rep = session.renderTemplate(parsed[i], { keepUnresolved });
          const name = (arg('--name', null) || ('merged-' + (i + 1) + '.docx'))
            .replace(/\{([^}]+)\}/g, (_, k) => String(parsed[i][k] != null ? parsed[i][k] : (i + 1)).replace(/[^a-zA-Z0-9._-]+/g, '-'));
          const outBytes = await session.export.toDocx();
          fs.writeFileSync(path.join(dir, name), Buffer.from(outBytes));
          files.push({ name, replacements: rep.replacements, expandedLoops: rep.expandedLoops, unresolvedTags: rep.unresolvedTags });
        }
        if (flag('--json')) console.log(JSON.stringify({ mode: 'json-batch', dir, count: files.length, files }, null, 2));
        else console.log(`${files.length} dokumen (JSON merge) → ${dir}`);
        return;
      }
      const session = await DK.api.open(tplBytes);
      const rep = session.renderTemplate(parsed, { keepUnresolved });
      const outPath = path.resolve(outArg || tpl.replace(/\.docx$/i, '') + '-merged.docx');
      const outBytes = await session.export.toDocx();
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, Buffer.from(outBytes));
      if (flag('--json')) {
        console.log(JSON.stringify({
          mode: 'json',
          out: outPath,
          bytes: outBytes.length,
          replacements: rep.replacements,
          expandedLoops: rep.expandedLoops,
          unresolvedTags: rep.unresolvedTags,
        }, null, 2));
      } else {
        console.log(`merged → ${path.relative(process.cwd(), outPath)} (${rep.replacements} vars, ${rep.expandedLoops} loops, ${outBytes.length} bytes)`);
      }
      return;
    }
    const outArg = arg('--out', null);
    const pattern = arg('--name', undefined);
    if (outArg && /\.zip$/i.test(outArg)) {
      const res = await MERGE.mergeZip(path.resolve(tpl), data, { namePattern: pattern });
      fs.writeFileSync(path.resolve(outArg), res.zip);
      if (flag('--json')) console.log(JSON.stringify({ zip: path.resolve(outArg), count: res.count, names: res.names }, null, 2));
      else console.log(`${res.count} dokumen → ${outArg} (${res.zip.length} bytes)`);
      return;
    }
    const docs = await MERGE.merge(path.resolve(tpl), data, { namePattern: pattern });
    const dir = path.resolve(outArg || 'merged');
    fs.mkdirSync(dir, { recursive: true });
    for (const d of docs) fs.writeFileSync(path.join(dir, d.name), Buffer.from(d.bytes));
    if (flag('--json')) console.log(JSON.stringify({ dir, count: docs.length, files: docs.map((d) => d.name) }, null, 2));
    else console.log(`${docs.length} dokumen → ${dir}`);
    return;
  }

  if (cmd === 'compare') {
    const a = process.argv[3], b = process.argv[4];
    if (!a || !b) throw new Error('usage: dock compare <a.docx> <b.docx> [--json]');
    const report = await COMPARE.compareFiles(path.resolve(a), path.resolve(b));
    if (flag('--json')) console.log(JSON.stringify(report, null, 2));
    else console.log(COMPARE.toText(report));
    if (!report.equal) process.exitCode = 1;
    return;
  }

  if (cmd === 'pdf') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock pdf <file.docx> [out.pdf] [--native] [--json]');
    const { doc } = await readDoc(file);
    const useNative = flag('--native');
    let bytes;
    let engine = 'native-pdf';
    if (useNative) {
      bytes = DK.pdf.generatePdf(doc, { title: path.basename(file) });
    } else {
      try {
        const html = BLOCKS.toHtml(doc, { isDoc: true, title: path.basename(file) });
        bytes = await PDF.htmlToPdf(html);
        engine = 'chromium';
      } catch (_chromeErr) {
        bytes = DK.pdf.generatePdf(doc, { title: path.basename(file) });
        engine = 'native-pdf';
      }
    }
    const outArg = arg('--out', process.argv[4] && !process.argv[4].startsWith('--') ? process.argv[4] : null);
    const out = path.resolve(outArg || file.replace(/\.docx$/i, '') + '.pdf');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, Buffer.from(bytes));
    if (flag('--json')) console.log(JSON.stringify({ file, pdf: out, bytes: bytes.length, engine }, null, 2));
    else console.log(`pdf → ${path.relative(process.cwd(), out)} (${bytes.length} bytes, engine: ${engine})`);
    return;
  }

  if (cmd === 'verify') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock verify <file.docx> [--json]');
    const { file: f, ok, checks } = await VERIFY.verifyFile(file);
    if (flag('--json')) console.log(JSON.stringify({ file: f, ok, checks }, null, 2));
    else console.log(REPORT.formatReport({ file: f, ok, checks }));
    if (!ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'bind') {
    const fileArg = process.argv[3];
    const targetArg = process.argv[4];
    if (!fileArg || !targetArg) {
      throw new Error('usage: dock bind <file.docx> <block-id|table-id/rNcM> --json-file <file> [--path <p>] | --csv-file <file> --row <n> --column <c> | --url <url> [--path <p>] | --command "<cmd>" [--path <p>] [--out f] [--project P] [--json]');
    }
    const target = resolveTarget(fileArg);
    const source = BINDINGS.normalizeSource({
      json: arg('--json-file'), csv: arg('--csv-file'), url: arg('--url'), command: arg('--command'),
      path: arg('--path'), row: arg('--row'), column: arg('--column'),
    });
    const parsed = BINDINGS.parseTarget(targetArg);
    const out = path.resolve(arg('--out', target.file));
    const asJson = flag('--json');
    if (dryRun(`bind ${targetArg} in ${path.relative(process.cwd(), target.file)} to ${source.kind}:${source.ref}`)) return;
    const { doc } = await readDoc(target.file);
    const cwd = path.dirname(path.resolve(target.file));
    // Resolve before snapshotting, so a bad source never costs a snapshot.
    const value = await BINDINGS.resolveSource(source, { cwd });
    maybeSnapshot(target);
    const { binding } = BINDINGS.bindTarget(doc, parsed, source, value);
    const bytes = await writeDoc(doc, out);
    if (asJson) {
      console.log(JSON.stringify({ file: out, bytes: bytes.length, binding, value }, null, 2));
    } else {
      console.log(`bind ${targetArg} → ${value} (sumber: ${sourceDesc(source)})`);
    }
    return;
  }

  if (cmd === 'refresh') {
    if (process.argv[3] === '--all') {
      const asJson = flag('--json');
      const res = await BINDINGS.refreshAll({ dir: process.cwd() });
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        for (const f of res.files) {
          if (!f.ok) {
            const why = (f.errors || []).map((e) => e.error).join('; ') ||
              (f.verify ? REPORT.verifySummary(f.verify) : 'gagal');
            console.log(`refresh ${f.file}: GAGAL — ${why} (dokumen TIDAK ditulis)`);
          } else if (f.bindings === 0) {
            console.log(`refresh ${f.file}: tidak ada binding`);
          } else {
            const changed = (f.updated || []).filter((u) => u.changed);
            console.log(`refresh ${f.file}: ${f.updated.length} binding(s)` +
              (changed.length ? `, ${changed.length} berubah` : ', tidak ada perubahan'));
            for (const u of changed) console.log(`  • ${u.binding}: ${u.oldValue} → ${u.newValue}`);
          }
        }
        console.log(res.ok
          ? `refresh --all: ${res.files.length} dokumen, semua OK`
          : 'refresh --all: ada dokumen yang gagal — perbaiki sumber/binding lalu refresh ulang');
      }
      if (!res.ok) process.exitCode = 1;
      return;
    }
    const fileArg = process.argv[3];
    if (!fileArg) throw new Error('usage: dock refresh <file.docx> [--out f] [--project P] [--json] | dock refresh --all [--json]');
    const target = resolveTarget(fileArg);
    const out = path.resolve(arg('--out', target.file));
    const asJson = flag('--json');
    const { doc } = await readDoc(target.file);
    const cwd = path.dirname(path.resolve(target.file));
    const { store, updated, errors } = await BINDINGS.refreshDoc(doc, { cwd });
    const rel = path.relative(process.cwd(), target.file);
    if (!store.bindings.length) {
      if (asJson) console.log(JSON.stringify({ file: target.file, ok: true, bindings: 0, updated: [] }, null, 2));
      else console.log(`tidak ada binding di ${rel} — tidak ada yang di-refresh`);
      return;
    }
    if (errors.length) {
      // A binding that cannot resolve or cannot be placed: report loudly,
      // write nothing — a stale document is better than a wrong one.
      if (asJson) console.log(JSON.stringify({ file: target.file, ok: false, errors, updated }, null, 2));
      else {
        console.log(`refresh gagal: ${errors.length} binding bermasalah di ${rel}`);
        for (const e of errors) console.log(`  • ${e.binding}: ${e.error}`);
        console.log('dokumen TIDAK ditulis');
      }
      process.exitCode = 1;
      return;
    }
    const verify = VERIFY.verifyDoc(doc, target.file);
    if (!verify.ok) {
      // Re-verification failed: report the failing checks with their
      // evidence and do NOT write the refreshed document.
      if (asJson) console.log(JSON.stringify({ file: target.file, ok: false, updated, verify }, null, 2));
      else {
        console.log(`refresh ${rel}: nilai diperbarui, tetapi ${REPORT.verifySummary(verify)}`);
        console.log(REPORT.formatReport(verify));
        console.log('dokumen TIDAK ditulis — perbaiki sumber/binding lalu refresh ulang');
      }
      process.exitCode = 1;
      return;
    }
    const changed = updated.filter((u) => u.changed);
    if (dryRun(`refresh ${updated.length} binding(s) (${changed.length} berubah) in ${rel} → ${path.relative(process.cwd(), out)}`)) return;
    maybeSnapshot(target);
    BINDINGS.saveToDoc(doc, store);
    const bytes = await writeDoc(doc, out);
    if (asJson) {
      console.log(JSON.stringify({ file: out, bytes: bytes.length, ok: true, updated, verify }, null, 2));
    } else {
      console.log(`refresh ${path.relative(process.cwd(), out)}: ${updated.length} binding(s)${changed.length ? '' : ', tidak ada perubahan'} (${bytes.length} bytes)`);
      for (const u of changed) console.log(`  • ${u.binding}: ${u.oldValue} → ${u.newValue}`);
      console.log('verify: PASS');
    }
    return;
  }

  if (cmd === 'kit') {
    const dir = path.resolve(process.argv[3] || '.');
    if (dryRun(`write agent kit (AGENTS.md, SKILL.md, .mcp.json) into ${dir}`)) return;
    fs.mkdirSync(dir, { recursive: true });
    const fromPrompts = (n) => { const f = path.join(ROOT, 'prompts', n); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; };
    const agents = fromPrompts('agents.md') || [
      '# Agent notes — DockAnything',
      '',
      'Dokumen di repo ini dibuat dan disunting lewat DockAnything, bukan lewat Office.',
      '',
      '## Tools',
      '',
      '- MCP: `dock mcp` (35 tool: dock_generate, dock_open, dock_read, dock_structure, ...).',
      '- CLI: `dock template <name> <out.docx>`, `dock structure --json`, `dock verify --json`.',
      '- REST: `GET /api/v1/schema`, `POST /api/v1/render?format=docx|html|md|json`.',
      '',
      '## Aturan',
      '',
      '1. Buat dokumen baru dengan `dock_generate` (spec JSON), jangan menulis OOXML manual.',
      '2. Setelah mengubah, jalankan `dock verify <file> --json`; jangan serahkan dokumen yang FAIL.',
      '3. Sebelum mengirim, cek tampilan dengan `dock preview <file>` lalu baca HTML-nya.',
      '4. Jangan menimpa dokumen pengguna tanpa membaca `dock_structure` lebih dulu.',
      '',
      '## Spec',
      '',
      '```json',
      '{"title":"Judul","blocks":[{"type":"heading","level":1,"text":"Bagian"},',
      ' {"type":"paragraph","text":"Isi."},',
      ' {"type":"table","header":["A","B"],"rows":[["1","2"]]}]}',
      '```',
      '',
    ].join('\n');

    const skill = fromPrompts('skill.md') || [
      '---',
      'name: dock-anything',
      'description: Buat, baca, sunting, dan verifikasi dokumen DOCX tanpa Office.',
      '---',
      '',
      '# DockAnything',
      '',
      'Pakai MCP `dock mcp` bila tersedia. Urutan kerja:',
      '',
      '1. `dock_generate` — buat dokumen dari spec JSON (judul + blocks).',
      '2. `dock_structure` — lihat id blok sebelum menyunting.',
      '3. `dock_set_paragraph` / `dock_insert_table` / `dock_image_insert` / `dock_replace` — sunting.',
      '4. `dock_verify` (CLI) — pastikan tidak ada sel kosong atau placeholder.',
      '5. `dock preview` — hasilkan HTML untuk pemeriksaan visual.',
      '',
      'Format blok: title, subtitle, heading {level}, paragraph {align,bold},',
      'list {ordered,items}, table {header,rows}, image {src data URL, alt, width, height},',
      'header {text}, footer {text,pageNumber}, toc, paragraph {footnote, comment},',
      'pagebreak, spacer.',
      '',
    ].join('\n');

    const mcp = JSON.stringify({
      mcpServers: {
        'dock-anything': {
          command: 'npx',
          args: ['-y', 'dock-anything', 'mcp', '.'],
          env: { DOCK_WORKSPACE: '.' },
        },
      },
    }, null, 2) + '\n';

    fs.writeFileSync(path.join(dir, 'AGENTS.md'), agents);
    fs.mkdirSync(path.join(dir, '.agent', 'skills', 'dock-anything'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.agent', 'skills', 'dock-anything', 'SKILL.md'), skill);
    fs.writeFileSync(path.join(dir, '.mcp.json'), mcp);
    if (flag('--json')) console.log(JSON.stringify({ dir, wrote: ['AGENTS.md', '.agent/skills/dock-anything/SKILL.md', '.mcp.json'] }, null, 2));
    else {
      console.log(`agent kit → ${dir}`);
      console.log('  AGENTS.md');
      console.log('  .agent/skills/dock-anything/SKILL.md');
      console.log('  .mcp.json');
      console.log('next: dock template invoice faktur.docx && dock verify faktur.docx');
    }
    return;
  }

  if (cmd === 'text') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock text <file.docx>');
    const { doc } = await readDoc(file);
    console.log(DK.ops.docText(doc));
    return;
  }

  if (cmd === 'check') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock check <file.docx>');
    console.log(JSON.stringify(await checkInfo(file), null, 2));
    return;
  }

  if (cmd === 'replace') {
    const file = process.argv[3];
    const find = arg('--find');
    const repl = arg('--replace', '');
    if (!file || !find) throw new Error('usage: dock replace <in.docx> --find A --replace B [--out f] [--all] [--track]');
    const target = resolveTarget(file);
    const { doc } = await readDoc(target.file);
    const n = DK.ops.replaceInDoc(doc, find, repl, {
      all: flag('--all'),
      trackInsert: flag('--track'),
      trackDelete: flag('--track'),
      author: arg('--author', 'dock-cli'),
    });
    const out = path.resolve(arg('--out', target.file));
    if (dryRun(`replace ${n} occurrence(s) of ${JSON.stringify(find)} → ${JSON.stringify(repl)} in ${path.basename(target.file)} → ${path.basename(out)}`)) return;
    maybeSnapshot(target);
    const bytes = await DK.docx.serializeDocx(doc);
    fs.writeFileSync(out, Buffer.from(bytes));
    console.log(`${n} replacement(s) → ${path.basename(out)} (${bytes.length} bytes)`);
    return;
  }

  if (cmd === 'generate') {
    const specFile = process.argv[3];
    const outArg = process.argv[4];
    if (!specFile || !outArg) throw new Error('usage: dock generate <spec.json> <out.docx> [--json]');
    const spec = JSON.parse(fs.readFileSync(path.resolve(specFile), 'utf8'));
    const out = path.resolve(outArg);
    const doc = BLOCKS.build(spec);
    const tables = doc.blocks.filter((b) => b.type === 'table').length;
    if (dryRun(`generate ${path.relative(process.cwd(), out)} from ${specFile} (${doc.blocks.length} blocks, ${tables} tables)`)) return;
    const bytes = await BLOCKS.toDocx(doc);
    fs.writeFileSync(out, Buffer.from(bytes));
    const result = await VERIFY.verifyFile(out);
    const rel = path.relative(process.cwd(), out);
    if (flag('--json')) {
      console.log(JSON.stringify({ file: out, bytes: bytes.length, blocks: doc.blocks.length, tables, verify: result, ...(spec.goal ? { goal: spec.goal } : {}) }, null, 2));
    } else {
      console.log(`DONE ${rel} (${num(bytes.length)} bytes · ${num(doc.blocks.length)} blocks · ${num(tables)} table${tables === 1 ? '' : 's'})`);
      const failed = result.checks.filter((c) => !c.ok);
      console.log(`verify: ${result.ok ? 'PASS' : 'FAIL'}${result.ok ? '' : ' — ' + failed.map((c) => `${c.name} [bukti: ${REPORT.formatEvidence(c.evidence)}]`).join(', ')}`);
    }
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'image') {
    const sub = process.argv[3];
    if (sub !== 'insert') throw new Error('usage: dock image insert <file.docx> <image.png> [--after <block-id>] [--alt <text>] [--width <px>] [--height <px>] [--out f] [--project P] [--json]');
    const target = resolveTarget(process.argv[4]);
    const imageArg = process.argv[5];
    if (!imageArg) throw new Error('usage: dock image insert <file.docx> <image.png> [--after <block-id>] [--alt <text>] [--width <px>] [--height <px>] [--out f] [--project P] [--json]');
    const imagePath = path.resolve(imageArg);
    if (!fs.existsSync(imagePath)) throw new Error(`image not found: ${imageArg}`);
    const bytes = new Uint8Array(fs.readFileSync(imagePath));
    const { doc } = await readDoc(target.file);
    const width = arg('--width') !== undefined ? intArg('--width') : undefined;
    const height = arg('--height') !== undefined ? intArg('--height') : undefined;
    const p = DK.ops.insertImage(doc, arg('--after') || null, {
      bytes,
      name: path.basename(imagePath),
      alt: arg('--alt') || '',
      width,
      height,
    });
    const out = path.resolve(arg('--out', target.file));
    if (dryRun(`insert image ${path.basename(imagePath)} into ${path.relative(process.cwd(), target.file)} → ${path.relative(process.cwd(), out)}`)) return;
    maybeSnapshot(target);
    const outBytes = await writeDoc(doc, out);
    const img = p.runs[0].image;
    const result = {
      file: out,
      image: {
        rel_id: img.relId, target: img.target, name: img.name, alt: img.alt,
        width: img.width, height: img.height, content_type: img.contentType,
      },
      block_id: p.id,
      bytes: outBytes.length,
    };
    if (flag('--json')) console.log(JSON.stringify(result, null, 2));
    else console.log(`image → ${path.relative(process.cwd(), out)} (${img.target}, ${img.width}x${img.height} EMU, block ${p.id})`);
    return;
  }

  if (cmd === 'header' || cmd === 'footer') {
    const sub = process.argv[3];
    if (sub !== 'set') throw new Error(`usage: dock ${cmd} set <file.docx> <text> [--type default|first|even]${cmd === 'footer' ? ' [--page-number]' : ''} [--out f] [--project P] [--json]`);
    const target = resolveTarget(process.argv[4]);
    const text = process.argv[5];
    if (text === undefined) throw new Error(`usage: dock ${cmd} set <file.docx> <text> [--type default|first|even]${cmd === 'footer' ? ' [--page-number]' : ''} [--out f] [--project P] [--json]`);
    const type = arg('--type', 'default');
    const { doc } = await readDoc(target.file);
    const hf = cmd === 'header'
      ? DK.ops.setHeader(doc, text, { type })
      : DK.ops.setFooter(doc, text, { type });
    if (cmd === 'footer' && flag('--page-number')) DK.ops.addPageNumber(doc, 'footer', { type });
    const out = path.resolve(arg('--out', target.file));
    if (dryRun(`set ${cmd} (${type}) to ${JSON.stringify(text)} in ${path.basename(target.file)} → ${path.basename(out)}`)) return;
    maybeSnapshot(target);
    const outBytes = await writeDoc(doc, out);
    const result = { file: out, part: cmd, type, text, part_name: hf.part, rel_id: hf.relId, bytes: outBytes.length };
    if (flag('--json')) console.log(JSON.stringify(result, null, 2));
    else console.log(`${cmd} (${type}) → ${path.relative(process.cwd(), out)} (${hf.part}, ${JSON.stringify(text)})`);
    return;
  }

  if (cmd === 'footnote') {
    const sub = process.argv[3];
    if (sub !== 'add') throw new Error('usage: dock footnote add <file.docx> --block <id> --text <text> [--out f] [--project P] [--json]');
    const target = resolveTarget(process.argv[4]);
    const blockId = arg('--block');
    const text = arg('--text');
    if (!blockId || !text) throw new Error('usage: dock footnote add <file.docx> --block <id> --text <text> [--out f] [--project P] [--json]');
    const { doc } = await readDoc(target.file);
    const added = DK.ops.addFootnote(doc, blockId, text);
    const out = path.resolve(arg('--out', target.file));
    if (dryRun(`add footnote ${added.id} to block ${blockId} in ${path.basename(target.file)} → ${path.basename(out)}`)) return;
    maybeSnapshot(target);
    const outBytes = await writeDoc(doc, out);
    const result = { file: out, footnote_id: added.id, number: DK.ops.footnoteNumbers(doc)[added.id], block_id: blockId, text, bytes: outBytes.length };
    if (flag('--json')) console.log(JSON.stringify(result, null, 2));
    else console.log(`footnote ${added.id} (no. ${result.number}) → ${path.relative(process.cwd(), out)} (${JSON.stringify(text)})`);
    return;
  }

  if (cmd === 'comment') {
    const sub = process.argv[3];
    if (sub !== 'add') throw new Error('usage: dock comment add <file.docx> --block <id> --text <text> [--author <name>] [--out f] [--project P] [--json]');
    const target = resolveTarget(process.argv[4]);
    const blockId = arg('--block');
    const text = arg('--text');
    if (!blockId || !text) throw new Error('usage: dock comment add <file.docx> --block <id> --text <text> [--author <name>] [--out f] [--project P] [--json]');
    const { doc } = await readDoc(target.file);
    const added = DK.ops.addComment(doc, blockId, text, arg('--author', 'DockAnything'));
    const out = path.resolve(arg('--out', target.file));
    if (dryRun(`add comment ${added.id} by ${added.comment.author} to block ${blockId} in ${path.basename(target.file)} → ${path.basename(out)}`)) return;
    maybeSnapshot(target);
    const outBytes = await writeDoc(doc, out);
    const result = { file: out, comment_id: added.id, number: DK.ops.commentNumbers(doc)[added.id], block_id: blockId, author: added.comment.author, text, bytes: outBytes.length };
    if (flag('--json')) console.log(JSON.stringify(result, null, 2));
    else console.log(`comment ${added.id} (no. ${result.number}, ${added.comment.author}) → ${path.relative(process.cwd(), out)} (${JSON.stringify(text)})`);
    return;
  }

  if (cmd === 'toc') {
    const sub = process.argv[3];
    if (sub !== 'update') throw new Error('usage: dock toc update <file.docx> [--out f] [--project P] [--json]');
    const target = resolveTarget(process.argv[4]);
    const { doc } = await readDoc(target.file);
    const res = DK.ops.updateToc(doc);
    const out = path.resolve(arg('--out', target.file));
    if (dryRun(`update table of contents (${res.entries} entries from ${res.headings} headings) in ${path.basename(target.file)} → ${path.basename(out)}`)) return;
    maybeSnapshot(target);
    const outBytes = await writeDoc(doc, out);
    const result = { file: out, updated: res.updated, entries: res.entries, headings: res.headings, bytes: outBytes.length };
    if (flag('--json')) console.log(JSON.stringify(result, null, 2));
    else console.log(`toc → ${path.relative(process.cwd(), out)} (${res.entries} entries from ${res.headings} headings)`);
    return;
  }

  if (cmd === 'parts') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock parts <file.docx> [--json]');
    const { doc } = await readDoc(file);
    const fnNums = DK.ops.footnoteNumbers(doc);
    const cmtNums = DK.ops.commentNumbers(doc);
    const parts = {
      file,
      headers: (doc.headers || []).map((h) => ({ type: h.type, part: h.part, text: DK.ops.headerFooterText(doc, 'header', h.type) })),
      footers: (doc.footers || []).map((h) => ({ type: h.type, part: h.part, text: DK.ops.headerFooterText(doc, 'footer', h.type) })),
      footnotes: (doc.footnotes || []).filter((f) => !f.special).map((f) => ({
        id: f.id, number: fnNums[f.id] || null, text: DK.ops.footnoteText(doc, f.id),
      })),
      comments: (doc.comments || []).map((c) => ({
        id: c.id, number: cmtNums[c.id] || null, author: c.author, date: c.date, text: DK.ops.commentText(doc, c.id),
      })),
      toc: doc.toc ? { field: doc.toc.field, entries: DK.ops.tocEntries(doc) } : null,
    };
    if (flag('--json')) { console.log(JSON.stringify(parts, null, 2)); return; }
    for (const h of parts.headers) console.log(`header (${h.type}, ${h.part}): ${h.text}`);
    for (const h of parts.footers) console.log(`footer (${h.type}, ${h.part}): ${h.text}`);
    for (const f of parts.footnotes) console.log(`footnote ${f.id} (no. ${f.number}): ${f.text}`);
    for (const c of parts.comments) console.log(`comment ${c.id} (no. ${c.number}, ${c.author}): ${c.text}`);
    if (parts.toc) {
      console.log(`toc (${parts.toc.field ? 'field' : 'plain'}, ${parts.toc.entries.length} entries):`);
      for (const e of parts.toc.entries) console.log(`  ${'  '.repeat(e.level - 1)}- ${e.text}`);
    } else console.log('toc: tidak ada');
    return;
  }

  if (cmd === 'project') {
    const sub = process.argv[3];
    if (sub !== 'new') throw new Error('usage: dock project new <file.docx> [-o project.json]');
    const file = process.argv[4];
    if (!file) throw new Error('usage: dock project new <file.docx> [-o project.json]');
    const docxAbs = path.resolve(file);
    const projPath = path.resolve(arg('-o', arg('--out', docxAbs.replace(/\.docx$/i, '') + '.dock.json')));
    if (dryRun(`create project ${path.relative(process.cwd(), projPath)} for ${path.relative(process.cwd(), docxAbs)}`)) return;
    const project = SESSION.createProject(docxAbs, projPath);
    if (flag('--json')) console.log(JSON.stringify({ project: project._path, docx: project.docx }, null, 2));
    else console.log(`project → ${path.relative(process.cwd(), project._path)} (docx: ${path.relative(process.cwd(), project.docx)})`);
    return;
  }

  if (cmd === 'session') {
    const sub = process.argv[3];
    const proj = arg('--project');
    if (!proj) throw new Error('usage: dock session status|undo|redo|history --project <project.json>');
    const projAbs = path.resolve(proj);
    if (sub === 'status') {
      const st = SESSION.status(projAbs);
      if (flag('--json')) console.log(JSON.stringify(st, null, 2));
      else {
        console.log(`project: ${path.relative(process.cwd(), st.project)}`);
        console.log(`docx:    ${path.relative(process.cwd(), st.docx)}${st.exists ? '' : ' (missing)'}`);
        console.log(`size:    ${st.bytes == null ? '-' : num(st.bytes) + ' bytes'}`);
        console.log(`history: ${st.history} level(s), redo: ${st.redo} level(s)`);
        if (st.latest) console.log(`latest:  ${st.latest}`);
      }
      return;
    }
    if (sub === 'history') {
      const h = SESSION.history(projAbs);
      if (flag('--json')) { console.log(JSON.stringify(h, null, 2)); return; }
      console.log(`${h.entries.length} snapshot(s) for ${path.relative(process.cwd(), h.docx)}`);
      for (const e of h.entries) console.log(`  ${String(e.index).padStart(3)} ${e.file} ${e.bytes == null ? '-' : num(e.bytes) + ' bytes'} ${e.mtime || ''}`);
      if (h.redo.length) {
        console.log(`${h.redo.length} redo snapshot(s):`);
        for (const e of h.redo) console.log(`  redo ${e.file} ${e.bytes == null ? '-' : num(e.bytes) + ' bytes'}`);
      }
      return;
    }
    if (sub === 'undo' || sub === 'redo') {
      if (DRY_RUN) {
        const h = SESSION.history(projAbs);
        const stack = sub === 'undo' ? h.entries : h.redo;
        console.log(`DRY-RUN: would ${sub} ${stack.length ? 'restoring ' + stack[stack.length - 1].file : '(nothing to ' + sub + ')'} in ${path.relative(process.cwd(), h.docx)}`);
        return;
      }
      try {
        const res = SESSION[sub](projAbs);
        console.log(`${sub}: restored ${res.restored} (${res.levels} level(s) left, ${res.redoLevels} redo)`);
      } catch (e) {
        console.log(`${sub}: ${e.message}`);
        process.exitCode = 1;
      }
      return;
    }
    throw new Error('usage: dock session status|undo|redo|history --project <project.json>');
  }

  if (cmd === 'writer') {
    const sub = process.argv[3];
    const subs = ['add-paragraph', 'add-heading', 'add-list', 'add-table', 'add-page-break',
      'remove', 'list', 'set-text', 'set-paragraph', 'format', 'set-list'];
    if (!subs.includes(sub)) throw new Error('usage: dock writer <' + subs.join('|') + '> <file.docx> [args] [--project P] [--out f]');
    // Positional args after <file>, skipping flags and their values.
    const VALUE_FLAGS = new Set(['--after', '--style', '--align', '--level', '--items', '--rows',
      '--cols', '--out', '--project', '--start', '--end', '--color', '--size', '--kind',
      '--indent-left', '--line-spacing', '--space-before', '--space-after', '--shading',
      '--author', '-o']);
    const positionalArgs = (from) => {
      const out = [];
      for (let i = from; i < process.argv.length; i++) {
        const a = process.argv[i];
        if (a.startsWith('--') || a === '-o') {
          if (VALUE_FLAGS.has(a)) i++;
          continue;
        }
        out.push(a);
      }
      return out;
    };
    const target = resolveTarget(process.argv[4]);
    if (sub === 'list') {
      const { doc } = await readDoc(target.file);
      const rows = doc.blocks.map((b, i) => {
        if (b.type === 'table') return { index: i, id: b.id, type: 'table', style: null, text: `${b.rows.length} baris x ${b.rows[0] ? b.rows[0].length : 0} kolom` };
        return { index: i, id: b.id, type: b.type, style: b.style || null, text: blockText(b).slice(0, 80) };
      });
      if (flag('--json')) { console.log(JSON.stringify({ file: target.file, blocks: rows }, null, 2)); return; }
      console.log(`${rows.length} block(s) in ${path.relative(process.cwd(), target.file)}`);
      for (const r of rows) console.log(`  ${String(r.index).padStart(3)} ${r.id.padEnd(8)} ${String(r.type).padEnd(9)} ${String(r.style || '-').padEnd(10)} ${r.text}`);
      return;
    }
    if (dryRun(`writer ${sub} on ${path.relative(process.cwd(), target.file)}`)) return;
    const { doc } = await readDoc(target.file);
    maybeSnapshot(target);
    let detail = '';
    const afterId = arg('--after') || null;
    const alignMap = { left: 'left', center: 'center', right: 'right', justify: 'both', both: 'both' };
    if (sub === 'add-paragraph') {
      const text = positionalArgs(5).join(' ');
      const p = DK.ops.insertParagraph(doc, afterId, text, arg('--style') || null);
      const align = arg('--align');
      if (align && alignMap[align]) { p.jc = alignMap[align]; p.pPrEdited = true; }
      detail = `inserted paragraph ${p.id}`;
    } else if (sub === 'add-heading') {
      const text = positionalArgs(5).join(' ');
      const level = Math.min(3, Math.max(1, intArg('--level', 1)));
      const p = DK.ops.insertParagraph(doc, afterId, text, 'Heading' + level);
      detail = `inserted heading ${p.id} (Heading${level})`;
    } else if (sub === 'add-list') {
      const items = arg('--items') ? arg('--items').split('|') : positionalArgs(5);
      if (!items.length) throw new Error('usage: dock writer add-list <file.docx> <item...> [--ordered] [--after <id>]');
      const kind = flag('--ordered') ? 'number' : 'bullet';
      let last = afterId;
      const ids = [];
      for (const item of items) {
        const p = DK.ops.insertParagraph(doc, last, item, null);
        DK.ops.toggleList(doc, p.id, kind);
        ids.push(p.id);
        last = p.id;
      }
      detail = `inserted ${ids.length} ${kind} item(s): ${ids.join(', ')}`;
    } else if (sub === 'add-table') {
      const rows = Math.max(1, Math.min(50, intArg('--rows', 2)));
      const cols = Math.max(1, Math.min(20, intArg('--cols', 2)));
      const t = DK.ops.insertTable(doc, afterId, rows, cols);
      detail = `inserted table ${t.id} (${rows}x${cols})`;
    } else if (sub === 'add-page-break') {
      const p = DK.ops.insertPageBreak(doc, afterId);
      detail = `inserted page break ${p.id}`;
    } else if (sub === 'remove') {
      const id = process.argv[5];
      if (!id) throw new Error('usage: dock writer remove <file.docx> <block-id>');
      DK.ops.deleteBlock(doc, id);
      detail = `removed block ${id}`;
    } else if (sub === 'set-text') {
      const id = process.argv[5];
      const text = positionalArgs(6).join(' ');
      if (!id) throw new Error('usage: dock writer set-text <file.docx> <block-id> <text>');
      const b = DK.ops.findBlockDeep(doc, id);
      if (!b || b.type !== 'paragraph') throw new Error(`set-text: paragraph ${id} not found`);
      b.runs = text ? [{ text }] : [];
      detail = `set text of ${id}`;
    } else if (sub === 'set-paragraph') {
      const id = process.argv[5];
      if (!id) throw new Error('usage: dock writer set-paragraph <file.docx> <block-id> [--align ...] [--style ...]');
      const attrs = {};
      const align = arg('--align');
      if (align) {
        if (!alignMap[align]) throw new Error(`unknown align: ${align}`);
        attrs.jc = alignMap[align];
      }
      if (arg('--style') !== undefined) attrs.style = arg('--style') === 'Normal' ? null : arg('--style');
      if (arg('--shading') !== undefined) attrs.shading = arg('--shading');
      if (arg('--indent-left') !== undefined) attrs.ind = { left: intArg('--indent-left') };
      const spacing = {};
      if (arg('--line-spacing') !== undefined) {
        spacing.line = Math.round(Number(arg('--line-spacing')) * 240);
        spacing.lineRule = 'auto';
      }
      if (arg('--space-before') !== undefined) spacing.before = intArg('--space-before');
      if (arg('--space-after') !== undefined) spacing.after = intArg('--space-after');
      if (Object.keys(spacing).length) attrs.spacing = spacing;
      if (!Object.keys(attrs).length) throw new Error('set-paragraph: no formatting flags given');
      DK.ops.setParagraphFormat(doc, id, attrs);
      detail = `set paragraph ${id}: ${JSON.stringify(attrs)}`;
    } else if (sub === 'format') {
      const id = process.argv[5];
      if (!id) throw new Error('usage: dock writer format <file.docx> <paragraph-id> [--start N] [--end N] [--bold|--italic|--underline|--strike] [--color HEX] [--size N]');
      const hit = DK.ops.allParagraphs(doc).find((e) => e.block.id === id);
      if (!hit) throw new Error(`format: paragraph ${id} not found`);
      const textLen = DK.ops.paragraphText(hit.block).length;
      const start = intArg('--start', 0);
      const end = intArg('--end', textLen);
      const attrs = {};
      for (const k of ['bold', 'italic', 'underline', 'strike']) {
        if (process.argv.includes(`--${k}`) || process.argv.includes(`--${k}=true`)) attrs[k] = true;
        else if (process.argv.includes(`--${k}=false`)) attrs[k] = false;
      }
      if (arg('--color') !== undefined) attrs.color = arg('--color');
      if (arg('--size') !== undefined) attrs.size = Number(arg('--size'));
      if (!Object.keys(attrs).length) throw new Error('format: no formatting flags given');
      DK.ops.formatRange(hit.block, start, end, attrs);
      detail = `formatted ${id} [${start}, ${end}): ${JSON.stringify(attrs)}`;
    } else if (sub === 'set-list') {
      const id = process.argv[5];
      const kind = arg('--kind', 'bullet');
      if (!id) throw new Error('usage: dock writer set-list <file.docx> <block-id> [--kind bullet|number|none]');
      if (!['bullet', 'number', 'none'].includes(kind)) throw new Error(`unknown list kind: ${kind}`);
      const numId = DK.ops.toggleList(doc, id, kind === 'none' ? null : kind);
      detail = `set list ${id} → ${kind}${numId ? ` (numId ${numId})` : ''}`;
    }
    const out = path.resolve(arg('--out', target.file));
    const bytes = await writeDoc(doc, out);
    console.log(`writer ${sub}: ${detail} → ${path.relative(process.cwd(), out)} (${bytes.length} bytes)`);
    return;
  }

  if (cmd === 'export') {
    const sub = process.argv[3];
    if (sub === 'presets') {
      const presets = [
        { format: 'md', ext: '.md', label: 'Markdown' },
        { format: 'html', ext: '.html', label: 'HTML (standalone)' },
      ];
      if (flag('--json')) { console.log(JSON.stringify({ presets }, null, 2)); return; }
      for (const p of presets) console.log(`  ${p.format.padEnd(6)} ${p.label} (${p.ext})`);
      return;
    }
    if (sub === 'pdf') {
      const PDF = require(path.join(ROOT, 'lib', 'pdf.js'));
      const file = process.argv[4];
      const outArg = process.argv[5] && !process.argv[5].startsWith('--') ? process.argv[5] : null;
      if (!file) throw new Error('usage: dock export pdf <file.docx> [out.pdf] [--renderer <bin>] [--json]');
      const out = path.resolve(arg('--out', outArg || file.replace(/\.docx$/i, '') + '.pdf'));
      const asJson = flag('--json');
      if (dryRun(`export pdf ${path.relative(process.cwd(), path.resolve(file))} → ${path.relative(process.cwd(), out)} (renderer: LibreOffice)`)) return;
      let result;
      try {
        result = PDF.exportPdf(path.resolve(file), out, { renderer: arg('--renderer') });
      } catch (e) {
        if (e && (e.code === 'RENDERER_MISSING' || e.code === 'PDF_EXPORT_FAILED')) {
          if (asJson) {
            console.log(JSON.stringify({ ok: false, file: path.resolve(file), out, error: e.message, code: e.code }, null, 2));
            process.exitCode = 1;
            return;
          }
          console.error(e.message);
          process.exitCode = 1;
          return;
        }
        throw e;
      }
      if (asJson) console.log(JSON.stringify({ file: result.file, out: result.out, bytes: result.bytes, pages: result.pages, renderer: result.renderer }, null, 2));
      else console.log(`pdf → ${path.relative(process.cwd(), result.out)} (${num(result.bytes)} bytes, ${result.pages} page${result.pages === 1 ? '' : 's'}, renderer: ${result.renderer})`);
      return;
    }
    if (sub === 'render') {
      const file = process.argv[4];
      const outArg = process.argv[5];
      if (!file || !outArg) throw new Error('usage: dock export render <file.docx> <out> [--format md|html]');
      const out = path.resolve(outArg);
      const format = (arg('--format') || path.extname(out).replace(/^\./, '') || 'md').toLowerCase();
      if (!['md', 'html'].includes(format)) throw new Error(`unsupported export format: ${format} (md|html)`);
      const { doc } = await readDoc(file);
      const text = format === 'md'
        ? BLOCKS.toMarkdown(doc, { isDoc: true })
        : BLOCKS.toHtml(doc, { isDoc: true, title: path.basename(file) });
      if (dryRun(`export ${path.relative(process.cwd(), file)} → ${path.relative(process.cwd(), out)} (${format}, ${Buffer.byteLength(text)} bytes)`)) return;
      fs.writeFileSync(out, text);
      if (flag('--json')) console.log(JSON.stringify({ file, out, format, bytes: Buffer.byteLength(text) }, null, 2));
      else console.log(`export → ${path.relative(process.cwd(), out)} (${Buffer.byteLength(text)} bytes, ${format})`);
      return;
    }
    throw new Error('usage: dock export render <file.docx> <out> [--format md|html] | dock export pdf <file.docx> [out.pdf] [--renderer <bin>] [--json] | dock export presets');
  }

  if (cmd === 'import') {
    // Universal import (lib/import.js): any supported file in, one clean
    // verified .docx out. The verify gate lives in the module — this
    // handler only reports it (and --force is the explicit override).
    const IMPORT = require(path.join(ROOT, 'lib', 'import.js'));
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock import <file> [out.docx] [--json] [--force] [--renderer <bin>] [--from <format>]');
    const outArg = process.argv[4] && !process.argv[4].startsWith('--') ? process.argv[4] : null;
    const out = path.resolve(arg('--out', arg('-o', outArg || IMPORT.defaultOut(file))));
    const asJson = flag('--json');
    if (dryRun(`import ${path.relative(process.cwd(), path.resolve(file))} → ${path.relative(process.cwd(), out)}`)) return;
    let result;
    try {
      result = await IMPORT.importFile(path.resolve(file), out, {
        force: flag('--force'),
        renderer: arg('--renderer'),
        from: arg('--from'),
      });
    } catch (e) {
      if (e && (e.code === 'CONVERTER_MISSING' || e.code === 'IMPORT_FAILED' || e.code === 'VERIFY_FAILED')) {
        if (asJson) {
          console.log(JSON.stringify({
            ok: false, file: path.resolve(file), out,
            error: e.message, code: e.code,
            verify: e.verify ? { ok: e.verify.ok, checks: e.verify.checks } : null,
          }, null, 2));
          process.exitCode = 1;
          return;
        }
        console.error(e.message);
        if (e.verify) console.error(REPORT.formatReport({ file: path.resolve(file), ok: false, checks: e.verify.checks }));
        process.exitCode = 1;
        return;
      }
      throw e;
    }
    if (asJson) {
      console.log(JSON.stringify({
        ok: true, file: result.file, out: result.out, format: result.format,
        via: result.via, bytes: result.bytes, verify: result.verify,
        structure: result.structure, renderer: result.renderer,
      }, null, 2));
    } else {
      const s = result.structure;
      console.log(`import → ${path.relative(process.cwd(), result.out)} (${num(result.bytes)} bytes · ${s.blocks} blocks · verify: ${result.verify.ok ? 'PASS' : 'FAIL (forced)'})`);
      console.log(`struktur: ${s.paragraphs} paragraf, ${s.headings[1] + s.headings[2] + s.headings[3]} heading, ${s.lists} list, ${s.tables} tabel, ${s.images} gambar (via ${result.via}${result.renderer ? ', ' + result.renderer : ''})`);
    }
    return;
  }

  if (cmd === 'document') {
    const sub = process.argv[3];
    if (sub === 'import') {
      // Same import as `dock import` (lib/import.js) — the old handler
      // parsed md/csv/html/txt itself and wrote with no verify gate, so
      // the two commands gave the same formats different safety
      // guarantees. Routing through importFile keeps one import path:
      // format detection, the converter, the verify gate, the empty-import
      // guard, and the error taxonomy are all shared.
      const IMPORT = require(path.join(ROOT, 'lib', 'import.js'));
      const file = process.argv[4];
      if (!file) throw new Error('usage: dock document import <file> [-o file.docx] [--force] [--from <format>]');
      const out = path.resolve(arg('-o', arg('--out', IMPORT.defaultOut(path.resolve(file)))));
      if (dryRun(`import ${path.relative(process.cwd(), path.resolve(file))} → ${path.relative(process.cwd(), out)}`)) return;
      let result;
      try {
        result = await IMPORT.importFile(path.resolve(file), out, {
          force: flag('--force'),
          from: arg('--from'),
        });
      } catch (e) {
        if (e && (e.code === 'CONVERTER_MISSING' || e.code === 'IMPORT_FAILED' || e.code === 'VERIFY_FAILED')) {
          console.error(e.message);
          if (e.verify) console.error(REPORT.formatReport({ file: path.resolve(file), ok: false, checks: e.verify.checks }));
          process.exitCode = 1;
          return;
        }
        throw e;
      }
      const s = result.structure;
      console.log(`import → ${path.relative(process.cwd(), result.out)} (${num(result.bytes)} bytes · ${s.blocks} blocks · verify: ${result.verify.ok ? 'PASS' : 'FAIL (forced)'})`);
      return;
    }
    if (sub === 'new') {
      const file = process.argv[4];
      if (!file) throw new Error('usage: dock document new <file.docx> [title]');
      const title = process.argv[5] || 'Untitled document';
      if (dryRun(`create ${path.relative(process.cwd(), path.resolve(file))} (${JSON.stringify(title)})`)) return;
      const bytes = await DK.docx.serializeDocx(blankDoc(title));
      fs.writeFileSync(path.resolve(file), Buffer.from(bytes));
      console.log(`${file}: ${bytes.length} bytes`);
      return;
    }
    if (sub === 'open') {
      const file = process.argv[4];
      if (!file) throw new Error('usage: dock document open <file.docx> [-o project.json]');
      const docxAbs = path.resolve(file);
      if (!fs.existsSync(docxAbs)) throw new Error(`docx not found: ${file}`);
      const projPath = path.resolve(arg('-o', arg('--out', docxAbs.replace(/\.docx$/i, '') + '.dock.json')));
      if (dryRun(`open ${path.relative(process.cwd(), docxAbs)} with project ${path.relative(process.cwd(), projPath)}`)) return;
      const project = SESSION.createProject(docxAbs, projPath);
      if (flag('--json')) console.log(JSON.stringify({ project: project._path, docx: project.docx }, null, 2));
      else console.log(`open → ${path.relative(process.cwd(), project.docx)} (project: ${path.relative(process.cwd(), project._path)})`);
      return;
    }
    if (sub === 'save') {
      const target = resolveTarget(process.argv[4]);
      const { doc } = await readDoc(target.file);
      const out = path.resolve(arg('--out', target.file));
      if (dryRun(`save ${path.relative(process.cwd(), target.file)} → ${path.relative(process.cwd(), out)}`)) return;
      maybeSnapshot(target);
      const bytes = await writeDoc(doc, out);
      console.log(`saved → ${path.relative(process.cwd(), out)} (${bytes.length} bytes)`);
      return;
    }
    if (sub === 'info') {
      const file = process.argv[4];
      if (!file) throw new Error('usage: dock document info <file.docx>');
      console.log(JSON.stringify(await checkInfo(file), null, 2));
      return;
    }
    if (sub === 'json') {
      const file = process.argv[4];
      if (!file) throw new Error('usage: dock document json <file.docx>');
      const { doc } = await readDoc(file);
      const blocks = doc.blocks.map((b, i) => {
        if (b.type === 'table') {
          return { index: i, id: b.id, type: 'table', rows: b.rows.length, cols: b.rows[0] ? b.rows[0].length : 0 };
        }
        return { index: i, id: b.id, type: b.type, style: b.style || null, text: blockText(b) };
      });
      console.log(JSON.stringify({ file, blocks }, null, 2));
      return;
    }
    throw new Error('usage: dock document import|new|open|save|info|json <file>');
  }

  if (cmd === 'review') {
    const action = process.argv[3];
    if (action !== 'accept' && action !== 'reject') throw new Error('usage: dock review accept|reject <file.docx> [--out f] [--project P]');
    const target = resolveTarget(process.argv[4]);
    const { doc } = await readDoc(target.file);
    const before = countTracked(doc);
    const out = path.resolve(arg('--out', target.file));
    if (dryRun(`review ${action} ${before.total} tracked change(s) (${before.ins} insertions, ${before.del} deletions) in ${path.relative(process.cwd(), target.file)}`)) return;
    maybeSnapshot(target);
    if (action === 'accept') DK.ops.acceptChanges(doc);
    else DK.ops.rejectChanges(doc);
    const bytes = await writeDoc(doc, out);
    console.log(`review ${action}: ${before.total} tracked change(s) (${before.ins} insertions, ${before.del} deletions) → ${path.relative(process.cwd(), out)} (${bytes.length} bytes)`);
    return;
  }

  if (cmd === 'goal') {
    const GOAL = require(path.join(ROOT, 'lib', 'goal.js'));
    const goalText = process.argv[3];
    if (!goalText || goalText.startsWith('--')) throw new Error('usage: dock goal "<tujuan>" [out.docx] [--max-iterations N] [--json]');
    const maxIterations = intArg('--max-iterations', GOAL.DEFAULT_MAX_ITERATIONS);
    const outArg = (process.argv[4] && !process.argv[4].startsWith('--') ? process.argv[4] : null) || arg('--out') || null;
    const asJson = flag('--json');
    if (dryRun(`run goal ${JSON.stringify(goalText)}${outArg ? ` → ${path.relative(process.cwd(), path.resolve(outArg))}` : ''} (max ${maxIterations} iterations)`)) return;
    let result;
    try {
      result = await GOAL.runGoal({ goal: goalText, out: outArg, maxIterations, onLog: asJson ? () => {} : console.log });
    } catch (e) {
      if (e && e.code === 'NO_BRAIN') {
        console.error(e.message);
        process.exitCode = 1;
        return;
      }
      throw e;
    }
    // Precedent warnings ride along from the nearest index (ticket #12);
    // they warn, they never change the goal verdict.
    result.precedentWarnings = await warningsForFile(result.file, result.kind);
    if (asJson) console.log(JSON.stringify(result, null, 2));
    else printGoalReport(result, result.precedentWarnings);
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'negotiate') {
    const NEGOTIATE = require(path.join(ROOT, 'lib', 'negotiate.js'));
    const fileA = process.argv[3];
    const fileB = process.argv[4];
    if (!fileA || !fileB || fileA.startsWith('--') || fileB.startsWith('--')) {
      throw new Error('usage: dock negotiate <draf-a.docx> <draf-b.docx> --bounds <bounds.json> [--out f] [--max-rounds N] [--json]');
    }
    const boundsArg = arg('--bounds');
    let bounds;
    if (boundsArg) {
      try {
        bounds = JSON.parse(fs.readFileSync(path.resolve(boundsArg), 'utf8'));
      } catch (e) {
        if (e.code === 'ENOENT') throw new Error(`bounds file not found: ${boundsArg}`);
        throw new Error(`bounds file tidak bisa dibaca sebagai JSON: ${e.message}`);
      }
    }
    // No --bounds: runNegotiation refuses (parseBounds) — the refusal is
    // the behaviour, not a usage hint. The catch below renders it.
    const outArg = arg('--out') || null;
    const maxRounds = arg('--max-rounds') !== undefined ? intArg('--max-rounds') : undefined;
    const asJson = flag('--json');
    const outDefault = path.resolve(fileA.replace(/\.docx$/i, '') + '.negotiated.docx');
    if (dryRun(`negotiate ${path.relative(process.cwd(), path.resolve(fileA))} ↔ ${path.relative(process.cwd(), path.resolve(fileB))} within bounds ${boundsArg || '(none)'} → ${path.relative(process.cwd(), outArg ? path.resolve(outArg) : outDefault)}`)) return;
    let result;
    try {
      result = await NEGOTIATE.runNegotiation({
        draftA: path.resolve(fileA),
        draftB: path.resolve(fileB),
        bounds,
        out: outArg ? path.resolve(outArg) : undefined,
        maxRounds,
        onLog: asJson ? () => {} : console.log,
      });
    } catch (e) {
      if (e && e.code === 'NEGOTIATION_REFUSED') {
        if (asJson) {
          console.log(JSON.stringify({ ok: false, status: 'refused', error: e.message }, null, 2));
          process.exitCode = 1;
          return;
        }
        throw e;
      }
      throw e;
    }
    if (asJson) console.log(JSON.stringify(result, null, 2));
    else console.log(NEGOTIATE.formatReport(result));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'board') {
    const BOARD = require(path.join(ROOT, 'lib', 'board.js'));
    const file = process.argv[3];
    if (!file || file.startsWith('--')) {
      throw new Error('usage: dock board <file.docx> [--out f] [--json]');
    }
    const outArg = arg('--out') || null;
    const asJson = flag('--json');
    const outDefault = path.resolve(file.replace(/\.docx$/i, '') + '.board.docx');
    if (dryRun(`review ${path.relative(process.cwd(), path.resolve(file))} with the editorial board → ${path.relative(process.cwd(), outArg ? path.resolve(outArg) : outDefault)}`)) return;
    const result = await BOARD.runBoard({
      file: path.resolve(file),
      out: outArg ? path.resolve(outArg) : undefined,
      onLog: asJson ? () => {} : console.log,
    });
    if (asJson) console.log(JSON.stringify(result, null, 2));
    else console.log(BOARD.formatReport(result));
    return;
  }

  if (cmd === 'index') {
    const INDEX = require(path.join(ROOT, 'lib', 'index.js'));
    const dirArg = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : null;
    const dir = path.resolve(dirArg || process.env.DOCK_WORKSPACE || process.cwd());
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error(`usage: dock index [dir] [--out file] [--json] [--force] — ${dirArg || dir} is not a directory`);
    }
    const out = path.resolve(arg('--out', path.join(dir, INDEX.DEFAULT_FILENAME)));
    if (dryRun(`index ${INDEX.listDocxFiles(dir).length} document(s) in ${path.relative(process.cwd(), dir)} → ${path.relative(process.cwd(), out)}`)) return;
    const { store, summary } = await INDEX.buildIndex(dir, { out, force: flag('--force') });
    const relOut = path.relative(process.cwd(), out) || out;
    if (flag('--json')) {
      console.log(JSON.stringify({
        summary,
        documents: store.documents.map((d) => ({
          path: d.path,
          title: d.title,
          sha256: d.sha256,
          verifyOk: d.verify ? d.verify.ok : null,
          problems: d.problems.length,
          parseError: d.parseError || null,
        })),
      }, null, 2));
      return;
    }
    console.log(`index: ${summary.total} document(s) → ${relOut} ` +
      `(${summary.indexed} indexed, ${summary.unchanged} unchanged, ` +
      `${summary.removed} removed, ${summary.errors} errors)`);
    for (const d of store.documents) {
      if (d.parseError) console.log(`  ${d.path} — parse gagal: ${d.parseError}`);
      else console.log(`  ${d.path} — verify ${d.verify.ok ? 'PASS' : 'FAIL'}` +
        (d.problems.length ? ` (${d.problems.length} masalah)` : ''));
    }
    return;
  }

  if (cmd === 'precedent') {
    const INDEX = require(path.join(ROOT, 'lib', 'index.js'));
    const PRECEDENT = require(path.join(ROOT, 'lib', 'precedent.js'));
    const fileArg = process.argv[3];
    if (!fileArg || fileArg.startsWith('--')) throw new Error('usage: dock precedent <file.docx> [--index f] [--json]');
    const fileAbs = path.resolve(fileArg);
    const indexArg = arg('--index');
    const indexFile = indexArg ? path.resolve(indexArg) : findIndexFile(path.dirname(fileAbs));
    if (!indexFile || !fs.existsSync(indexFile)) {
      throw new Error('indeks tidak ditemukan — jalankan `dock index` dulu untuk membangun .dock-index.json' +
        (indexArg ? ` (${indexArg})` : ''));
    }
    if (!fs.existsSync(fileAbs)) throw new Error(`docx not found: ${fileArg}`);
    const store = INDEX.loadIndex(indexFile);
    const { doc } = await readDoc(fileAbs);
    const facts = INDEX.extractFacts(doc);
    let rel = path.relative(store.workspace, fileAbs).split(path.sep).join('/');
    if (rel.startsWith('..')) rel = null;
    const warnings = PRECEDENT.findWarnings(store, Object.assign({}, facts, { path: rel || undefined }));
    if (flag('--json')) {
      console.log(JSON.stringify({ file: fileArg, warnings }, null, 2));
      return;
    }
    if (!warnings.length) {
      console.log(`tidak ada preseden yang cocok untuk ${fileArg}.`);
      return;
    }
    console.log(`peringatan preseden untuk ${fileArg} — ${warnings.length} peringatan:`);
    for (const w of warnings) {
      for (const line of w.message.split('\n')) console.log(`  ${line}`);
    }
    return;
  }

  if (cmd === 'audit') {
    const INDEX = require(path.join(ROOT, 'lib', 'index.js'));
    const PRECEDENT = require(path.join(ROOT, 'lib', 'precedent.js'));
    const indexArg = arg('--index');
    const indexFile = indexArg ? path.resolve(indexArg) : findIndexFile(null);
    if (!indexFile || !fs.existsSync(indexFile)) {
      throw new Error('indeks tidak ditemukan — jalankan `dock index` dulu untuk membangun .dock-index.json' +
        (indexArg ? ` (${indexArg})` : ''));
    }
    const store = INDEX.loadIndex(indexFile);
    const result = PRECEDENT.auditIndex(store, {
      party: arg('--party') || undefined,
      kind: arg('--kind') || undefined,
      pastDue: flag('--past-due'),
      before: arg('--before') || undefined,
      problem: arg('--problem') || undefined,
    });
    if (flag('--json')) console.log(JSON.stringify(result, null, 2));
    else console.log(PRECEDENT.formatAudit(result));
    return;
  }

  if (cmd === 'chat') {
    await CHAT_CLI.runChat(process.argv.slice(3));
    return;
  }

  if (cmd === 'ai') {
    await AI_CLI.runAi(process.argv.slice(3));
    return;
  }

  if (cmd === 'seal') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock seal <file.docx> [--signer "Name"] [--note "..."] [--out out.docx] [--json]');
    const absIn = path.resolve(file);
    const outPath = path.resolve(arg('--out', absIn));
    if (dryRun(`seal ${path.relative(process.cwd(), absIn)} → ${path.relative(process.cwd(), outPath)}`)) return;
    const bytes = new Uint8Array(fs.readFileSync(absIn));
    const session = await DK.api.open(bytes);
    const res = session.seal.sign({
      signer: arg('--signer', process.env.USER || 'DockAnything'),
      note: arg('--note', ''),
    });
    const outBytes = await session.export.toDocx();
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const tmp = outPath + '.tmp-' + process.pid + '-' + Date.now();
    fs.writeFileSync(tmp, Buffer.from(outBytes));
    fs.renameSync(tmp, outPath);
    if (flag('--json')) {
      console.log(JSON.stringify({ ok: true, file: outPath, bytes: outBytes.length, seal: res.seal }, null, 2));
    } else {
      console.log(`sealed → ${path.relative(process.cwd(), outPath)} (${res.seal.algorithm}, signer: ${res.seal.signer}, digest: ${res.seal.digest.slice(0, 16)}…)`);
    }
    return;
  }

  if (cmd === 'verify-seal') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock verify-seal <file.docx> [--json]');
    const bytes = new Uint8Array(fs.readFileSync(path.resolve(file)));
    const session = await DK.api.open(bytes);
    const ver = session.seal.verify();
    if (flag('--json')) {
      console.log(JSON.stringify(Object.assign({ file: path.resolve(file) }, ver), null, 2));
    } else if (ver.valid) {
      console.log(`VALID SEAL — ${path.relative(process.cwd(), path.resolve(file))}`);
      console.log(`  signer:    ${ver.seal.signer}`);
      console.log(`  algorithm: ${ver.seal.algorithm}`);
      console.log(`  sealedAt:  ${ver.seal.sealedAt}`);
      console.log(`  digest:    ${ver.seal.digest.slice(0, 24)}…`);
    } else {
      console.log(`INVALID / UNSEALED — ${path.relative(process.cwd(), path.resolve(file))}: ${ver.summary}`);
    }
    if (!ver.valid) return 1;
    return 0;
  }

  if (cmd === 'doctor') {
    const AI = require(path.join(ROOT, 'lib', 'ai-providers.js'));
    const ai = AI.publicSettings();
    const nodeMajor = Number((process.versions.node || '0').split('.')[0]);
    const standalonePath = path.join(ROOT, 'dist', 'dock-anything.standalone.js');
    const seaName = process.platform === 'win32' ? 'dock-rpc.exe' : 'dock-rpc';
    const seaPath = path.join(ROOT, 'dist', seaName);
    let cryptoEd25519 = false;
    try {
      const crypto = require('node:crypto');
      const kp = crypto.generateKeyPairSync('ed25519');
      cryptoEd25519 = !!(kp && kp.privateKey && kp.publicKey);
    } catch (_) { cryptoEd25519 = false; }
    const report = {
      ok: nodeMajor >= 18 && !!(DK && DK.api && DK.pdf),
      version: pkg.version,
      node: process.versions.node,
      zeroDependencies: Object.keys(pkg.dependencies || {}).length === 0,
      engine: {
        zip: !!(DK && DK.zip),
        xml: !!(DK && DK.xml),
        docx: !!(DK && DK.docx),
        ops: !!(DK && DK.ops),
        pdfWriter: !!(DK && DK.pdf && DK.pdf.generatePdf),
        docApi: !!(DK && DK.api && DK.api.open),
        ed25519Seal: cryptoEd25519,
      },
      artifacts: {
        standaloneBundle: fs.existsSync(standalonePath)
          ? { path: path.relative(ROOT, standalonePath), bytes: fs.statSync(standalonePath).size }
          : null,
        nativeSeaBinary: fs.existsSync(seaPath)
          ? { path: path.relative(ROOT, seaPath), bytes: fs.statSync(seaPath).size }
          : null,
      },
      ai: {
        provider: ai.provider,
        name: ai.name,
        mode: ai.mode,
        hasKey: ai.hasKey,
        model: ai.model || null,
        quickTemplates: (ai.customTemplates || []).map((x) => x.id),
      },
    };
    if (flag('--json')) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      const mark = (v) => (v ? '✓' : '!');
      console.log(`DockAnything Doctor v${report.version}`);
      console.log(`  ${mark(nodeMajor >= 18)} Node.js v${report.node} (requires >= 18)`);
      console.log(`  ${mark(report.zeroDependencies)} Runtime dependencies: 0`);
      console.log(`  ${mark(report.engine.pdfWriter)} Pure-JS Offline PDF 1.4 engine ready`);
      console.log(`  ${mark(report.engine.ed25519Seal)} Ed25519 + SHA-256 Cryptographic Audit Seal ready`);
      console.log(`  ${mark(!!report.artifacts.standaloneBundle)} Standalone browser bundle: ${report.artifacts.standaloneBundle ? Math.round(report.artifacts.standaloneBundle.bytes / 1024) + ' KB' : 'not built (run npm run build:standalone)'}`);
      console.log(`  ${mark(!!report.artifacts.nativeSeaBinary)} Native SEA RPC binary: ${report.artifacts.nativeSeaBinary ? Math.round(report.artifacts.nativeSeaBinary.bytes / 1048576) + ' MB (' + seaName + ')' : 'not built (run npm run build:binary)'}`);
      console.log(`  ✓ AI connector: ${report.ai.provider} (${report.ai.mode}${report.ai.model ? ', ' + report.ai.model : ''}) — quick templates: ${report.ai.quickTemplates.join(', ')}`);
    }
    return report.ok ? 0 : 1;
  }

  console.error(`unknown command: ${cmd}`);
  usage();
  return 1;
}

const CT = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';

const RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

function enc(s) { return new TextEncoder().encode(s); }

function maybePrintCachedUpdateNotice() {
  try {
    if (process.env.DOCK_NO_UPDATE_CHECK === '1' || process.env.DOCK_NO_UPDATE_CHECK === 'true') return;
    const cmd = process.argv[2] || '';
    if (!cmd || ['mcp', 'rpc', 'update', 'version', '-v', '--version', 'serve'].includes(cmd)) return;
    if (process.argv.includes('--json')) return;
    const UPDATE = require(path.join(ROOT, 'lib', 'update.js'));
    const cached = UPDATE.readUpdateCache();
    if (cached && UPDATE.parseVersion(cached.latest) && UPDATE.compareVersions(pkg.version, cached.latest) < 0) {
      console.error(`\n  ⬆ Update tersedia: ${pkg.version} → ${cached.latest} — jalankan \`dock update\``);
    }
  } catch (_) {}
}

main().then((code) => {
  maybePrintCachedUpdateNotice();
  if (typeof code === 'number') process.exit(code);
}).catch((err) => {
  console.error(err.message);
  process.exit(1);
});