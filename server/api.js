#!/usr/bin/env node
/*
 * DockAnything REST API — "REST for documents".
 *
 *   GET  /api/v1/health            service + engine info
 *   GET  /api/v1/schema            JSON Schema for the block spec
 *   GET  /api/v1/openapi.json      OpenAPI 3.1 description
 *   POST /api/v1/render            spec  -> docx | html | md | json
 *   POST /api/v1/convert           md|csv|html|txt -> docx | html | md
 *   POST /api/v1/batch             many specs -> one .zip
 *   GET  /api/v1/prompts           ready-to-use agent prompts
 *   GET  /api/v1/prompts/<name>    one prompt as markdown
 *   GET  /api/v1/templates         the eight built-in templates
 *   POST /api/v1/templates/<name>  render one template -> docx | html | md | json
 *
 * No dependencies: Node http + the in-repo OOXML engine.
 */
'use strict';

const B = require('./blocks');
const T = require('./templates');
const PDF = require('./pdf');
const fs = require('node:fs');
const path = require('node:path');

const PROMPT_DIR = path.join(__dirname, '..', 'prompts');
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

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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
  if (fmt === 'pdf') {
    const html = B.toHtml(spec, opts);
    const bytes = await PDF.htmlToPdf(html);
    return { type: 'application/pdf', body: Buffer.from(bytes), ext: 'pdf' };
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

const OPENAPI = {
  openapi: '3.1.0',
  info: {
    title: 'DockAnything API',
    version: VERSION,
    description: 'One JSON document spec in; DOCX, HTML, Markdown or normalised JSON out. Own OOXML engine, zero dependencies.',
    license: { name: 'MIT' },
  },
  servers: [{ url: '/api/v1' }],
  paths: {
    '/health': { get: { responses: { 200: { description: 'Service info' } } } },
    '/schema': { get: { responses: { 200: { description: 'Block spec JSON Schema' } } } },
    '/render': {
      post: {
        summary: 'Render a document spec to a file',
        parameters: [{ name: 'format', in: 'query', schema: { enum: ['docx', 'html', 'md', 'json', 'pdf'] } }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Document' } } } },
        responses: { 200: { description: 'Rendered file' }, 400: { description: 'Bad spec' } },
      },
    },
    '/convert': {
      post: {
        summary: 'Convert markdown, CSV, HTML or text into a document',
        parameters: [
          { name: 'from', in: 'query', schema: { enum: ['md', 'csv', 'html', 'txt'] } },
          { name: 'to', in: 'query', schema: { enum: ['docx', 'html', 'md', 'json'] } },
        ],
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { content: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, title: { type: 'string' } } } }, 'text/plain': { schema: { type: 'string' } } } },
        responses: { 200: { description: 'Converted file' } },
      },
    },
    '/batch': {
      post: {
        summary: 'Render many documents into one zip',
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { format: { type: 'string' }, documents: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, spec: { $ref: '#/components/schemas/Document' } } } } } } } } },
        responses: { 200: { description: 'application/zip' } },
      },
    },
  },
  components: { schemas: { Document: B.SCHEMA } },
};

async function handle(req, res, url) {
  const p = url.pathname;
  if (!p.startsWith('/api/')) return false;

  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
  const route = p.replace(/\/+$/, '');

  if (route === '/api' || route === '/api/v1') {
    json(res, 200, {
      ok: true, name: 'dock-anything', version: VERSION,
      endpoints: ['GET /api/v1/health', 'GET /api/v1/schema', 'GET /api/v1/openapi.json', 'GET /api/v1/prompts', 'GET /api/v1/templates', 'POST /api/v1/render', 'POST /api/v1/convert', 'POST /api/v1/batch'],
    });
    return true;
  }

  if (req.method === 'GET' && route === '/api/v1/health') {
    const formats = ['docx', 'html', 'md', 'json'];
    if (PDF.findChrome()) formats.push('pdf');
    json(res, 200, { ok: true, version: VERSION, engine: 'ooxml', dependencies: 0, formats, chrome: PDF.findChrome() || null });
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

  fail(res, 404, 'unknown API route: ' + req.method + ' ' + p);
  return true;
}

module.exports = { handle, VERSION };
