# Contoh hasil import — dari run nyata

Dokumen sumber: `contoh.docx` (10 blok: 1 heading level-1, 2 heading level-2,
1 list 3 item, 1 tabel 2 baris) dibuat dengan `dock generate`, lalu diubah ke
PDF dan ODT oleh LibreOffice, lalu diimpor kembali dengan `dock import`.
Angka di bawah adalah output nyata dari run tersebut (LibreOffice terinstal,
branch `feat/universal-import`), bukan angka karangan.

## PDF — `dock import contoh.pdf contoh-pdf.docx --json`

```json
{"ok": true, "format": "pdf", "via": "libreoffice", "bytes": 7641, "verify": true, "structure": {"blocks": 18, "paragraphs": 18, "headings": {"1": 0, "2": 0, "3": 0}, "lists": 0, "tables": 0, "images": 0}, "renderer": "LibreOffice"}
```

Teks hasil konversi (`dock text contoh-pdf.docx`):

```text
Laporan Contoh Import
Ringkasan
Dokumen ini dibuat untuk contoh hasil import.
Daftar
•
Satu
•
Dua
•
Tiga
Tabel
Barang
Banyak
Kopi
3
Roti
2
Penutup yang rapi.
```

**Yang dipertahankan:** semua teks, urut bacaan. **Yang hilang (jujur):** PDF
tidak menyimpan struktur — heading jadi paragraf biasa, list jadi baris teks
dengan bullet "•", tabel jadi baris teks. Verify: **PASS**.

## ODT — `dock import contoh.odt contoh-odt.docx --json`

```json
{"ok": true, "format": "odt", "via": "libreoffice", "bytes": 6528, "verify": true, "structure": {"blocks": 10, "paragraphs": 15, "headings": {"1": 1, "2": 2, "3": 0}, "lists": 1, "tables": 1, "images": 0}, "renderer": "LibreOffice"}
```

Teks hasil konversi (`dock text contoh-odt.docx`): sama dengan PDF di atas,
minus bullet "•" — dan strukturnya utuh: 1 heading level-1, 2 heading level-2,
1 list, 1 tabel. Verify: **PASS**.

## Cara mereproduksi

```bash
dock generate spec.json contoh.docx
soffice --headless --convert-to pdf --outdir . contoh.docx
soffice --headless --convert-to odt --outdir . contoh.docx
dock import contoh.pdf contoh-pdf.docx --json
dock import contoh.odt contoh-odt.docx --json
dock text contoh-pdf.docx
```
