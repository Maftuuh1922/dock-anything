/*
 * Multi-Language Zero-Container Tests:
 *   1. `dock rpc` stdio JSON-RPC 2.0 direct
 *   2. HTTP POST /api/v1/doc-api
 *   3. Real Python 3 SDK (`sdk/python/dock_anything.py`) — stdio + HTTP
 *   4. Real Ruby 3 SDK (`sdk/ruby/dock_anything.rb`) — stdio
 *   5. Real Java 21 SDK (`sdk/java/DockAnything.java`) — compile + run stdio
 *   6. Zero-server standalone bundle (`dist/dock-anything.standalone.js`)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-multilang-'));
const PORT = 4391;
const BASE = `http://127.0.0.1:${PORT}`;
let srv;

function hasBin(name) {
  try {
    execFileSync('which', [name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)], {
    stdio: 'ignore',
    cwd: tmp,
    env: { ...process.env, DOCK_WORKSPACE: tmp },
  });
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/api/v1/health');
      if (r.ok) break;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(() => {
  if (srv) srv.kill();
});

test('HTTP POST /api/v1/doc-api exposes full Document API contract', async () => {
  const m = await (await fetch(BASE + '/api/v1/doc-api/methods')).json();
  assert.equal(m.ok, true);
  assert.ok(m.methods.includes('doc.query.match'));
  assert.ok(m.methods.includes('doc.fields.set'));

  const rpc = async (method, params = {}) => {
    const r = await fetch(BASE + '/api/v1/doc-api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const j = await r.json();
    assert.ok(!j.error, 'RPC error: ' + JSON.stringify(j.error));
    return j.result;
  };

  const created = await rpc('doc.create', { title: 'HTTP Test', paragraphs: ['Net 60 days'] });
  const hits = await rpc('doc.query.match', { docId: created.docId, select: { type: 'text', pattern: 'Net 60' }, require: 'first' });
  const rep = await rpc('doc.replace', { docId: created.docId, target: hits.items[0].target, text: 'Net 30', changeMode: 'tracked' });
  assert.equal(rep.ok, true);
  const md = await rpc('doc.export', { docId: created.docId, format: 'markdown' });
  assert.match(md.content, /Net 30 days/);
});

test('Python 3 SDK (zero pip deps, zero containers) — stdio + HTTP end-to-end', (t) => {
  if (!hasBin('python3')) { t.skip('python3 not installed'); return; }
  const outDocx = path.join(tmp, 'python-contract.docx');
  const script = `
import sys, zipfile, xml.etree.ElementTree as ET
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'sdk', 'python'))})
from dock_anything import DockClient, DockError

# 1. Zero-container stdio mode (no server, no port)
with DockClient(author="Python Counsel") as client:
    assert client.ping()["pong"] is True
    doc = client.create(
        title="Software License Agreement",
        paragraphs=["Client: [Client]", "Payment due in 60 days."],
        mode="suggesting",
    )
    hits = doc.query_match({"type": "text", "pattern": "60 days"}, require="first")
    receipt = doc.replace(hits["items"][0]["target"], "30 days")
    assert receipt["changeMode"] == "tracked"
    changes = doc.list_tracked_changes()
    assert len(changes) == 2

    # Content Control field + lock
    p_hits = doc.query_match({"type": "paragraph", "pattern": "[Client]"}, require="first")
    block_id = p_hits["items"][0]["blockId"]
    doc.create_field(block_id, "client_name", alias="Client Name")
    doc.set_field("client_name", "Acme Nusantara", change_mode="direct")
    doc.lock_field("client_name", "sdtContentLocked")
    try:
        doc.set_field("client_name", "Hacked")
        raise AssertionError("locked field must fail")
    except DockError as e:
        assert e.code == "FIELD_LOCKED"

    # Threaded comment + watermark
    c = doc.add_comment("Confirm payment term", block_id=block_id)
    doc.reply_comment(c["commentId"], "Confirmed by CFO")
    doc.set_watermark("CONFIDENTIAL")

    saved = doc.save(${JSON.stringify(outDocx)})
    assert saved["ok"] is True

# Verify saved OOXML package natively in Python
with zipfile.ZipFile(${JSON.stringify(outDocx)}) as z:
    assert z.testzip() is None
    for n in z.namelist():
        if n.endswith(".xml") or n.endswith(".rels"):
            ET.fromstring(z.read(n))

# 2. HTTP mode against running server
with DockClient(url=${JSON.stringify(BASE)}) as http_client:
    d2 = http_client.create(paragraphs=["Hello over HTTP"])
    assert "Hello over HTTP" in d2.export_text()

print("PYTHON_SDK_OK")
`;
  const out = execFileSync('python3', ['-c', script], { encoding: 'utf8' });
  assert.match(out, /PYTHON_SDK_OK/);
  assert.ok(fs.existsSync(outDocx));
});

test('Ruby 3 SDK (zero gems, zero containers) — stdio end-to-end', (t) => {
  if (!hasBin('ruby')) { t.skip('ruby not installed'); return; }
  const outDocx = path.join(tmp, 'ruby-contract.docx');
  const script = `
require ${JSON.stringify(path.join(ROOT, 'sdk', 'ruby', 'dock_anything.rb'))}

DockAnything::Client.open(author: 'Ruby Legal') do |client|
  raise 'ping failed' unless client.ping['pong']
  doc = client.create(title: 'NDA Ruby', paragraphs: ['Term is 2 years.'], mode: 'suggesting')
  hits = doc.query_match(select: { type: 'text', pattern: '2 years' }, require: 'first')
  rec = doc.replace(target: hits['items'][0]['target'], text: '5 years')
  raise 'expected tracked' unless rec['changeMode'] == 'tracked'
  doc.set_watermark(text: 'DRAFT')
  doc.save(out: ${JSON.stringify(outDocx)})
  raise 'missing 5 years' unless doc.export_markdown.include?('5 years')
end
puts 'RUBY_SDK_OK'
`;
  const out = execFileSync('ruby', ['-e', script], { encoding: 'utf8' });
  assert.match(out, /RUBY_SDK_OK/);
  assert.ok(fs.existsSync(outDocx));
});

test('Java 21 SDK (zero jars, zero containers) — compile & run stdio end-to-end', (t) => {
  if (!hasBin('javac') || !hasBin('java')) { t.skip('javac/java not installed'); return; }
  const javaDir = path.join(tmp, 'java-test');
  fs.mkdirSync(javaDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'sdk', 'java', 'DockAnything.java'), path.join(javaDir, 'DockAnything.java'));
  const outDocx = path.join(tmp, 'java-contract.docx');
  const mainSrc = `
import java.util.List;
public class Main {
  public static void main(String[] args) throws Exception {
    try (DockAnything dock = new DockAnything(null, List.of("node", ${JSON.stringify(path.join(ROOT, 'bin', 'dock.js'))}, "rpc"))) {
      String ping = dock.callRaw("system.ping", "{}");
      if (!ping.contains("\\"pong\\":true")) throw new RuntimeException("ping failed: " + ping);
      String created = dock.callRaw("doc.create", "{\\"title\\":\\"Java Report\\",\\"paragraphs\\":[\\"Revenue grew 40%.\\"]}");
      String docId = DockAnything.extractJsonString(created, "docId");
      dock.callRaw("doc.watermark.set", "{\\"docId\\":" + DockAnything.quote(docId) + ",\\"text\\":\\"INTERNAL\\"}");
      dock.callRaw("doc.save", "{\\"docId\\":" + DockAnything.quote(docId) + ",\\"out\\":" + DockAnything.quote(${JSON.stringify(outDocx)}) + "}");
      String md = dock.callRaw("doc.export", "{\\"docId\\":" + DockAnything.quote(docId) + ",\\"format\\":\\"markdown\\"}");
      if (!md.contains("Revenue grew 40%")) throw new RuntimeException("export failed: " + md);
      System.out.println("JAVA_SDK_OK");
    }
  }
}
`;
  fs.writeFileSync(path.join(javaDir, 'Main.java'), mainSrc);
  execFileSync('javac', ['DockAnything.java', 'Main.java'], { cwd: javaDir });
  const out = execFileSync('java', ['-cp', javaDir, 'Main'], { encoding: 'utf8' });
  assert.match(out, /JAVA_SDK_OK/);
  assert.ok(fs.existsSync(outDocx));
});

test('Standalone browser bundle (zero server, single JS file) is valid & served', async () => {
  const bundlePath = path.join(ROOT, 'dist', 'dock-anything.standalone.js');
  assert.ok(fs.existsSync(bundlePath), 'dist/dock-anything.standalone.js must exist');
  const res = await fetch(BASE + '/dock-anything.standalone.js');
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.ok(body.includes('DockAnythingEditor'));
  assert.ok(body.includes('dock-anything-editor'));
  assert.ok(body.includes('data-dock-theme') && body.includes('dock-ruler') && body.includes('dock-watermark'));
});
