# Prompt siap tempel per tugas

Semua prompt di bawah mengasumsikan agent punya akses ke DockAnything (MCP, CLI, atau REST).
Tempel apa adanya, lalu ganti bagian dalam `[ ]`.

## 1. Faktur

```text
Buat faktur untuk [PT Senja], nomor INV/2026/12/014, tanggal 1 Desember 2026, jatuh tempo
15 Desember 2026. Isi: desain dokumen Rp1.500.000, implementasi editor Rp3.500.000,
integrasi MCP 2 x Rp750.000. PPN 11%. Pakai DockAnything (`dock template invoice` atau
`dock_generate`), verifikasi dengan `dock verify`, lalu laporkan path dan hasil verify.
```

## 2. Surat resmi

```text
Buat surat keterangan kerja untuk [Budi Santoso], NIK [3171...], alamat [Bandung].
Kop DockAnything Studio, nomor 042/DK/XII/2026, tanggal 1 Desember 2026, tanda tangan
Kepala Studio. Gunakan template `surat`, isi placeholder yang belum diketahui dengan
garis bawah, lalu `dock verify`.
```

## 3. Laporan

```text
Susun laporan mingguan periode [24-30 November 2026] dengan bagian: ringkasan, capaian
(3 poin), kendala, rencana. Pakai `dock template laporan`, ubah isinya lewat
`dock_set_paragraph`, verifikasi, dan tampilkan preview HTML.
```

## 4. CV

```text
Buat CV satu halaman untuk [nama], [peran], [kota]. Bagian: ringkasan, pengalaman
(2 entri), pendidikan, keterampilan (5 poin). Pakai template `cv`, jangan mengarang
pengalaman yang tidak diberikan; kosongkan dengan garis bawah.
```

## 5. Edit dokumen yang sudah ada

```text
Buka [kontrak.docx]. Pindai strukturnya, ganti semua "[NAMA PIHAK KEDUA]" menjadi
"[PT Contoh]", tambahkan pasal "Pasal 5 — Force Majeure" setelah pasal 4, lalu verifikasi
dan laporkan blok yang berubah.
```

## 6. Konversi massal

```text
Ubah semua file .md di folder [docs/] menjadi .docx memakai API batch
(POST /api/v1/batch) atau perintah per file, lalu laporkan jumlah file, total byte,
dan hasil verify untuk tiap file.
```

## 7. Audit dokumen

```text
Audit [laporan.docx]: cari sel tabel kosong, placeholder "___", total yang tidak sama
dengan jumlah baris, dan tanggal yang tidak konsisten. Keluarkan tabel temuan dengan
nomor blok dan rekomendasi perbaikan. Jangan mengubah file sebelum aku setujui.
```

## 8. Agent kit untuk repo baru

```text
Jalankan `dock kit .` di repo ini, lalu jelaskan tiga file yang dihasilkan dan cara
memakai `dock generate` untuk membuat dokumen pertama.
```
