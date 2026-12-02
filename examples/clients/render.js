// Minimal DockAnything client (Node.js 18+ — fetch is built in).
// Usage: node render.js [base-url] [output.docx]
//   DOCK_API_KEY=dk_... node render.js   (against a server with tenant keys)
const fs = require('node:fs');

const BASE = (process.argv[2] || process.env.DOCK_API_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
const OUT = process.argv[3] || 'output.docx';

const spec = {
  title: 'Kontrak Contoh',
  blocks: [
    { type: 'heading', level: 1, text: 'Kontrak Contoh' },
    { type: 'paragraph', text: 'Dokumen ini dibuat lewat DockAnything REST API.' },
  ],
};

async function main() {
  const headers = { 'content-type': 'application/json' };
  if (process.env.DOCK_API_KEY) headers.Authorization = 'Bearer ' + process.env.DOCK_API_KEY;
  const res = await fetch(BASE + '/api/v1/render', {
    method: 'POST',
    headers,
    body: JSON.stringify(spec),
  });
  if (!res.ok) throw new Error('render failed: ' + res.status + ' ' + (await res.text()));
  const bytes = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(OUT, bytes);
  console.log(`wrote ${OUT} (${bytes.length} bytes)`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
