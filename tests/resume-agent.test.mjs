/*
 * "AI edits a resume" proof: drives the MCP server exactly like an agent would.
 * Run: node tests/resume-agent.test.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-resume-'));
fs.copyFileSync(path.join(ROOT, 'examples', 'resume.docx'), path.join(ws, 'resume.docx'));

const child = spawn('node', [path.join(ROOT, 'server', 'mcp.js')], {
  env: { ...process.env, DOCK_WORKSPACE: ws },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let buf = '';
const pending = new Map();
let nextId = 1;
child.stdout.on('data', (c) => {
  buf += c.toString();
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

const rpc = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++;
  const timer = setTimeout(() => reject(new Error('timeout ' + method)), 15000);
  pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
});

const tool = async (name, args) => {
  const res = await rpc('tools/call', { name, arguments: args });
  const text = res.result.content[0].text;
  if (res.result.isError) throw new Error(text);
  return JSON.parse(text);
};

try {
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: { name: 'resume-test', version: '1' } });

  const opened = await tool('dock_open', { file: 'resume.docx' });
  check('agent opens the resume', opened.paragraphs > 10, `${opened.paragraphs} paragraphs`);

  const structure = await tool('dock_structure', { id: opened.id });
  const headings = structure.blocks.filter((b) => b.type === 'paragraph' && b.style === 'Heading1');
  check('agent sees the CV sections', headings.length >= 4,
    headings.map((h) => h.text).join(' / '));

  // 1. tailor the headline
  const r1 = await tool('dock_replace', {
    id: opened.id, find: 'Product Designer · Jakarta', replace: 'Lead Product Designer · Jakarta',
  });
  check('agent rewrites the headline', r1.replacements === 1);

  // 2. add a new achievement bullet under the current role
  const roleIdx = structure.blocks.findIndex((b) => /Tokopedia/.test(b.text || ''));
  const roleBlock = structure.blocks[roleIdx];
  const inserted = await tool('dock_insert_paragraph', {
    id: opened.id, after_block_id: roleBlock.id,
    text: 'Menyusun OKR desain kuartalan dan memantau metrik adopsi design system.',
  });
  await tool('dock_set_list', { id: opened.id, block_id: inserted.inserted_block_id, kind: 'bullet' });
  check('agent inserts a bullet achievement', !!inserted.inserted_block_id);

  // 3. restyle a section heading
  const eduHead = structure.blocks.find((b) => b.text === 'Pendidikan' && b.style === 'Heading1');
  if (eduHead) {
    await tool('dock_set_paragraph', { id: opened.id, block_id: eduHead.id, style: 'Heading2' });
  }

  // 4. update the summary with an AI-flavoured edit, tracked
  const r2 = await tool('dock_replace', {
    id: opened.id, find: '6 tahun', replace: '7 tahun', tracked: true, author: 'AI-Recruiter',
  });
  check('agent edits with tracked change', r2.replacements === 1 && r2.tracked === true);

  const saved = await tool('dock_save', { id: opened.id });
  check('agent saves the resume', saved.bytes > 2000, `${saved.bytes} bytes`);

  const text = await tool('dock_read', { id: opened.id });
  check('edited text present',
    text.text.includes('Lead Product Designer') &&
    text.text.includes('OKR desain kuartalan') &&
    text.text.includes('7 tahun'));
} catch (err) {
  check('resume agent run', false, String((err && err.stack) || err).slice(0, 600));
} finally {
  child.kill('SIGTERM');
}

// validate the saved file from outside the agent
try {
  const { execFileSync } = await import('node:child_process');
  const py = execFileSync('python3', ['-c', `
import zipfile, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
d = z.read('word/document.xml').decode()
xml.dom.minidom.parseString(d)
assert 'Lead Product Designer' in d
assert 'OKR desain kuartalan' in d
assert 'w:ins ' in d and 'AI-Recruiter' in d
assert 'w:numPr' in d
print('resume valid: headline + bullet + tracked change persisted')
`, path.join(ws, 'resume.docx')], { encoding: 'utf8' }).trim();
  check('saved resume validates (python)', true, py);
} catch (e) {
  check('saved resume validates (python)', false, String(e.stdout || e.message).slice(0, 300));
}

const bad = results.filter((r) => !r.ok);
console.log(`=== RESUME: ${results.length - bad.length}/${results.length} passed ===`);
console.log('workspace:', ws);
process.exit(bad.length ? 1 : 0);