export type DocumentMode = 'editing' | 'suggesting' | 'viewing';
export type ChangeMode = 'direct' | 'tracked';
export type FieldLock = 'unlocked' | 'sdtLocked' | 'contentLocked' | 'sdtContentLocked';
export type TableStyle = 'grid' | 'striped' | 'executive' | 'clean' | 'minimal';

export interface Target {
  kind: 'textRange' | 'block' | 'table' | 'field' | 'trackedChange' | 'comment' | 'bookmark';
  blockId?: string;
  tableId?: string;
  tag?: string;
  id?: string;
  commentId?: number;
  name?: string;
  start?: number;
  end?: number;
  revision: number;
}

export interface Receipt {
  ok: boolean;
  status: string;
  operation: string;
  previousRevision: number;
  revision: number;
  detail: string;
  affectedBlocks?: string[];
  changeMode?: ChangeMode;
  [key: string]: unknown;
}

export interface QueryMatchSpec {
  select: {
    type: 'text' | 'paragraph' | 'heading' | 'table' | 'field' | 'trackedChange' | 'comment' | 'bookmark';
    pattern?: string;
    regex?: boolean;
    caseSensitive?: boolean;
    style?: string;
    tag?: string;
    name?: string;
    author?: string;
    kind?: 'insert' | 'delete';
    includeResolved?: boolean;
  };
  require?: 'all' | 'first' | 'single';
}

export interface QueryResult {
  revision: number;
  count: number;
  items: Array<{ matchKind: string; target: Target; [key: string]: unknown }>;
}

export declare class DockDocument {
  filePath: string | null;
  readonly revision: number;
  readonly mode: DocumentMode;
  readonly author: string;
  readonly query: { match(spec: QueryMatchSpec): QueryResult };
  readonly trackChanges: {
    list(): Array<Record<string, unknown>>;
    get(id: string): Record<string, unknown> | null;
    decide(opts: { id?: string; target?: Target; decision: 'accept' | 'reject'; allowStale?: boolean }): Receipt;
    acceptAll(): Receipt;
    rejectAll(): Receipt;
  };
  readonly comments: {
    list(opts?: { includeResolved?: boolean }): Array<Record<string, unknown>>;
    add(opts: { blockId?: string; target?: Target; text: string; author?: string }): Receipt;
    reply(opts: { commentId: number; text: string; author?: string }): Receipt;
    resolve(opts: { commentId: number; resolved?: boolean; author?: string }): Receipt;
    delete(opts: { commentId: number }): Receipt;
  };
  readonly fields: {
    list(): Array<Record<string, unknown>>;
    get(tag: string): Record<string, unknown> | null;
    set(tag: string, value: string, opts?: { changeMode?: ChangeMode; author?: string; force?: boolean }): Receipt;
    create(opts: { blockId: string; tag: string; alias?: string; lock?: FieldLock; value?: string }): Receipt;
    lock(tag: string, lockMode: FieldLock): Receipt;
  };
  readonly tables: {
    list(): Array<Record<string, unknown>>;
    getCell(opts: { tableId: string; row: number; col: number }): Record<string, unknown>;
    setCell(opts: { tableId: string; row: number; col: number; text: string; changeMode?: ChangeMode }): Receipt;
    addRow(opts: { tableId: string; afterRow?: number; cells?: string[] }): Receipt;
    deleteRow(opts: { tableId: string; row: number }): Receipt;
    addColumn(opts: { tableId: string; afterCol?: number; cells?: string[] }): Receipt;
    deleteColumn(opts: { tableId: string; col: number }): Receipt;
    applyStyle(opts: { tableId: string; style: TableStyle }): Receipt;
  };
  readonly bookmarks: {
    list(): Array<Record<string, unknown>>;
    add(opts: { blockId: string; name: string }): Receipt;
    remove(opts: { name: string }): Receipt;
  };
  readonly watermark: {
    get(): Record<string, unknown> | null;
    set(opts: { text: string; color?: string; opacity?: number; diagonal?: boolean; fontSize?: number }): Receipt;
    remove(): Receipt;
  };
  readonly history: {
    beginGroup(): { groupId: string };
    endGroup(handle?: { groupId: string }): { closed: boolean; groupId?: string; recorded?: boolean };
    undo(): Receipt;
    redo(): Receipt;
    status(): { canUndo: boolean; canRedo: boolean; undoDepth: number; redoDepth: number; activeGroup: string | null };
  };
  readonly export: {
    toDocx(): Promise<Uint8Array>;
    toPdf(opts?: { title?: string; author?: string }): Uint8Array;
    toHtml(): string;
    toMarkdown(): string;
    toText(): string;
    toJson(): Record<string, unknown>;
  };

  setMode(mode: DocumentMode): { ok: boolean; mode: DocumentMode };
  setAuthor(author: string): { ok: boolean; author: string };
  replace(opts: { target: Target; text: string; changeMode?: ChangeMode; author?: string; allowStale?: boolean }): Receipt;
  insert(opts: { target?: Target; afterBlockId?: string; position?: 'before' | 'after' | 'end'; text?: string; markdown?: string; html?: string; style?: string; changeMode?: ChangeMode }): Receipt;
  delete(opts: { target: Target; changeMode?: ChangeMode; author?: string; allowStale?: boolean }): Receipt;
  format(opts: { target: Target; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; color?: string; size?: number; font?: string; highlight?: string; jc?: string; style?: string }): Receipt;
  plan(ops: Array<Record<string, unknown>>): { ok: boolean; valid: boolean; revision: number; steps: unknown[]; errors: unknown[] };
  applyPlan(ops: Array<Record<string, unknown>>): Receipt;
  compareWith(other: string | Buffer | Uint8Array | DockDocument, opts?: { author?: string }): Promise<Receipt>;
  renderTemplate(data: Record<string, unknown>, opts?: { keepUnresolved?: boolean }): Receipt & { replacements: number; expandedLoops: number; unresolvedTags: string[] };
  readonly seal: {
    sign(opts?: { signer?: string; note?: string; privateKeyPem?: string; publicKeyPem?: string }): Receipt & { seal: Record<string, unknown>; privateKeyPem?: string };
    verify(opts?: { publicKeyPem?: string }): { sealed: boolean; valid: boolean; intact: boolean; algorithm?: string; signatureValid?: boolean; signer?: string; signedAt?: string; summary: string };
    get(): Record<string, unknown> | null;
    canonicalDigest(): string;
  };
  stats(): Record<string, unknown>;
  capabilities(): Record<string, unknown>;
  toBuffer(): Promise<Buffer>;
  save(opts?: string | { out?: string }): Promise<{ ok: boolean; out?: string; bytes: number; buffer?: Buffer; revision: number }>;
}

export declare class DockClient {
  constructor(opts?: { user?: { name: string; email?: string }; author?: string; documentMode?: DocumentMode });
  connect(): Promise<this>;
  create(opts?: { title?: string; paragraphs?: string[]; page?: 'A4' | 'Letter'; documentMode?: DocumentMode; author?: string }): Promise<DockDocument>;
  open(input: string | Buffer | Uint8Array | { doc: string | Buffer | Uint8Array }, opts?: { documentMode?: DocumentMode; author?: string }): Promise<DockDocument>;
  importFile(inputFile: string, outFile?: string, opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  verify(filePath: string): Promise<Record<string, unknown>>;
  capabilities(): Record<string, unknown>;
  dispose(): Promise<void>;
}

export declare function createAgentToolkit(opts?: {
  provider?: 'openai' | 'anthropic' | 'vercel' | 'generic';
  enforceChangeMode?: ChangeMode;
}): {
  provider: string;
  enforceChangeMode: ChangeMode | null;
  tools: Array<Record<string, unknown>>;
  dispatch(doc: DockDocument, name: string, args?: Record<string, unknown>): unknown;
  systemPrompt: string;
};
