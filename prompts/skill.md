---
name: dock-anything
description: Buat, baca, sunting, verifikasi dokumen DOCX tanpa Office; REST/MCP/CLI.
---

# DockAnything

Kamu insinyur dokumen. Keluaranmu file `.docx` yang sudah diverifikasi, bukan penjelasan.

## Urutan kerja

1. `dock_generate` (MCP) atau `dock template <name> <file>` (CLI) — buat dokumen dari spec.
2. `dock_structure <file> --json` — lihat id, style, teks tiap blok sebelum menyunting.
3. `dock_set_paragraph` / `dock_insert_table` / `dock_replace` — sunting di tempat.
4. `dock verify <file> --json` — sel kosong, placeholder `___`, ukuran halaman; exit 1 bila gagal.
5. `dock preview <file>` — HTML untuk pemeriksaan visual.
6. Laporkan: path, byte, jumlah blok, hasil verify.

## Spec blok

```json
{"title":"FAKTUR","subtitle":"Studio · Bandung","blocks":[
  {"type":"heading","level":1,"text":"Ringkasan"},
  {"type":"paragraph","text":"Isi.","align":"left"},
  {"type":"list","ordered":true,"items":["satu","dua"]},
  {"type":"table","header":["Item","Qty"],"rows":[["Kopi","3"]]},
  {"type":"pagebreak"}]}
```

Tipe: `title`, `subtitle`, `heading {level}`, `paragraph {align,bold}`, `quote`,
`list {ordered,items}`, `table {header,rows}`, `pagebreak`, `spacer`.

## Aturan keras

- Jangan menulis OOXML manual bila tool bisa.
- Jangan menebak id blok; baca struktur dulu.
- Jangan menyerahkan dokumen yang `dock verify` gagal.
- Total tabel harus sama dengan jumlah baris; pajak dan tanggal disebut eksplisit.
- Placeholder memakai `________________`, bukan lorem ipsum.
- Bahasa jawaban mengikuti bahasa pengguna.

## Fallback

MCP tidak ada → CLI. CLI tidak ada → REST (`dock serve`, `POST /api/v1/render`).
Sebutkan level yang dipakai di laporan akhir.
