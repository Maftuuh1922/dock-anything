#!/usr/bin/env node
/*
 * DockAnything REST API — "REST for documents".
 *
 *   GET  /api/v1/health            service + engine info
 *   GET  /api/v1/schema            JSON Schema for the block spec
 *   GET  /api/v1/openapi.json      OpenAPI 3.1 description
 *   POST /api/v1/render            spec  -> docx | html | md | json
 *   POST /api/v1/convert           md|csv|html|txt -> docx | html | md
 *   POST /api/v1/import            any supported file -> one clean, verified .docx
 *   POST /api/v1/batch             many specs -> one .zip
 *   GET  /api/v1/prompts           ready-to-use agent prompts
 *   GET  /api/v1/prompts/<name>    one prompt as markdown
 *   GET  /api/v1/templates         the eight built-in templates
 *   POST /api/v1/templates/<name>  render one template -> docx | html | md | json
 *   GET  /api/v1/settings/ai       AI provider settings (public view, never the key)
 *   POST /api/v1/settings/ai       save AI provider settings (key stored 0600, never echoed)
 *   POST /api/v1/settings/ai/test  probe a provider: GET {baseUrl}/models (candidate in the body = test without saving)
 *   POST /api/v1/goal              goal -> generate → verify → fix → verify loop + final report + docx
 *   POST /api/v1/bind              bind a block to a data source (JSON/CSV/URL/command) + docx
 *   POST /api/v1/refresh           re-resolve bindings + re-verify (a failed refresh is a 422, writes nothing)
 *
 * No dependencies: Node http + the in-repo OOXML engine.
 */
'use strict';

const B = require('./blocks');
const T = require('./templates');
const PDF = require('./pdf');
const ACC = require('../lib/accounts');
const COMPARE = require('../lib/compare');
const PRESENCE = require('./presence');
const COLLAB = require('./collab');
const MERGE = require('../lib/merge');
const TRANSLATE = require('../lib/translate');
const SPELL = require('../lib/spell');
const SVG = require('./render-svg');

let ACCOUNTS = null;
function accounts() {
  if (!ACCOUNTS) ACCOUNTS = new ACC.Accounts(process.env.DOCK_ACCOUNTS_DB || undefined);
  return ACCOUNTS;
}

function bearer(req) {
  const h = String(req.headers.authorization || '');
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

function sessionToken(req) {
  return bearer(req) || ACC.parseCookie(req.headers.cookie, 'dock_session');
}

function currentUser(req) {
  try { return accounts().me(sessionToken(req)); } catch (e) { return null; }
}
const CHAT = require('./chat');
const AI = require('../lib/ai-providers');
const GOAL = require('../lib/goal');
const BINDINGS = require('../lib/bindings');
const IMPORT = require('../lib/import');
const TENANT = require('../lib/tenant');
const UPDATE = require('../lib/update');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PROMPT_DIR = path.join(ROOT, 'prompts');
const PROMPTS = ['system.md', 'agents.md', 'skill.md', 'tasks.md', 'platforms.md', 'README.md'];
const PKG = require('../package.json');

const MAX_BODY = 8 * 1024 * 1024;
const VERSION = PKG.version;

const TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  html: 'text/html; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
  zip: 'application/zip',
};

function cors(res, req) {
  const origin = req && req.headers ? req.headers.origin : null;
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  if (origin) res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function json(res, code, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(code, { 'Content-Type': TYPES.json, 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function fail(res, code, message, extra) {
  json(res, code, Object.assign({ ok: false, error: message }, extra || {}));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large (max 8 MB)')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseJsonBody(buf) {
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch (e) { throw new Error('invalid JSON: ' + e.message); }
}

function slug(s, fallback) {
  const out = String(s || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return out || fallback;
}

async function specTo(format, spec, opts) {
  const fmt = String(format || 'docx').toLowerCase();
  if (fmt === 'docx') {
    const bytes = await B.toDocx(spec);
    return { type: TYPES.docx, body: Buffer.from(bytes), ext: 'docx' };
  }
  if (fmt === 'html' || fmt === 'htm') return { type: TYPES.html, body: B.toHtml(spec, opts), ext: 'html' };
  if (fmt === 'md' || fmt === 'markdown') return { type: TYPES.md, body: B.toMarkdown(spec), ext: 'md' };
  if (fmt === 'json') return { type: TYPES.json, body: JSON.stringify(spec, null, 2), ext: 'json' };
  if (fmt === 'svg') {
    const html = B.toHtml(spec, opts);
    const svg = SVG.htmlToSvg(html, { title: (opts && opts.title) || 'document' });
    return { type: 'image/svg+xml; charset=utf-8', body: svg, ext: 'svg' };
  }
  if (fmt === 'png') {
    const html = B.toHtml(spec, opts);
    const bytes = await PDF.htmlToPng(html);
    return { type: 'image/png', body: Buffer.from(bytes), ext: 'png' };
  }
  if (fmt === 'pdf') {
    if (opts && opts.native) {
      const pureJsPdfFallback = require('../index.js');
      const docxBytes = await B.toDocx(spec);
      const sess = await pureJsPdfFallback.engine.api.open(docxBytes);
      return { type: 'application/pdf', body: Buffer.from(sess.export.toPdf({ title: opts.title })), ext: 'pdf' };
    }
    try {
      const html = B.toHtml(spec, opts);
      const bytes = await PDF.htmlToPdf(html);
      return { type: 'application/pdf', body: Buffer.from(bytes), ext: 'pdf' };
    } catch (e) {
      // Zero-dependency Pure-JS PDF fallback when Chromium/LibreOffice is not installed
      const pureJsPdfFallback = require('../index.js');
      const docxBytes = await B.toDocx(spec);
      const sess = await pureJsPdfFallback.engine.api.open(docxBytes);
      return { type: 'application/pdf', body: Buffer.from(sess.export.toPdf({ title: opts && opts.title })), ext: 'pdf' };
    }
  }
  throw new Error('unsupported format: ' + format + ' (use docx, html, md, json)');
}

function sendArtifact(res, artifact, name) {
  if (!artifact) return;
  const body = Buffer.isBuffer(artifact.body) ? artifact.body : Buffer.from(String(artifact.body), 'utf8');
  res.writeHead(200, {
    'Content-Type': artifact.type,
    'Content-Length': body.length,
    'Content-Disposition': 'inline; filename="' + name + '.' + artifact.ext + '"',
    'X-Dock-Format': artifact.ext,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

// The block schema (B.SCHEMA) is a JSON Schema with its own $defs; embedded
// under components.schemas.Document, its '#/$defs/...' refs would dangle
// from the OpenAPI root, and a code generator would fail on them. Hoist
// the defs to components.schemas and rewrite the refs, so the document
// validates. GET /api/v1/schema still serves the untouched JSON Schema.
function openApiDocumentSchemas() {
  const clone = JSON.parse(JSON.stringify(B.SCHEMA));
  const defs = clone.$defs || {};
  delete clone.$defs;
  const rewrite = (node) => {
    if (Array.isArray(node)) { node.forEach(rewrite); return; }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (k === '$ref' && typeof v === 'string' && v.startsWith('#/$defs/')) {
          node[k] = '#/components/schemas/' + v.slice('#/$defs/'.length);
        } else rewrite(v);
      }
    }
  };
  rewrite(clone);
  const schemas = { Document: clone };
  for (const [name, def] of Object.entries(defs)) {
    const d = JSON.parse(JSON.stringify(def));
    rewrite(d);
    schemas[name] = d;
  }
  return schemas;
}

const OPENAPI = {
  openapi: '3.1.0',
  info: {
    title: 'DockAnything API',
    version: VERSION,
    description: 'One JSON document spec in; DOCX, HTML, Markdown or normalised JSON out. Own OOXML engine, zero dependencies. When tenant keys exist (dock keys create), send one per request as Authorization: Bearer <key> or X-API-Key: <key> — see securitySchemes.',
    license: { name: 'MIT' },
  },
  servers: [{ url: '/api/v1' }],
  paths: {
    '/health': { get: { operationId: 'getHealth', responses: { 200: { description: 'Service info' } } } },
    '/update/status': { get: { operationId: 'getUpdateStatus', summary: 'Check installed version vs latest release (cached 6h, ?force=1 bypasses cache)', responses: { 200: { description: 'Update status' } } } },
    '/update/apply': { post: { operationId: 'applyUpdate', summary: 'Run in-place self-update (git pull / npm global) + verify + trigger restart', responses: { 200: { description: 'Update applied' }, 500: { description: 'Update failed (rolled back)' } } } },
    '/schema': { get: { operationId: 'getSchema', responses: { 200: { description: 'Block spec JSON Schema' } } } },
    '/openapi.json': { get: { operationId: 'getOpenApi', responses: { 200: { description: 'This OpenAPI document' } } } },
    '/render': {
      post: {
        summary: 'Render a document spec to a file',
        operationId: 'renderDocument',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        parameters: [{ name: 'format', in: 'query', schema: { enum: ['docx', 'html', 'md', 'json'] } }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Document' } } } },
        responses: { 200: { description: 'Rendered file' }, 400: { description: 'Bad spec' } },
      },
    },
    '/convert': {
      post: {
        summary: 'Convert markdown, CSV, HTML or text into a document',
        operationId: 'convertDocument',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        parameters: [
          { name: 'from', in: 'query', schema: { enum: ['md', 'csv', 'html', 'txt'] } },
          { name: 'to', in: 'query', schema: { enum: ['docx', 'html', 'md', 'json'] } },
        ],
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { content: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, title: { type: 'string' } } } }, 'text/plain': { schema: { type: 'string' } } } },
        responses: { 200: { description: 'Converted file' } },
      },
    },
    '/import': {
      post: {
        summary: 'Import any supported file into one clean, verified .docx: raw file bytes in, docx out (pdf, docx, odt, rtf, doc, txt, md, csv, html)',
        operationId: 'importDocument',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        parameters: [
          { name: 'filename', in: 'query', description: 'Original filename; its extension is the format fallback for text formats (md/txt/csv/html), which carry no magic bytes', schema: { type: 'string' } },
          { name: 'from', in: 'query', description: 'Explicit format, overrides sniffing', schema: { enum: IMPORT.SUPPORTED_FORMATS } },
          { name: 'force', in: 'query', description: 'Write the docx even when verify FAILs (default: refuse with 422)', schema: { type: 'boolean' } },
        ],
        requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
        responses: {
          200: { description: 'The imported .docx; verify + structure in X-Dock-Verify / X-Dock-Import-Format / X-Dock-Import-Via / X-Dock-Structure headers' },
          400: { description: 'Empty body, unsupported format, or no extractable text' },
          413: { description: 'Body over the 8 MB limit' },
          422: { description: 'Verify failed — nothing written (unless ?force=1)' },
          501: { description: 'No converter installed (LibreOffice) for pdf/odt/rtf/doc — install libreoffice-writer or set DOCK_PDF_RENDERER to a soffice binary' },
        },
      },
    },
    '/batch': {
      post: {
        summary: 'Render many documents into one zip',
        operationId: 'batchRender',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { format: { type: 'string' }, documents: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, spec: { $ref: '#/components/schemas/Document' } } } } } } } } },
        responses: { 200: { description: 'application/zip' } },
      },
    },
    '/chat': {
      get: { summary: 'Chat capability probe: {mode: provider|local, model}', operationId: 'getChatCapabilities', security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }], responses: { 200: { description: 'Capability probe (no key detail)' } } },
      post: {
        summary: 'Chat with a document: {spec|file|docx_base64, message, history?}',
        operationId: 'chatDocument',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { spec: { $ref: '#/components/schemas/Document' }, file: { type: 'string' }, docx_base64: { type: 'string' }, message: { type: 'string' }, history: { type: 'array' } } } } } },
        responses: { 200: { description: 'Reply + applied actions + verify + updated doc' }, 400: { description: 'Bad input' }, 422: { description: 'Verify failed — nothing saved' } },
      },
    },
    '/settings/ai': {
      get: {
        summary: 'AI provider settings (public view — resolved config + presets, never the key)',
        operationId: 'getAiSettings',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: '{ok, provider, baseUrl, model, hasKey, mode, providers}' } },
      },
      post: {
        summary: 'Save AI provider settings: {provider?, baseUrl?, model?, apiKey?} — merged into the server config file (0600); the key is never echoed back',
        operationId: 'saveAiSettings',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { provider: { type: 'string', enum: AI.listProviders().map((p) => p.id) }, baseUrl: { type: 'string' }, model: { type: 'string' }, apiKey: { type: 'string' } } } } } },
        responses: { 200: { description: 'Saved settings (public view)' }, 400: { description: 'Unknown provider, bad base URL, or bad model' } },
      },
    },
    '/settings/ai/test': {
      post: {
        summary: 'Probe a provider (GET {baseUrl}/models). With a candidate {provider?, baseUrl?, model?, apiKey?} in the body it tests without saving; without a body it tests the saved settings',
        operationId: 'testAiSettings',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { provider: { type: 'string', enum: AI.listProviders().map((p) => p.id) }, baseUrl: { type: 'string' }, model: { type: 'string' }, apiKey: { type: 'string' } } } } } },
        responses: { 200: { description: '{ok, baseUrl, model, models, error, provider, mode} — ok:false carries the failure reason' }, 400: { description: 'Bad candidate' } },
      },
    },
    '/goal': {
      post: {
        summary: 'Run the goal loop: {goal, file?, max_iterations?} → generate → verify → fix → verify + final report',
        operationId: 'runGoal',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { goal: { type: 'string' }, file: { type: 'string' }, max_iterations: { type: 'number' } } } } } },
        responses: { 200: { description: 'Loop report + docx_base64 (ok is the verify verdict, false when the loop stopped at the limit or with no fix)' }, 400: { description: 'Missing goal or escaping file' }, 422: { description: 'Goal cannot be generated (no model/provider)' } },
      },
    },
    '/bind': {
      post: {
        summary: 'Bind a block to a data source: {file, target: {block_index, row?, col?}, source: {kind, ref, path?|row?, column?}} → binding + value + docx_base64',
        operationId: 'bindBlock',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { file: { type: 'string' }, target: { type: 'object', properties: { block_index: { type: 'number' }, row: { type: 'number' }, col: { type: 'number' } } }, source: { type: 'object', properties: { kind: { type: 'string', enum: ['json', 'csv', 'url', 'command'] }, ref: { type: 'string' }, path: { type: 'string' }, row: { type: 'number' }, column: { type: ['string', 'number'] } } } } } } } },
        responses: { 200: { description: 'Binding stored + docx_base64' }, 400: { description: 'Bad input' }, 404: { description: 'File not found' }, 422: { description: 'Source cannot be resolved or target cannot be placed' } },
      },
    },
    '/refresh': {
      post: {
        summary: 'Refresh every binding from its source + re-verify: {file} → updated + verify + docx_base64; a failed re-verification is a 422 and writes nothing',
        operationId: 'refreshBindings',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { file: { type: 'string' } } } } } },
        responses: { 200: { description: 'Refreshed document + verify report' }, 400: { description: 'Bad input' }, 404: { description: 'File not found' }, 422: { description: 'Binding errors or verify FAIL — nothing written' } },
      },
    },
    '/templates': {
      get: {
        summary: 'List the built-in document templates',
        operationId: 'listTemplates',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: '{ok, templates: [{name, ...}]}' } },
      },
    },
    '/templates/{name}': {
      post: {
        summary: 'Render one built-in template: POST /templates/<name> {title?, ...} → docx | html | md | json',
        operationId: 'renderTemplate',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        parameters: [
          { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'format', in: 'query', schema: { enum: ['docx', 'html', 'md', 'json'] } },
        ],
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { title: { type: 'string' } } } } } },
        responses: { 200: { description: 'Rendered template' }, 404: { description: 'Unknown template' } },
      },
    },
    '/prompts': {
      get: {
        summary: 'List the ready-to-use agent prompts',
        operationId: 'listPrompts',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: '{ok, prompts: [{name, bytes, url}]}' } },
      },
    },
    '/prompts/{name}': {
      get: {
        summary: 'One prompt as markdown',
        operationId: 'getPrompt',
        security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
        parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string', enum: ['system.md', 'agents.md', 'skill.md', 'tasks.md', 'platforms.md', 'README.md'] } }],
        responses: { 200: { description: 'Prompt markdown' }, 404: { description: 'Unknown prompt' } },
      },
    },
  },
  components: {
    schemas: openApiDocumentSchemas(),
    securitySchemes: {
      ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key', description: 'Per-tenant API key (dock keys create). Also accepted as Authorization: Bearer <key>.' },
      BearerAuth: { type: 'http', scheme: 'bearer', description: 'Per-tenant API key as a bearer token.' },
    },
  },
};

async function handle(req, res, url) {
  const p = url.pathname;
  if (!p.startsWith('/api/')) return false;

  cors(res, req);
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
  const route = p.replace(/\/+$/, '');

  // --- live collaboration ----------------------------------------------
  if (route.startsWith('/api/v1/collab/') && route.includes('/block/')) {
    const rest = route.slice('/api/v1/collab/'.length);
    const cut = rest.indexOf('/block/');
    const doc = decodeURIComponent(rest.slice(0, cut));
    const bid = decodeURIComponent(rest.slice(cut + '/block/'.length));
    if (req.method === 'GET') {
      const b = COLLAB.block(doc, bid);
      if (!b) return fail(res, 404, 'no such block'), true;
      return json(res, 200, b), true;
    }
  }

  if (route.startsWith('/api/v1/collab/') && route.endsWith('/presence')) {
    const doc = decodeURIComponent(route.slice('/api/v1/collab/'.length, -'/presence'.length));
    if (req.method === 'GET') return json(res, 200, { ok: true, peers: COLLAB.listPeers(doc) }), true;
    if (req.method === 'POST') {
      let body;
      try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
      const r = COLLAB.presence(doc, body || {});
      return json(res, r.ok ? 200 : 400, r), true;
    }
  }

  if (route.startsWith('/api/v1/collab/') && route.endsWith('/event')) {
    const doc = decodeURIComponent(route.slice('/api/v1/collab/'.length, -'/event'.length));
    if (req.method === 'POST') {
      let body;
      try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
      const r = COLLAB.roomEvent(doc, body || {});
      return json(res, r.ok ? 200 : 400, r), true;
    }
  }

  if (route.startsWith('/api/v1/collab/')) {
    const doc = decodeURIComponent(route.slice('/api/v1/collab/'.length));
    if (req.method === 'GET') { COLLAB.sse(req, res, doc, url); return true; }
    if (req.method === 'POST') {
      let body;
      try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
      try { json(res, 200, Object.assign({ ok: true }, COLLAB.update(doc, body))); }
      catch (e) { return fail(res, 400, e.message, { code: e.code }), true; }
      return true;
    }
  }

  // --- presence (SSE) --------------------------------------------------
  if (route.startsWith('/api/v1/presence/')) {
    const doc = decodeURIComponent(route.slice('/api/v1/presence/'.length));
    if (req.method === 'GET') { PRESENCE.sse(req, res, url); return true; }
    if (req.method === 'POST') {
      let body;
      try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
      try { json(res, 200, { ok: true, presence: PRESENCE.update(doc, body) }); }
      catch (e) { return fail(res, 400, e.message, { code: e.code }), true; }
      return true;
    }
  }

  // --- accounts -------------------------------------------------------
  // Sessions are cookies (HttpOnly) or `Authorization: Bearer <token>`,
  // so a commercial embed can call the API from its own origin.
  if (route === '/api/v1/auth/signup' && req.method === 'POST') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    try {
      const out = accounts().signup({ email: body.email, password: body.password, name: body.name });
      res.setHeader('Set-Cookie', ACC.sessionCookie(out.token, out.expires));
      json(res, 201, { ok: true, user: out.user, token: out.token, expires: out.expires });
    } catch (e) { return fail(res, e.code === 'EMAIL_TAKEN' ? 409 : 400, e.message, { code: e.code }), true; }
    return true;
  }

  if (route === '/api/v1/auth/login' && req.method === 'POST') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    try {
      const out = accounts().login({ email: body.email, password: body.password });
      res.setHeader('Set-Cookie', ACC.sessionCookie(out.token, out.expires));
      json(res, 200, { ok: true, user: out.user, token: out.token, expires: out.expires });
    } catch (e) { return fail(res, 401, e.message, { code: e.code }), true; }
    return true;
  }

  if (route === '/api/v1/auth/logout' && req.method === 'POST') {
    accounts().logout(sessionToken(req));
    res.setHeader('Set-Cookie', ACC.clearCookie());
    json(res, 200, { ok: true });
    return true;
  }

  if (route === '/api/v1/auth/me' && req.method === 'GET') {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'not signed in', { code: 'UNAUTHENTICATED' }), true;
    json(res, 200, { ok: true, user: u });
    return true;
  }


  // --- share links ----------------------------------------------------
  const shareCreate = /^\/api\/v1\/docs\/([^/]+)\/shares$/.exec(route);
  if (shareCreate && req.method === 'POST') {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'sign in to share', { code: 'UNAUTHENTICATED' }), true;
    const out = accounts().createShare(decodeURIComponent(shareCreate[1]), u);
    json(res, 201, { ok: true, share: out });
    return true;
  }

  const shareRevoke = /^\/api\/v1\/docs\/([^/]+)\/shares\/([^/]+)$/.exec(route);
  if (shareRevoke && req.method === 'DELETE') {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'sign in first', { code: 'UNAUTHENTICATED' }), true;
    const ok = accounts().revokeShare(shareRevoke[2], u);
    if (!ok) return fail(res, 404, 'share not found or not yours'), true;
    json(res, 200, { ok: true, revoked: shareRevoke[2] });
    return true;
  }

  const shareRead = /^\/api\/v1\/shares\/([^/]+)$/.exec(route);
  if (shareRead && req.method === 'GET') {
    const share = accounts().shareByToken(shareRead[1]);
    if (!share) return fail(res, 404, 'share link is invalid or revoked'), true;
    const comments = accounts().listComments(share.docId);
    json(res, 200, { ok: true, doc: share.docId, owner: share.owner, readOnly: true,
      comments: comments.map((c) => ({ id: c.id, author: c.author, body: c.body, resolved: c.resolved, createdAt: c.createdAt })) });
    return true;
  }

  // --- version history ------------------------------------------------
  const versionsRoute = /^\/api\/v1\/docs\/([^/]+)\/versions$/.exec(route);
  if (versionsRoute && req.method === 'GET') {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'sign in first', { code: 'UNAUTHENTICATED' }), true;
    json(res, 200, { ok: true, doc: versionsRoute[1], versions: accounts().listVersions(versionsRoute[1]) });
    return true;
  }

  if (versionsRoute && req.method === 'POST') {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'sign in first', { code: 'UNAUTHENTICATED' }), true;
    let raw;
    try { raw = await readBody(req); } catch (e) { return fail(res, 413, e.message), true; }
    try {
      const out = accounts().addVersion({ docId: versionsRoute[1], user: u, bytes: raw,
        label: req.headers['x-label'] || req.headers['x-version-label'], filename: req.headers['x-filename'] });
      json(res, 201, { ok: true, version: out });
    } catch (e) { return fail(res, 400, e.message, { code: e.code }), true; }
    return true;
  }

  const versionOne = /^\/api\/v1\/docs\/([^/]+)\/versions\/(\d+)$/.exec(route);
  if (versionOne && req.method === 'GET') {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'sign in first', { code: 'UNAUTHENTICATED' }), true;
    const v = accounts().getVersion(versionOne[1], versionOne[2]);
    if (!v) return fail(res, 404, 'version not found'), true;
    const body = Buffer.from(v.bytes);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Length': body.length,
      'Content-Disposition': 'inline; filename="' + (v.filename || 'version-' + v.id + '.docx').replace(/"/g, '') + '"',
      'X-Version-Id': String(v.id),
    });
    res.end(body);
    return true;
  }

  const versionRestore = /^\/api\/v1\/docs\/([^/]+)\/versions\/(\d+)\/restore$/.exec(route);
  if (versionRestore && req.method === 'POST') {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'sign in first', { code: 'UNAUTHENTICATED' }), true;
    const v = accounts().getVersion(versionRestore[1], versionRestore[2]);
    if (!v) return fail(res, 404, 'version not found'), true;
    const body = Buffer.from(v.bytes);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Length': body.length,
      'Content-Disposition': 'inline; filename="restored.docx"',
      'X-Restored-From': String(v.id),
    });
    res.end(body);
    return true;
  }

  // --- per-account comments -------------------------------------------
  if (route === '/api/v1/comments' && req.method === 'GET') {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'sign in to read comments', { code: 'UNAUTHENTICATED' }), true;
    const docId = url.searchParams.get('doc');
    if (!docId) return fail(res, 400, 'doc query parameter is required'), true;
    const list = accounts().listComments(docId).map((c) => Object.assign(c, { mine: c.userId === u.id }));
    json(res, 200, { ok: true, doc: docId, comments: list, user: u });
    return true;
  }

  if (route === '/api/v1/comments' && req.method === 'POST') {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'sign in to comment', { code: 'UNAUTHENTICATED' }), true;
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    try {
      const c = accounts().addComment({ docId: body.doc || body.docId, blockId: body.blockId || body.block,
        body: body.body || body.text, user: u });
      json(res, 201, { ok: true, comment: Object.assign(c, { resolved: !!c.resolved, mine: true }) });
    } catch (e) { return fail(res, 400, e.message, { code: e.code }), true; }
    return true;
  }

  const commentMatch = /^\/api\/v1\/comments\/(\d+)$/.exec(route);
  if (commentMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'sign in first', { code: 'UNAUTHENTICATED' }), true;
    const id = commentMatch[1];
    const existing = accounts().getComment(id);
    if (!existing) return fail(res, 404, 'comment not found'), true;
    // Ownership is a permission boundary, not a lookup miss: an
    // authenticated non-author gets 403, never a misleading 404.
    if (existing.userId !== u.id) {
      return fail(res, 403, req.method === 'DELETE'
        ? 'only the author can delete this comment'
        : 'only the author can resolve this comment', { code: 'FORBIDDEN' }), true;
    }
    if (req.method === 'DELETE') {
      const ok = accounts().deleteComment(id, u);
      if (!ok) return fail(res, 404, 'comment not found'), true;
      json(res, 200, { ok: true, deleted: Number(id) });
      return true;
    }
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    const updated = accounts().updateComment(id, u, body);
    if (!updated) return fail(res, 404, 'comment not found'), true;
    json(res, 200, { ok: true, comment: Object.assign(updated, { resolved: !!updated.resolved, mine: true }) });
    return true;
  }


  // Per-tenant API keys (ticket #17): enforcement is on when the key
  // store holds at least one active key. Health, the OpenAPI document
  // and the API index stay public; everything else needs a valid,
  // non-revoked key, and every file path then resolves inside that
  // tenant's workspace (CWD) instead of the server cwd.
  const PUBLIC = (route === '/api' || route === '/api/v1') ||
    (req.method === 'GET' && route === '/api/v1/health') ||
    (req.method === 'GET' && route === '/api/v1/update/status') ||
    (req.method === 'GET' && route === '/api/v1/openapi.json');
  let tenant = null;
  if (TENANT.enforcementOn() && !PUBLIC) {
    tenant = TENANT.resolveKey(TENANT.keyFromHeaders(req.headers));
    if (!tenant) return fail(res, 401, 'API key required: send Authorization: Bearer <key> or X-API-Key: <key>'), true;
  }
  const CWD = tenant ? tenant.workspace : process.cwd();

  if (route === '/api' || route === '/api/v1') {
    json(res, 200, {
      ok: true, name: 'dock-anything', version: VERSION,
      endpoints: ['GET /api/v1/health', 'GET /api/v1/update/status', 'POST /api/v1/update/apply', 'GET /api/v1/schema', 'GET /api/v1/openapi.json', 'POST /api/v1/render', 'POST /api/v1/convert', 'POST /api/v1/import', 'POST /api/v1/batch', 'GET /api/v1/chat', 'POST /api/v1/chat', 'GET /api/v1/settings/ai', 'POST /api/v1/settings/ai', 'POST /api/v1/settings/ai/test', 'POST /api/v1/goal', 'POST /api/v1/bind', 'POST /api/v1/refresh', 'GET /api/v1/templates', 'POST /api/v1/templates/<name>', 'GET /api/v1/prompts', 'GET /api/v1/prompts/<name>'],
    });
    return true;
  }

  if (req.method === 'GET' && route === '/api/v1/health') {
    const formats = ['docx', 'pdf', 'html', 'md', 'json', 'svg'];
    if (PDF.findChrome()) { formats.push('png'); }
    json(res, 200, { ok: true, version: VERSION, engine: 'ooxml', dependencies: 0, formats, chrome: PDF.findChrome() || null });
    return true;
  }

  if (req.method === 'GET' && route === '/api/v1/update/status') {
    const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
    const st = await UPDATE.getUpdateStatus({ root: ROOT, current: VERSION, force });
    json(res, 200, Object.assign({ ok: true }, st));
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/update/apply') {
    try {
      const result = await UPDATE.runUpdate({ root: ROOT, current: VERSION });
      const restarting = !!(result.updated && typeof handle.onRestartRequested === 'function');
      json(res, 200, Object.assign({ ok: true, restarting }, result));
      if (restarting) {
        setTimeout(() => { try { handle.onRestartRequested(result); } catch (_) {} }, 450);
      }
    } catch (e) {
      json(res, 500, { ok: false, error: e.message, hint: e.hint || null });
    }
    return true;
  }

  if (req.method === 'GET' && route === '/api/v1/chat') {
    // Capability probe only: mode + model. Never any key detail.
    json(res, 200, Object.assign({ ok: true }, CHAT.getCapabilities()));
    return true;
  }

  // AI provider settings (Settings → AI in the editor, `dock ai` on the
  // CLI). The key is stored in the server config file (0600) and NEVER
  // returned in any response — GET only reports hasKey, and POST returns
  // the same public view. Same tenant rule as the other routes: a valid
  // tenant key is required when enforcement is on.
  if (req.method === 'GET' && route === '/api/v1/settings/ai') {
    json(res, 200, Object.assign({ ok: true }, AI.publicSettings()));
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/settings/ai') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    const err = AI.validateAiSettings(body);
    if (err) return fail(res, 400, err), true;
    try {
      AI.writeAiConfig(body);
    } catch (e) {
      // Validation already passed, so a throw here is a server problem
      // (disk full, permissions) — 500, not a bad request.
      return fail(res, 500, 'could not save settings: ' + e.message), true;
    }
    json(res, 200, Object.assign({ ok: true, saved: true }, AI.publicSettings()));
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/settings/ai/test') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    // One read of the config file; both the resolved config and the key
    // come from the same snapshot.
    const fileCfg = AI.readAiConfig();
    // Optional candidate in the body: test these settings WITHOUT saving
    // them. Without a body, test the saved (effective) settings.
    let candidate = AI.resolveProviderConfig({ fileCfg });
    let key = AI.getApiKey({ fileCfg });
    if (body && Object.keys(body).length) {
      const err = AI.validateAiSettings(body);
      if (err) return fail(res, 400, err), true;
      // A candidate tests exactly what the form shows: environment
      // variables are ignored here, or the probe would test different
      // settings than the ones on screen (and report the wrong
      // provider/mode with them).
      candidate = AI.resolveProviderConfig({
        env: {},
        fileCfg: Object.assign({}, fileCfg, body),
      });
      // The candidate key wins for this probe; an empty/absent candidate
      // key falls back to the stored key FOR THE CANDIDATE PROVIDER, so
      // the Settings form can test without retyping a key it never sees
      // — and never borrows another provider's key.
      key = (typeof body.apiKey === 'string' && body.apiKey !== '')
        ? body.apiKey
        : AI.getApiKeyFor(candidate.provider, { fileCfg });
    }
    const probe = await AI.testProvider({ baseUrl: candidate.baseUrl, model: candidate.model, apiKey: key, api: candidate.api });
    json(res, 200, Object.assign({ ok: true }, probe, { provider: candidate.provider, mode: candidate.mode }));
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/chat') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    const message = body && typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) return fail(res, 400, 'message is required'), true;
    if (!body.spec && !body.file && !body.docx_base64) {
      return fail(res, 400, 'body needs {spec} or {file} or {docx_base64} plus {message}'), true;
    }
    let input = { message, history: Array.isArray(body.history) ? body.history : [] };
    if (body.spec) {
      input.spec = body.spec;
    } else if (body.docx_base64) {
      input.docx_base64 = body.docx_base64;
    } else {
      // {file}: path relative to the server cwd; traversal is rejected.
      const rel = String(body.file);
      if (path.isAbsolute(rel)) return fail(res, 400, 'file must be relative to the server working directory'), true;
      const abs = path.resolve(CWD, rel);
      const relCheck = path.relative(CWD, abs);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        return fail(res, 400, 'file escapes the server working directory: ' + rel), true;
      }
      if (!fs.existsSync(abs)) return fail(res, 404, 'file not found: ' + rel), true;
      input.file = abs;
    }
    try {
      const result = await CHAT.handleChat(input);
      if (!result.ok) return fail(res, 422, result.error || 'verify failed', { reply: result.reply, actions_applied: result.actions_applied, verify: result.verify }), true;
      json(res, 200, Object.assign({ ok: true }, result));
    } catch (e) {
      return fail(res, 422, e.message), true;
    }
    return true;
  }

  // Goal endpoint (Fase 1, ticket #4): the same runGoal loop the CLI and
  // dock_generate run — generate → verify → fix → verify until PASS or
  // the iteration limit — and the same final report shape, plus the
  // document as docx_base64 (mirrors POST /api/v1/chat). 200 always
  // carries the loop report; `ok` is the verify verdict, so a loop that
  // stopped at the limit still returns 200 with ok:false and its report.
  // 422 only when nothing could be generated at all (no model/provider).
  if (req.method === 'POST' && route === '/api/v1/goal') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    const goal = body && typeof body.goal === 'string' ? body.goal.trim() : '';
    if (!goal) return fail(res, 400, 'goal is required: { goal: "buatkan faktur untuk ..." }'), true;
    let out = null;
    if (body.file !== undefined && body.file !== null) {
      // {file}: path relative to the server cwd; traversal is rejected.
      const rel = String(body.file);
      if (path.isAbsolute(rel)) return fail(res, 400, 'file must be relative to the server working directory'), true;
      const abs = path.resolve(CWD, rel);
      const relCheck = path.relative(CWD, abs);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        return fail(res, 400, 'file escapes the server working directory: ' + rel), true;
      }
      out = abs;
    }
    let result;
    try {
      result = await GOAL.runGoal({ goal, out, maxIterations: body.max_iterations });
    } catch (e) {
      return fail(res, 422, e.message), true;
    }
    const docx = fs.readFileSync(result.file);
    json(res, 200, Object.assign({}, result, {
      file: path.relative(CWD, result.file),
      docx_base64: docx.toString('base64'),
    }));
    return true;
  }

  // Bind/refresh endpoints (Fase 3, ticket #8): the same bind + refresh
  // the CLI (`dock bind` / `dock refresh`) and the MCP tools
  // (dock_bind / dock_refresh) run, over HTTP — same binding store, same
  // refresh, same automatic re-verification and failure reporting.
  // The target is index-based ({block_index} or {block_index, row, col})
  // because block ids are not persisted in the .docx and this long-lived
  // server assigns fresh ids on every parse, so a REST client cannot
  // address a block by id. The source is the wire shape from ticket #7
  // ({kind, ref, path?|row?, column?}), translated into the CLI's
  // normalizeSource — the validation, and the error messages, are
  // identical on every surface.
  function apiFile(rel) {
    if (path.isAbsolute(rel)) throw new Error('file must be relative to the server working directory');
    const abs = path.resolve(CWD, rel);
    const relCheck = path.relative(CWD, abs);
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      throw new Error('file escapes the server working directory: ' + rel);
    }
    return abs;
  }

  function sourceObjectToOpts(source) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      throw new Error('source is required: {kind: "json"|"csv"|"url"|"command", ref, ...}');
    }
    const opts = { path: source.path, row: source.row, column: source.column };
    if (source.kind === 'json') opts.json = source.ref;
    else if (source.kind === 'csv') opts.csv = source.ref;
    else if (source.kind === 'url') opts.url = source.ref;
    else if (source.kind === 'command') opts.command = source.ref;
    else throw new Error(`unknown source kind: ${source.kind} (use json, csv, url, command)`);
    return opts;
  }

  if (req.method === 'POST' && route === '/api/v1/bind') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    if (!body.file || typeof body.file !== 'string') return fail(res, 400, 'file is required: {file, target, source}'), true;
    if (body.target === undefined || body.target === null) {
      return fail(res, 400, 'target is required: {block_index} or {block_index, row, col}'), true;
    }
    if (typeof body.target !== 'object' || Array.isArray(body.target)) {
      return fail(res, 400, 'target must be an object: {block_index} or {block_index, row, col}'), true;
    }
    if (!body.source) return fail(res, 400, 'source is required: {kind, ref, ...}'), true;
    let abs;
    try { abs = apiFile(String(body.file)); } catch (e) { return fail(res, 400, e.message), true; }
    if (!fs.existsSync(abs)) return fail(res, 404, 'file not found: ' + body.file), true;
    let source;
    try { source = BINDINGS.normalizeSource(sourceObjectToOpts(body.source)); } catch (e) { return fail(res, 400, e.message), true; }
    let result;
    try {
      result = await BINDINGS.bindFile({ file: abs, target: body.target, source });
    } catch (e) { return fail(res, 422, e.message), true; }
    const docx = fs.readFileSync(abs);
    json(res, 200, Object.assign({ ok: true }, result, {
      file: path.relative(CWD, abs),
      docx_base64: docx.toString('base64'),
    }));
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/refresh') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    if (!body.file || typeof body.file !== 'string') return fail(res, 400, 'file is required: {file}'), true;
    let abs;
    try { abs = apiFile(String(body.file)); } catch (e) { return fail(res, 400, e.message), true; }
    if (!fs.existsSync(abs)) return fail(res, 404, 'file not found: ' + body.file), true;
    let result;
    try {
      result = await BINDINGS.refreshFile({ file: abs });
    } catch (e) { return fail(res, 422, e.message), true; }
    const rel = path.relative(CWD, abs);
    if (!result.ok) {
      // Binding errors or a failed re-verification: report the structured
      // result and write nothing — 422, like POST /api/v1/chat on
      // verify FAIL.
      return fail(res, 422, result.errors
        ? `refresh gagal: ${result.errors.length} binding bermasalah`
        : 'refresh gagal: verify FAIL — dokumen tidak ditulis',
      Object.assign({}, result, { file: rel })), true;
    }
    const docx = fs.readFileSync(abs);
    json(res, 200, Object.assign({}, result, {
      file: rel,
      docx_base64: docx.toString('base64'),
    }));
    return true;
  }

  if (req.method === 'GET' && route === '/api/v1/schema') { json(res, 200, B.SCHEMA); return true; }
  if (req.method === 'GET' && route === '/api/v1/openapi.json') { json(res, 200, OPENAPI); return true; }

  if (req.method === 'POST' && route === '/api/v1/render') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    const spec = body && body.spec ? body.spec : body;
    if (!spec || (!Array.isArray(spec.blocks) && !spec.title)) return fail(res, 400, 'body must be a document spec: { title?, blocks: [...] }'), true;
    const fmt = url.searchParams.get('format') || (spec.blocks && spec.blocks.length === 0 ? 'docx' : 'docx');
    try {
      const artifact = await specTo(fmt, spec, { title: spec.title });
      sendArtifact(res, artifact, slug(spec.title, 'document'));
    } catch (e) { return fail(res, 422, e.message), true; }
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/convert') {
    const raw = await readBody(req);
    let src = '', from = url.searchParams.get('from') || 'md', to = url.searchParams.get('to') || 'docx', title = '';
    const ct = String(req.headers['content-type'] || '');
    if (ct.includes('application/json')) {
      let body;
      try { body = parseJsonBody(raw); } catch (e) { return fail(res, 400, e.message), true; }
      src = String(body.content == null ? '' : body.content);
      from = body.from || from;
      to = body.to || to;
      title = body.title || '';
    } else {
      src = raw.toString('utf8');
    }
    if (!src.trim()) return fail(res, 400, 'empty content'), true;
    try {
      const doc = B.parse(src, from, { title });
      const artifact = await specTo(to, doc, { title });
      sendArtifact(res, artifact, slug(title || 'converted', 'converted'));
    } catch (e) { return fail(res, 422, e.message), true; }
    return true;
  }

  // Universal import (lib/import.js — the same pipeline as `dock import`):
  // raw file bytes in, one clean verified .docx out. The format is sniffed
  // from magic bytes; ?filename= supplies the extension fallback (needed
  // for text formats, which carry no magic bytes) and ?from= overrides
  // sniffing outright. Success is the .docx itself, with the import
  // report in X-Dock-* headers; failures are JSON with a stable code.
  if (req.method === 'POST' && route === '/api/v1/import') {
    let raw;
    try { raw = await readBody(req); } catch (e) {
      return fail(res, String(e.message).includes('too large') ? 413 : 400, e.message), true;
    }
    if (!raw.length) return fail(res, 400, 'empty body: POST the file bytes'), true;
    const filename = url.searchParams.get('filename') || IMPORT.DEFAULT_FILENAME;
    const from = url.searchParams.get('from') || undefined;
    const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
    let result;
    try {
      result = await IMPORT.importBytes(raw, { filename, from, force });
    } catch (e) {
      if (e && e.code === 'CONVERTER_MISSING') return fail(res, 501, e.message, { code: e.code }), true;
      if (e && e.code === 'VERIFY_FAILED') {
        return fail(res, 422, e.message, {
          code: e.code,
          verify: e.verify ? { ok: e.verify.ok, checks: e.verify.checks } : null,
        }), true;
      }
      // 400 only for a client error (the import itself failed — bad file,
      // unsupported format, no extractable text). Anything else is a
      // server bug or an environment failure, and must not masquerade
      // as the client's fault.
      if (e && e.code === 'IMPORT_FAILED') return fail(res, 400, e.message, { code: e.code }), true;
      return fail(res, 500, (e && e.message) || 'import failed'), true;
    }
    const base = path.basename(filename, path.extname(filename)) || 'imported';
    res.writeHead(200, {
      'Content-Type': TYPES.docx,
      'Content-Length': result.docBytes.length,
      'Content-Disposition': 'inline; filename="' + slug(base, 'imported') + '.docx"',
      'X-Dock-Format': 'docx',
      'X-Dock-Import-Format': result.format,
      'X-Dock-Import-Via': result.via,
      'X-Dock-Verify': result.verify.ok ? 'PASS' : 'FAIL',
      'X-Dock-Structure': JSON.stringify(result.structure),
      'Cache-Control': 'no-store',
    });
    res.end(result.docBytes);
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/spell') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    if (typeof body.text !== 'string') return fail(res, 400, 'body needs { text }'), true;
    const custom = Array.isArray(body.custom) ? body.custom.slice(0, 2000) : [];
    const out = SPELL.checkText(body.text, { lang: body.lang, custom });
    json(res, 200, Object.assign({ ok: true }, out));
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/translate') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    const texts = body.texts;
    if (!Array.isArray(texts) || !texts.length) return fail(res, 400, 'body needs { texts: [...] }'), true;
    if (texts.length > 300) return fail(res, 400, 'too many paragraphs in one request'), true;
    try {
      const out = await TRANSLATE.translateTexts(texts, { from: body.from, to: body.to });
      json(res, 200, { ok: true, from: body.from || 'id', to: body.to || 'en', texts: out });
    } catch (e) {
      fail(res, e.code === 'NO_KEY' ? 409 : 502, e.message, { code: e.code });
    }
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/merge') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    if (!body.template) return fail(res, 400, 'body needs { template }'), true;
    if (!body.csv && !Array.isArray(body.rows)) return fail(res, 400, 'body needs { csv } or { rows }'), true;
    try {
      const res2 = await MERGE.mergeZip(path.resolve(CWD, body.template), body.rows || body.csv, { namePattern: body.namePattern });
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': res2.zip.length,
        'Content-Disposition': 'inline; filename="merged.zip"',
        'X-Documents': String(res2.count),
      });
      res.end(res2.zip);
    } catch (e) { return fail(res, 422, e.message), true; }
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/compare') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    if (!body.a || !body.b) return fail(res, 400, 'body needs { a, b } file paths'), true;
    try {
      const report = await COMPARE.compareFiles(path.resolve(CWD, body.a), path.resolve(CWD, body.b));
      json(res, 200, Object.assign({ ok: true }, report));
    } catch (e) { return fail(res, 404, e.message), true; }
    return true;
  }

  if (req.method === 'GET' && route === '/api/v1/prompts') {
    const files = PROMPTS.filter((f) => fs.existsSync(path.join(PROMPT_DIR, f)))
      .map((f) => ({ name: f, bytes: fs.statSync(path.join(PROMPT_DIR, f)).size, url: '/api/v1/prompts/' + f }));
    json(res, 200, { ok: true, prompts: files });
    return true;
  }

  if (req.method === 'GET' && route.startsWith('/api/v1/prompts/')) {
    const name = decodeURIComponent(route.slice('/api/v1/prompts/'.length));
    if (!PROMPTS.includes(name)) return fail(res, 404, 'unknown prompt: ' + name), true;
    const file = path.join(PROMPT_DIR, name);
    if (!fs.existsSync(file)) return fail(res, 404, 'prompt not packaged: ' + name), true;
    const body = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Length': body.length });
    res.end(body);
    return true;
  }

  if (req.method === 'GET' && route === '/api/v1/templates') {
    json(res, 200, { ok: true, templates: T.list() });
    return true;
  }

  if (req.method === 'POST' && route.startsWith('/api/v1/templates/')) {
    const name = route.slice('/api/v1/templates/'.length);
    let body = {};
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    try {
      const spec = T.get(name, body);
      const fmt = url.searchParams.get('format') || body.format || 'docx';
      const artifact = await specTo(fmt, spec, { title: spec.title });
      sendArtifact(res, artifact, slug(spec.title || name, name));
    } catch (e) { return fail(res, 404, e.message), true; }
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/batch') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    const docs = Array.isArray(body.documents) ? body.documents : [];
    if (!docs.length) return fail(res, 400, 'documents[] is empty'), true;
    if (docs.length > 100) return fail(res, 413, 'max 100 documents per batch'), true;
    const fmt = body.format || 'docx';
    try {
      const entries = new Map();
      const names = new Set();
      for (let i = 0; i < docs.length; i++) {
        const d = docs[i] || {};
        const art = await specTo(fmt, d.spec || d, { title: d.spec && d.spec.title });
        let name = slug(d.name || (d.spec && d.spec.title) || 'document-' + (i + 1), 'document-' + (i + 1));
        while (names.has(name)) name += '-2';
        names.add(name);
        entries.set(name + '.' + art.ext, Buffer.isBuffer(art.body) ? art.body : Buffer.from(String(art.body), 'utf8'));
      }
      const zip = Buffer.from(await B.DK.zip.writeZip(entries));
      res.writeHead(200, {
        'Content-Type': TYPES.zip,
        'Content-Length': zip.length,
        'Content-Disposition': 'inline; filename="dock-batch.zip"',
      });
      res.end(zip);
    } catch (e) { return fail(res, 422, e.message), true; }
    return true;
  }

  if (req.method === 'GET' && route === '/api/v1/doc-api/methods') {
    const RPC = require('./rpc');
    json(res, 200, { ok: true, methods: RPC.METHODS });
    return true;
  }

  if (req.method === 'POST' && route === '/api/v1/doc-api') {
    let body;
    try { body = parseJsonBody(await readBody(req)); } catch (e) { return fail(res, 400, e.message), true; }
    const RPC = require('./rpc');
    if (!globalThis.__dockHttpRpc) globalThis.__dockHttpRpc = new Map();
    const wsKey = req.dockWorkspace || process.env.DOCK_WORKSPACE || process.cwd();
    let rpc = globalThis.__dockHttpRpc.get(wsKey);
    if (!rpc) {
      rpc = RPC.createDispatcher({ workspace: wsKey });
      globalThis.__dockHttpRpc.set(wsKey, rpc);
    }
    const resp = await rpc.handleRequest({
      jsonrpc: '2.0',
      id: body.id !== undefined ? body.id : 1,
      method: body.method,
      params: body.params || {},
    });
    json(res, resp.error ? (resp.error.code === -32601 ? 404 : 422) : 200, resp);
    return true;
  }

  fail(res, 404, 'unknown API route: ' + req.method + ' ' + p);
  return true;
}

module.exports = { handle, VERSION };
