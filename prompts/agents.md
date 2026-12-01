# AGENTS.md — DockAnything

Dokumen di repo ini dibuat dan disunting lewat DockAnything, bukan lewat Office.

## Aturan

1. Buat dokumen baru dengan `dock_generate` (MCP) atau `dock template` (CLI) — jangan menulis OOXML manual.
2. `dock_structure <file> --json` sebelum menyunting; jangan menebak id blok.
3. Setelah mengubah, `dock verify <file> --json`; jangan serahkan dokumen yang gagal.
4. Sebelum mengirim, `dock preview <file>` dan baca HTML-nya.
5. Jangan menimpa dokumen pengguna tanpa membaca strukturnya dulu.
6. Angka harus konsisten: total = jumlah baris, pajak disebutkan, tanggal sesuai permintaan.

## Perintah

```bash
dock template invoice out.docx --title "PT Senja"
dock structure out.docx --json
dock verify out.docx --json
dock preview out.docx
dock serve 8000          # editor + REST: /api/v1/render?format=docx|html|md|json
dock mcp                 # 15 tool MCP
dock kit .               # tulis ulang file ini + SKILL.md + .mcp.json
```

## Spec blok

```json
{"title":"Judul","blocks":[
  {"type":"heading","level":1,"text":"Bagian"},
  {"type":"paragraph","text":"Isi."},
  {"type":"table","header":["A","B"],"rows":[["1","2"]]}]}
```

Tipe: `title`, `subtitle`, `heading {level}`, `paragraph {align,bold}`, `list {ordered,items}`,
`table {header,rows}`, `pagebreak`, `spacer`.
