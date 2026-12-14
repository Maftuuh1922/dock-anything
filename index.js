/*
 * DockAnything — Headless Node.js SDK & Agent Toolkit (Zero Dependencies, MIT).
 *
 * The same OOXML engine that powers the browser editor, CLI, REST API, MCP,
 * and JSON-RPC bridge (`dock rpc`) for Python, PHP, Go, Ruby, Java, and Rust.
 *
 *   const { DockClient, createAgentToolkit } = require('dock-anything');
 *   const client = new DockClient({ user: { name: 'Legal AI' } });
 *   const doc = await client.open('./contract.docx', { documentMode: 'suggesting' });
 *   const hits = doc.query.match({ select: { type: 'text', pattern: '60 days' }, require: 'first' });
 *   const receipt = doc.replace({ target: hits.items[0].target, text: '30 days' });
 *   await doc.save({ out: './contract-reviewed.docx' });
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;

function loadEngine() {
  if (!globalThis.DockAnything || !globalThis.DockAnything.api) {
    for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js', 'pdf-writer.js', 'doc-api.js']) {
      // eslint-disable-next-line no-new-func
      new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
    }
  }
  return globalThis.DockAnything;
}

const DK = loadEngine();

class DockDocument {
  constructor(session, meta = {}) {
    this._session = session;
    this.filePath = meta.filePath || null;
  }

  get model() { return this._session.model; }
  get revision() { return this._session.revision; }
  get mode() { return this._session.mode; }
  get author() { return this._session.author; }
  get query() { return this._session.query; }
  get trackChanges() { return this._session.trackChanges; }
  get comments() { return this._session.comments; }
  get fields() { return this._session.fields; }
  get tables() { return this._session.tables; }
  get bookmarks() { return this._session.bookmarks; }
  get watermark() { return this._session.watermark; }
  get history() { return this._session.history; }
  get seal() { return this._session.seal; }
  get export() { return this._session.export; }

  setMode(mode) { return this._session.setMode(mode); }
  setAuthor(author) { return this._session.setAuthor(author); }
  on(fn) { return this._session.on(fn); }
  replace(opts) { return this._session.replace(opts); }
  insert(opts) { return this._session.insert(opts); }
  delete(opts) { return this._session.delete(opts); }
  format(opts) { return this._session.format(opts); }
  plan(ops) { return this._session.plan(ops); }
  applyPlan(ops) { return this._session.applyPlan(ops); }
  renderTemplate(data, opts) { return this._session.renderTemplate(data, opts); }
  stats() { return this._session.stats(); }
  capabilities() { return this._session.capabilities(); }

  async compareWith(other, opts = {}) {
    let input = other;
    if (typeof other === 'string') input = new Uint8Array(fs.readFileSync(path.resolve(other)));
    else if (other instanceof DockDocument) input = other.model;
    return this._session.compareWith(input, opts);
  }

  async toBuffer() {
    const bytes = await this._session.export.toDocx();
    return Buffer.from(bytes);
  }

  async save(opts = {}) {
    const outPath = typeof opts === 'string' ? opts : (opts.out || this.filePath);
    const bytes = await this.toBuffer();
    if (outPath) {
      const abs = path.resolve(outPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const tmp = abs + '.tmp-' + process.pid + '-' + Date.now();
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, abs);
      this.filePath = abs;
      return { ok: true, out: abs, bytes: bytes.length, revision: this.revision };
    }
    return { ok: true, bytes: bytes.length, buffer: bytes, revision: this.revision };
  }
}

class DockClient {
  constructor(opts = {}) {
    this.user = opts.user || { name: opts.author || 'DockAnything' };
    this.defaultMode = opts.documentMode || opts.mode || 'editing';
    this._docs = new Set();
  }

  async connect() { return this; }

  async create(opts = {}) {
    const session = DK.api.create({
      title: opts.title,
      paragraphs: opts.paragraphs,
      page: opts.page,
      author: opts.author || this.user.name,
      documentMode: opts.documentMode || opts.mode || this.defaultMode,
    });
    const doc = new DockDocument(session);
    this._docs.add(doc);
    return doc;
  }

  async open(input, opts = {}) {
    let bytes;
    let filePath = null;
    if (typeof input === 'string') {
      filePath = path.resolve(input);
      bytes = new Uint8Array(fs.readFileSync(filePath));
    } else if (input && typeof input === 'object' && input.doc) {
      return this.open(input.doc, Object.assign({}, opts, input));
    } else if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
      bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    } else {
      throw new Error('DockClient.open expects a file path, Buffer, Uint8Array, or { doc }');
    }
    const session = await DK.api.open(bytes, {
      author: opts.author || this.user.name,
      documentMode: opts.documentMode || opts.mode || this.defaultMode,
    });
    const doc = new DockDocument(session, { filePath });
    this._docs.add(doc);
    return doc;
  }

  async importFile(inputFile, outFile, opts = {}) {
    const IMPORT = require('./lib/import.js');
    return IMPORT.importFile(inputFile, outFile, opts);
  }

  async verify(filePath) {
    const VERIFY = require('./lib/verify.js');
    return VERIFY.verifyFile(filePath);
  }

  capabilities() {
    return DK.api.create().capabilities();
  }

  async dispose() {
    this._docs.clear();
  }
}

// --- Zero-dependency LLM Agent Toolkit (OpenAI / Anthropic / Vercel AI SDK) -

const AGENT_TOOL_SPECS = [
  {
    name: 'doc_query',
    description: 'Query the document for text, paragraphs, headings, tables, fields (content controls), tracked changes, comments, or bookmarks. Returns model-native targets bound to the current revision.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['text', 'paragraph', 'heading', 'table', 'field', 'trackedChange', 'comment', 'bookmark'] },
        pattern: { type: 'string' },
        regex: { type: 'boolean' },
        caseSensitive: { type: 'boolean' },
        tag: { type: 'string' },
        require: { type: 'string', enum: ['all', 'first', 'single'] },
      },
      required: ['type'],
    },
  },
  {
    name: 'doc_replace',
    description: 'Replace content at a target returned by doc_query. Returns a mutation receipt.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'object' },
        text: { type: 'string' },
        changeMode: { type: 'string', enum: ['direct', 'tracked'] },
      },
      required: ['target', 'text'],
    },
  },
  {
    name: 'doc_insert',
    description: 'Insert text, Markdown, or HTML blocks before/after a target or at the end of the document.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'object' },
        position: { type: 'string', enum: ['before', 'after', 'end'] },
        text: { type: 'string' },
        markdown: { type: 'string' },
        html: { type: 'string' },
        style: { type: 'string' },
        changeMode: { type: 'string', enum: ['direct', 'tracked'] },
      },
    },
  },
  {
    name: 'doc_delete',
    description: 'Delete text or a block at a target returned by doc_query.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'object' },
        changeMode: { type: 'string', enum: ['direct', 'tracked'] },
      },
      required: ['target'],
    },
  },
  {
    name: 'doc_field_set',
    description: 'Fill a DOCX content control (SDT field) by tag while respecting locks.',
    inputSchema: {
      type: 'object',
      properties: {
        tag: { type: 'string' },
        value: { type: 'string' },
        changeMode: { type: 'string', enum: ['direct', 'tracked'] },
      },
      required: ['tag', 'value'],
    },
  },
  {
    name: 'doc_comment_add',
    description: 'Attach a review comment thread to a block or target.',
    inputSchema: {
      type: 'object',
      properties: {
        blockId: { type: 'string' },
        target: { type: 'object' },
        text: { type: 'string' },
      },
      required: ['text'],
    },
  },
  {
    name: 'doc_track_decide',
    description: 'Accept or reject an individual tracked change by id.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        decision: { type: 'string', enum: ['accept', 'reject'] },
      },
      required: ['id', 'decision'],
    },
  },
  {
    name: 'doc_table_op',
    description: 'Inspect or modify a table: list, getCell, setCell, addRow, deleteRow, addColumn, deleteColumn, applyStyle.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'getCell', 'setCell', 'addRow', 'deleteRow', 'addColumn', 'deleteColumn', 'applyStyle'] },
        tableId: { type: 'string' },
        row: { type: 'number' },
        col: { type: 'number' },
        text: { type: 'string' },
        cells: { type: 'array', items: { type: 'string' } },
        style: { type: 'string' },
      },
      required: ['action'],
    },
  },
];

function createAgentToolkit(opts = {}) {
  const provider = opts.provider || 'generic';
  const enforceChangeMode = opts.enforceChangeMode || null;

  const tools = AGENT_TOOL_SPECS.map((spec) => {
    if (provider === 'openai') {
      return {
        type: 'function',
        function: { name: spec.name, description: spec.description, parameters: spec.inputSchema },
      };
    }
    if (provider === 'anthropic') {
      return { name: spec.name, description: spec.description, input_schema: spec.inputSchema };
    }
    return { name: spec.name, description: spec.description, inputSchema: spec.inputSchema };
  });

  function dispatch(doc, name, args = {}) {
    const cm = enforceChangeMode || args.changeMode;
    switch (name) {
      case 'doc_query':
        return doc.query.match({
          select: {
            type: args.type, pattern: args.pattern, regex: args.regex,
            caseSensitive: args.caseSensitive, tag: args.tag,
          },
          require: args.require || 'all',
        });
      case 'doc_replace':
        return doc.replace(Object.assign({}, args, cm ? { changeMode: cm } : {}));
      case 'doc_insert':
        return doc.insert(Object.assign({}, args, cm ? { changeMode: cm } : {}));
      case 'doc_delete':
        return doc.delete(Object.assign({}, args, cm ? { changeMode: cm } : {}));
      case 'doc_field_set':
        return doc.fields.set(args.tag, args.value, cm ? { changeMode: cm } : {});
      case 'doc_comment_add':
        return doc.comments.add(args);
      case 'doc_track_decide':
        return doc.trackChanges.decide(args);
      case 'doc_table_op':
        if (args.action === 'list') return doc.tables.list();
        return doc.tables[args.action](Object.assign({}, args, cm ? { changeMode: cm } : {}));
      default:
        throw new Error('Unknown toolkit tool: ' + name);
    }
  }

  return {
    provider,
    enforceChangeMode,
    tools,
    dispatch,
    systemPrompt:
      'You edit DOCX documents via DockAnything Document API tools. Always follow Query -> Target -> Mutate -> Receipt: ' +
      'call doc_query first to obtain fresh targets, pass returned targets to mutation tools, and verify each receipt.' +
      (enforceChangeMode === 'tracked' ? ' All edits are automatically recorded as tracked changes for human review.' : ''),
  };
}

module.exports = {
  DockClient,
  DockDocument,
  createAgentToolkit,
  DK,
  engine: DK,
};
