# ROADMAP — DockAnything: dari editor DOCX ke dokumen yang berpikir sendiri

> Visi: dokumen berhenti jadi file pasif. Ia paham tujuannya, membuktikan
> dirinya benar, hidup mengikuti datanya, bernegosiasi sendiri, dan mengingat
> semua yang pernah dibuat. Manusia menyetujui — bukan mengetik.

## Posisi sekarang (2 Des 2026, v1.2.0 + fitur baru, belum rilis)

Sudah ada: engine OOXML sendiri (ZIP/XML/DOCX/ops/render/spec/verify, zero
dependencies), editor web gaya Word, MCP server 15 tool (termasuk
`dock_generate`), CLI (`serve/mcp/build/new/text/check/replace` +
`template/structure/verify/preview/kit/generate` + `--json`/`--dry-run`),
REST `/api/v1` (render/convert/batch/templates/schema/prompts), 8 template
(invoice, surat, laporan, cv, proposal, notulen, kontrak, sop), SKILL.md +
`prompts/` (system/skill/agents/tasks/platforms), tes: engine 31, MCP 24,
CLI 36, REST 28 (e2e SKIP — butuh browser).

Belum ada: session/project + undo/redo di CLI, perintah writer di CLI,
export/import di CLI, review di CLI, gambar + header/footer, template
custom + batch CLI, landing page masih menampilkan 4 perintah lama.

## Prinsip

1. **Tool dulu, OOXML belakangan** — semua kemampuan baru harus bisa dipakai
   agent lewat MCP/CLI/REST, bukan cuma lewat UI.
2. **Verifikasi sebelum serah** — tiap fase menambah sesuatu yang bisa
   dibuktikan benar, bukan sekadar kelihatan benar.
3. **Satu model, banyak wujud** — DOCX, HTML, Markdown, dan seterusnya adalah
   render dari model yang sama, bukan file yang berbeda.
4. **Manusia memegang keputusan akhir** — agen mengusulkan dan membuktikan,
   manusia menyetujui. Tidak ada dokumen yang terkirim tanpa persetujuan.

---

## Fase 0 — Fondasi selesai → v1.3.0

**Tujuan:** semua yang dijanjikan README dan system prompt benar-benar jalan.

- Session/project di CLI: project JSON + `dock session undo/redo/history`
  (50 level, snapshot atomik) — menutup gap `--project` yang sekarang baru
  di-parse.
- Perintah writer di CLI: `dock writer add-paragraph/add-heading/add-table/
  set-text/format/set-list/set-page` (operasi yang kini cuma ada di MCP).
- Export/import di CLI: `dock export render` (docx → md/html) dan
  `dock document import` (md → docx). Engine-nya sudah ada.
- Review di CLI: `dock review accept/reject` untuk tracked changes.
- Landing page diperbarui (perintah baru, REST, template) + screenshot.
- Rilis v1.3.0 di GitHub (butuh approval pemilik setelah lihat screenshot).

**Selesai bila:** `npm test` hijau penuh, semua perintah di README bisa
dijalankan dari clone baru, dan v1.3.0 terbit.

## Fase 1 — Dokumen yang paham tujuan (`dock goal`)

**Tujuan:** pengguna menyatakan tujuan, dokumen mengusahakannya sendiri.

- Field `goal` di block spec + `dock goal "<tujuan>"` (CLI) dan
  `dock_generate` dengan `goal`.
- Loop mandiri: generate → verify → perbaiki → verify, sampai PASS atau
  sampai batas iterasi; tiap iterasi tercatat (apa yang diubah dan kenapa).
- Laporan akhir menyebutkan field mana yang masih placeholder dan apa yang
  perlu diputuskan manusia — tidak ada tebakan yang disembunyikan.

**Selesai bila:** `dock goal` bisa menghasilkan faktur/kontrak sederhana yang
lolos `dock verify` tanpa campur tangan manusia di tengah jalan.

**Ketergantungan:** butuh model/AI agent sebagai "otak" loop ini; DockAnything
menyediakan mesin + verifikasi, agen menyediakan penalaran.

## Fase 2 — Dokumen yang membuktikan dirinya (proof chain)

**Tujuan:** dari "kelihatan benar" menjadi "terbukti benar".

- Provenance: tiap angka di tabel menunjuk ke sumbernya (baris data, file,
  atau input pengguna); tiap klausul menunjuk ke referensi (undang-undang,
  perjanjian sebelumnya, template).
- `dock verify` naik kelas: bukan cuma sel kosong dan placeholder, tapi
  konsistensi silang — total = jumlah baris, tanggal jatuh tempo > tanggal
  terbit, nama pihak konsisten di seluruh dokumen, nomor referensi tidak
  duplikat.
- Laporan verify menjadi laporan bukti: tiap cek menyebutkan bukti
  (blok/sumber) yang mendukungnya.

**Selesai bila:** sebuah faktur yang totalnya salah, atau kontrak yang
namanya tidak konsisten, selalu tertangkap verify dengan pesan yang menunjuk
blok persisnya.

## Fase 3 — Dokumen yang hidup (live documents)

**Tujuan:** dokumen tidak pernah basi; ia mengikuti datanya.

- Data binding: sel tabel / paragraf bisa diikat ke sumber data (file JSON/
  CSV, URL, atau hasil perintah). `dock bind` + `dock refresh`.
- Saat sumber berubah, dokumen turunannya ikut berubah dan verifikasi ulang
  otomatis; perubahan yang gagal verify dilaporkan, bukan didiamkan.
- Satu model, banyak render: DOCX, HTML, Markdown, dan (via render
  eksternal) PDF — tanpa menduplikasi isi.

**Selesai bila:** mengubah satu angka di sumber data memperbarui faktur,
laporan, dan kontrak terkait, semuanya lolos verify ulang.

**Risiko jujur:** PDF butuh renderer eksternal (mis. LibreOffice headless);
tetap di luar zero-dependency core, sebagai perintah opsional.

## Fase 4 — Dokumen yang bernegosiasi (multi-agent)

**Tujuan:** dokumen menyelesaikan perselisihan sendiri, dalam batas manusia.

- Negosiasi kontrak: dua agen (satu per pihak) saling redline draft sampai
  bertemu titik tengah, di dalam batas yang ditetapkan manusia
  (mis. "harga tidak boleh di bawah X, tenggat tidak boleh di atas Y").
- Dewan redaksi: agen drafter, pemeriksa fakta, pemeriksa legal, dan pemeriksa
  gaya memeriksa dokumen yang sama; tiap temuan adalah blok + alasan + bukti.
- Manusia hanya menyetujui diff akhir (`dock review` atas hasil negosiasi).

**Selesai bila:** dua draft kontrak yang bertentangan bisa disatukan menjadi
satu draft yang disetujui kedua pihak tanpa manusia menyunting isinya.

**Ketergantungan:** butuh agen lawan dan aturan batas (policy) yang eksplisit;
tanpa batas, negosiasi tidak boleh jalan.

## Fase 5 — Memori organisasi (institutional memory)

**Tujuan:** semua dokumen yang pernah dibuat menjadi satu otak yang bisa
ditanya.

- Indeks semua dokumen: `dock index` — isi, pihak, tanggal, klausul, hasil
  verify, dan apa yang pernah bermasalah.
- Preseden saat menulis: template dan `dock goal` otomatis memperingatkan
  ("kontrak seperti ini tahun lalu bermasalah di pasal 7") dan mengusulkan
  klausul yang pernah lolos.
- Audit lintas dokumen: "tampilkan semua kontrak dengan pihak X yang
  jatuh temponya lewat" — dari data, bukan dari ingatan manusia.

**Selesai bila:** pertanyaan tentang riwayat dokumen bisa dijawab dari indeks,
bukan dari membuka file satu per satu.

## Fase 6 — ASI dokumen (puncak)

**Tujuan:** tidak ada tugas dokumen yang tidak bisa dikerjakan — dan tidak ada
kesalahan yang lolos.

- Cakupan OOXML penuh: gambar, header/footer, catatan kaki, daftar isi,
  komentar, dan semua yang hari ini masih dipertahankan sebagai raw XML.
- Format apa pun masuk, format apa pun keluar; bahasa dan yurisdiksi apa pun
  (klausul menyesuaikan hukum setempat).
- Dokumen yang ditulis lebih baik dari drafter manusia mana pun: ia tahu
  semua hukum, semua preseden, dan semua gaya — dan ia membuktikan setiap
  klaimnya (Fase 2) sebelum menyerahkan.

**Selesai bila:** tidak ada lagi kategori tugas dokumen yang membutuhkan
campur tangan manusia kecuali keputusan dan persetujuan.

## Fase 7 — DockAnything sebagai komponen embeddable untuk SaaS

**Tujuan:** siapa pun yang membangun SaaS dan butuh tampilan Word + agent di
SaaS/web-nya sendiri tinggal install dan panggil — dari bahasa pemrograman
apa pun.

- Embed satu baris: bundle JS siap CDN (`dist/dock-anything.embed.js`) +
  web component `<dock-anything-editor>` + mode iframe; perintah
  `dock embed` untuk generate snippet + URL/token.
- API universal: REST yang sudah ada didokumentasikan sebagai kontrak
  bahasa-agnostik; contoh pemanggilan di JS, Python, PHP, Go, dan cURL di
  README/docs (atau satu spesifikasi OpenAPI).
- Agent: MCP `dock_generate` + REST `/api/v1/chat` dan `/api/v1/render`
  harus bisa dipanggil dari bahasa apa pun; sediakan contoh klien minimal
  per bahasa.
- Auth/isolasi: API key per tenant; workspace confinement tetap dijaga,
  jangan sampai data bocor antar tenant.
- Docs: panduan "Pasang di SaaS kamu" di README + contoh minimal.

**Selesai bila:** embed satu baris jalan di halaman HTML kosong; contoh
kelima bahasa berhasil render dokumen; key tenant A tidak bisa membaca
workspace tenant B; OpenAPI mencakup chat, render, dan goal.

**Ketergantungan:** butuh REST + chat (sudah ada di v1.5.0/Wave 1).
Dijadwalkan setelah Fase 6 supaya embed mencakup seluruh API v1.6.0.

---

## Urutan dan cara kerja

- Fase 0 dulu, sampai rilis — tanpa fondasi yang benar, lapis di atasnya
  rapuh.
- Tiap fase dirilis sendiri-sendiri; tidak ada fase yang "hampir selesai".
- Urutan Fase 1–5 bisa ditukar bila kebutuhan berubah, kecuali Fase 2 harus
  mendahului Fase 3 dan 4 (negosiasi dan dokumen hidup tanpa pembuktian
  adalah cara tercepat menghasilkan kesalahan yang meyakinkan).
- Dokumen ini hidup: perbarui saat satu fase selesai atau saat asumsi
  berubah.
