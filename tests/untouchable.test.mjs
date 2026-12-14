import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DockClient, engine } = require('../index.js');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('Pillar 1: Pure-JS Zero-Dependency Native PDF 1.4 Writer (multi-page, table, watermark, signature, seal)', async () => {
  const client = await new DockClient({ author: 'PDF Tester' }).connect();
  const paragraphs = [];
  for (let i = 1; i <= 42; i++) {
    paragraphs.push(`Clause ${i}: Every party shall comply with all obligations under this Master Services Agreement without external containers or LibreOffice.`);
  }
  const doc = await client.create({ title: 'Untouchable PDF Contract', paragraphs, page: 'A4' });
  doc.insert({
    afterBlockId: doc.model.blocks[2].id,
    markdown: '| Deliverable | Qty | Fee |\n| --- | --- | --- |\n| Core Engine | 1 | $0 (MIT) |\n| Pure-JS PDF | 1 | Included |',
  });
  const tbl = doc.tables.list()[0];
  doc.tables.applyStyle({ tableId: tbl.id, style: 'executive' });
  doc.fields.create({ blockId: doc.model.blocks[doc.model.blocks.length - 1].id, tag: 'sig_exec', alias: 'Authorized Signatory', fieldType: 'signature' });
  doc.fields.set('sig_exec', { signer: 'Budi Santoso' });
  doc.watermark.set({ text: 'CONFIDENTIAL', color: '#94a3b8', opacity: 0.25, diagonal: true });
  doc.seal.sign({ signer: 'General Counsel', note: 'Verified PDF export' });

  const pdf = doc.export.toPdf({ title: 'Untouchable PDF Contract' });
  assert.ok(pdf instanceof Uint8Array, 'export.toPdf returns Uint8Array');
  assert.ok(pdf.length > 2500, 'PDF has substantial content');

  const ascii = Buffer.from(pdf).toString('latin1');
  assert.ok(ascii.startsWith('%PDF-1.4\n'), 'Starts with %PDF-1.4 header');
  assert.ok(ascii.includes('xref\n'), 'Contains valid xref table');
  assert.ok(ascii.includes('trailer\n'), 'Contains trailer');
  assert.ok(ascii.trimEnd().endsWith('%%EOF'), 'Ends with %%EOF');

  const pageMatches = ascii.match(/\/Type \/Page\b/g) || [];
  assert.ok(pageMatches.length >= 2, `Auto-paginated across multiple pages (got ${pageMatches.length})`);
  assert.ok(ascii.includes('CONFIDENTIAL'), 'Watermark rendered into PDF stream');
  assert.ok(ascii.includes('Sealed by General Counsel'), 'Cryptographic seal digest rendered in PDF footer');
  assert.ok(ascii.includes('Authorized Signatory') && ascii.includes('Signed by Budi Santoso'), 'Signed signature card rendered into PDF');
  await client.dispose();
});

test('Pillar 2A: Enterprise Mail-Merge Template Engine ({{a.b}}, split runs, table row #each, block #each, #if/#unless + OOXML validation)', async () => {
  const client = await new DockClient({ author: 'MailMerge Ops' }).connect();
  const doc = await client.create({
    title: 'Agreement for {{client.name}}',
    paragraphs: [
      'Prepared for {{client.name}} located in {{client.address.city}}.',
      '{{#if includeWarranty}}Standard 24-month enterprise warranty applies.{{/if}}{{#unless waived}} Liability cap active.{{/unless}}',
      '{{#each clauses}}',
      'Clause: {{title}} — {{body}}',
      '{{/each}}',
    ],
  });

  // Deliberately split a mustache tag across 3 runs to test cross-run coalescing
  doc.model.blocks[1].runs = [
    { text: 'Prepared for {{', bold: true },
    { text: 'client.name', bold: true },
    { text: '}} located in {{client.address.city}}.' },
  ];

  // Add a table with a template row {{#each items}}...{{/each}}
  doc.insert({
    afterBlockId: doc.model.blocks[2].id,
    markdown: '| Item | Qty | Price |\n| --- | --- | --- |\n| {{#each items}}{{name}} | {{qty}} | {{price}}{{/each}} |',
  });
  const tbl = doc.tables.list()[0];
  doc.tables.applyStyle({ tableId: tbl.id, style: 'executive' });

  const res = doc.renderTemplate({
    client: { name: 'PT Nusantara Teknologi', address: { city: 'Jakarta' } },
    includeWarranty: true,
    waived: false,
    items: [
      { name: 'Engine License', qty: 1, price: '$0' },
      { name: 'Native Binary SDK', qty: 6, price: 'Included' },
      { name: 'Pure-JS PDF Writer', qty: 1, price: 'Included' },
    ],
    clauses: [
      { title: 'Confidentiality', body: 'Survives 3 years.' },
      { title: 'Governing Law', body: 'Republic of Indonesia.' },
    ],
  });

  assert.equal(res.ok, true);
  assert.ok(res.replacements >= 10, `Performed replacements: ${res.replacements}`);
  assert.equal(res.expandedLoops, 2, 'Expanded both table row loop and block loop');

  const txt = doc.export.toText();
  assert.ok(txt.includes('Agreement for PT Nusantara Teknologi'));
  assert.ok(txt.includes('Prepared for PT Nusantara Teknologi located in Jakarta.'));
  assert.ok(txt.includes('Standard 24-month enterprise warranty applies.'));
  assert.ok(txt.includes('Liability cap active.'));
  assert.ok(txt.includes('Native Binary SDK'));
  assert.ok(txt.includes('Pure-JS PDF Writer'));
  assert.ok(txt.includes('Clause: Governing Law — Republic of Indonesia.'));
  assert.ok(!txt.includes('{{'), 'Zero leftover template tags');

  const outTbl = doc.tables.list()[0];
  assert.equal(outTbl.rows, 4, 'Header row + 3 expanded data rows');

  // Save and validate OOXML ZIP + XML via Python
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-mm-'));
  const outPath = path.join(tmpDir, 'merged.docx');
  await doc.save(outPath);
  const pyCheck = execFileSync('python3', ['-c', `
import zipfile, xml.etree.ElementTree as ET, sys
with zipfile.ZipFile(sys.argv[1]) as z:
    for n in z.namelist():
        if n.endswith('.xml') or n.endswith('.rels'):
            ET.fromstring(z.read(n))
    doc_xml = z.read('word/document.xml').decode('utf-8')
    assert 'PT Nusantara Teknologi' in doc_xml
    assert 'Native Binary SDK' in doc_xml
print('OOXML_VALID')
`, outPath], { encoding: 'utf8' }).trim();
  assert.equal(pyCheck, 'OOXML_VALID');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  await client.dispose();
});

test('Pillar 2B: Tamper-Evident Cryptographic Audit Seal (Ed25519 + SHA-256, round-trip & tamper detection)', async () => {
  const client = await new DockClient({ author: 'Security Officer' }).connect();
  const doc = await client.create({
    title: 'Audited Financial Report',
    paragraphs: ['Total Revenue: USD 12,500,000', 'Audit Status: Unqualified Opinion'],
  });

  const signed = doc.seal.sign({ signer: 'CFO Budi', note: 'Board Approved' });
  assert.equal(signed.ok, true);
  assert.equal(signed.seal.algorithm, 'Ed25519+SHA-256');
  assert.ok(signed.seal.digest.length === 64, '64-hex SHA-256 digest');
  assert.ok(signed.seal.signature && signed.seal.publicKeyPem, 'Ed25519 signature & public key embedded');

  // Save to disk, reopen fresh, and verify seal survives DOCX round-trip
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-seal-'));
  const sealedPath = path.join(tmpDir, 'sealed.docx');
  await doc.save(sealedPath);

  const reopened = await client.open(sealedPath);
  const v1 = reopened.seal.verify();
  assert.equal(v1.sealed, true);
  assert.equal(v1.valid, true);
  assert.equal(v1.intact, true);
  assert.equal(v1.signatureValid, true);
  assert.equal(v1.signer, 'CFO Budi');

  // Tamper with 1 number in the document -> seal MUST fail immediately!
  const hit = reopened.query.match({ select: { type: 'text', pattern: '12,500,000' }, require: 'first' });
  reopened.replace({ target: hit.items[0].target, text: '99,500,000' });
  const v2 = reopened.seal.verify();
  assert.equal(v2.sealed, true);
  assert.equal(v2.valid, false);
  assert.equal(v2.intact, false);
  assert.ok(v2.summary.includes('TAMPER DETECTED'), `Expected tamper alert, got: ${v2.summary}`);

  fs.rmSync(tmpDir, { recursive: true, force: true });
  await client.dispose();
});

test('Pillar 3: SaaS Security Hardening (ZIP-bomb rejection, XML XXE/DOCTYPE rejection, depth cap)', async () => {
  // 1. XML XXE / DOCTYPE attack
  assert.throws(() => {
    engine.xml.parseXml('<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document>&xxe;</w:document>');
  }, (err) => err && err.code === 'XML_SECURITY');

  // 2. XML billion-nesting depth bomb (> 256 levels)
  const deepXml = '<a>'.repeat(270) + 'x' + '</a>'.repeat(270);
  assert.throws(() => {
    engine.xml.parseXml(deepXml);
  }, (err) => err && err.code === 'XML_SECURITY');

  // 3. Synthetic ZIP bomb (> 150:1 deflate compression ratio on > 1 MB entry)
  const rawZeros = Buffer.alloc(2 * 1024 * 1024, 0); // 2 MB of zeros compresses to ~2 KB (>1000:1 ratio!)
  const comp = zlib.deflateRawSync(rawZeros);
  const nameBuf = Buffer.from('bomb.xml');
  const crc = 0; // doesn't matter; size/ratio guard fires before inflate
  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(8, 8); // deflate
  lfh.writeUInt32LE(crc, 14);
  lfh.writeUInt32LE(comp.length, 18);
  lfh.writeUInt32LE(rawZeros.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);

  const cdh = Buffer.alloc(46);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(8, 10);
  cdh.writeUInt32LE(crc, 16);
  cdh.writeUInt32LE(comp.length, 20);
  cdh.writeUInt32LE(rawZeros.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt32LE(0, 42);

  const cdOffset = lfh.length + nameBuf.length + comp.length;
  const cdSize = cdh.length + nameBuf.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  const bombZip = Buffer.concat([lfh, nameBuf, comp, cdh, nameBuf, eocd]);
  await assert.rejects(async () => {
    await engine.zip.readZip(new Uint8Array(bombZip));
  }, (err) => err && err.code === 'ZIP_BOMB');
});

test('Pillar 5: Native SEA Binary (dist/dock-rpc) works directly from Python 3, Ruby 3.4, and Java 21 (ZERO Node.js)', (t) => {
  const seaBin = path.join(ROOT, 'dist', process.platform === 'win32' ? 'dock-rpc.exe' : 'dock-rpc');
  if (!fs.existsSync(seaBin)) {
    t.skip('dist/dock-rpc not built in this environment (run npm run build:binary on Node >= 25.5)');
    return;
  }

  const env = { ...process.env, DOCK_BIN: seaBin };

  // 1. Python 3 end-to-end against native SEA binary: Mail-Merge -> Seal -> Verify -> Pure-JS PDF
  const pyOut = execFileSync('python3', ['-c', `
import sys
sys.path.insert(0, 'sdk/python')
from dock_anything import DockClient
with DockClient() as c:
    doc = c.create(title="Hello {{user}}", paragraphs=["Amount: {{amt}}"])
    mm = doc.render_template({"user": "Python SEA", "amt": "$0 MIT"})
    assert mm["ok"] and mm["replacements"] == 2
    assert "Hello Python SEA" in doc.export_text()
    s = doc.seal_sign(signer="Python Auditor")
    assert s["ok"]
    v = doc.seal_verify()
    assert v["valid"] and v["intact"]
    pdf = doc.export_pdf()
    assert pdf.startswith(b"%PDF-1.4") and pdf.rstrip().endswith(b"%%EOF")
    print("PYTHON_SEA_OK", len(pdf))
`], { cwd: ROOT, env, encoding: 'utf8' }).trim();
  assert.ok(pyOut.startsWith('PYTHON_SEA_OK '), `Python SEA output: ${pyOut}`);

  // 2. Ruby 3.4 end-to-end against native SEA binary
  const rbOut = execFileSync('ruby', ['-I', 'sdk/ruby', '-r', 'dock_anything', '-e', `
DockAnything::Client.open do |c|
  doc = c.create(title: 'Hello {{user}}', paragraphs: ['Plan: {{plan}}'])
  doc.render_template(data: { user: 'Ruby SEA', plan: 'Enterprise MIT' })
  raise 'merge fail' unless doc.export_text.include?('Hello Ruby SEA')
  doc.seal_sign(signer: 'Ruby Auditor')
  v = doc.seal_verify
  raise 'seal fail' unless v['valid'] && v['intact']
  pdf = doc.export_pdf
  raise 'pdf fail' unless pdf.start_with?('%PDF-1.4') && pdf.strip.end_with?('%%EOF')
  puts "RUBY_SEA_OK #{pdf.bytesize}"
end
`], { cwd: ROOT, env, encoding: 'utf8' }).trim();
  assert.ok(rbOut.startsWith('RUBY_SEA_OK '), `Ruby SEA output: ${rbOut}`);

  // 3. Java 21 end-to-end against native SEA binary
  const tmpJava = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-java-sea-'));
  const runnerSrc = path.join(tmpJava, 'SeaVerify.java');
  fs.writeFileSync(runnerSrc, String.raw`
public class SeaVerify {
    public static void main(String[] args) throws Exception {
        try (DockAnything client = new DockAnything()) {
            String ping = client.callRaw("system.ping", "{}");
            if (!ping.contains("\"pong\":true")) throw new RuntimeException("ping failed: " + ping);
            String created = client.callRaw("doc.create", "{\"title\":\"Java {{mode}}\",\"paragraphs\":[\"Zero Node\"]}");
            String docId = DockAnything.extractJsonString(created, "docId");
            String mm = client.callRaw("doc.renderTemplate", "{\"docId\":" + DockAnything.quote(docId) + ",\"data\":{\"mode\":\"SEA Native\"}}");
            if (!mm.contains("\"ok\":true")) throw new RuntimeException("merge failed: " + mm);
            String seal = client.callRaw("doc.seal.sign", "{\"docId\":" + DockAnything.quote(docId) + ",\"signer\":\"Java Auditor\"}");
            if (!seal.contains("\"ok\":true")) throw new RuntimeException("seal failed: " + seal);
            String ver = client.callRaw("doc.seal.verify", "{\"docId\":" + DockAnything.quote(docId) + "}");
            if (!ver.contains("\"valid\":true")) throw new RuntimeException("verify failed: " + ver);
            String pdf = client.callRaw("doc.export", "{\"docId\":" + DockAnything.quote(docId) + ",\"format\":\"pdf\"}");
            String b64 = DockAnything.extractJsonString(pdf, "bytesBase64");
            byte[] raw = java.util.Base64.getDecoder().decode(b64);
            String head = new String(raw, 0, 8, java.nio.charset.StandardCharsets.ISO_8859_1);
            if (!head.equals("%PDF-1.4")) throw new RuntimeException("bad pdf header: " + head);
            System.out.println("JAVA_SEA_OK " + raw.length);
        }
    }
}
`);
  execFileSync('javac', ['-d', tmpJava, path.join(ROOT, 'sdk/java/DockAnything.java'), runnerSrc], { cwd: ROOT });
  const javaOut = execFileSync('java', ['-cp', tmpJava, 'SeaVerify'], { cwd: ROOT, env, encoding: 'utf8' }).trim();
  fs.rmSync(tmpJava, { recursive: true, force: true });
  assert.ok(javaOut.startsWith('JAVA_SEA_OK '), `Java SEA output: ${javaOut}`);
});
