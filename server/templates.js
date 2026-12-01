#!/usr/bin/env node
/*
 * DockAnything templates — the local "hub".
 *
 * Eight document specs that the CLI (`dock template <name>`) and the REST API
 * (`POST /api/v1/templates/<name>`) both serve. Plain JSON blocks, so every
 * template is editable, forkable, and renderable to docx/html/md.
 */
'use strict';

const rp = (n) => 'Rp ' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const T = {
  invoice: (o) => ({
    title: 'FAKTUR',
    subtitle: 'DockAnything Studio · Jl. Melati 12, Bandung · halo@dockanything.dev',
    blocks: [
      { type: 'paragraph', text: 'Nomor: ' + (o.number || 'INV/2026/12/014'), align: 'right' },
      { type: 'paragraph', text: 'Tanggal: ' + (o.date || '1 Desember 2026'), align: 'right' },
      { type: 'paragraph', text: 'Jatuh tempo: ' + (o.dueDate || '15 Desember 2026'), align: 'right' },
      { type: 'paragraph', text: 'Untuk: ' + (o.client || 'Pelanggan') },
      { type: 'table', header: ['No', 'Deskripsi', 'Qty', 'Harga', 'Jumlah'], rows: [
        ['1', 'Desain dokumen', '1', rp(1500000), rp(1500000)],
        ['2', 'Implementasi editor', '1', rp(3500000), rp(3500000)],
        ['3', 'Integrasi MCP', '2', rp(750000), rp(1500000)],
      ] },
      { type: 'paragraph', text: 'Subtotal: ' + rp(6500000), align: 'right' },
      { type: 'paragraph', text: 'PPN 11%: ' + rp(715000), align: 'right' },
      { type: 'heading', level: 2, text: 'TOTAL: ' + rp(7215000), align: 'right' },
      { type: 'paragraph', text: 'Pembayaran ke BCA 1234567890 a.n. DockAnything Studio. Terima kasih.' },
    ],
  }),

  surat: (o) => ({
    title: 'SURAT KETERANGAN',
    blocks: [
      { type: 'paragraph', text: 'Nomor: 042/DK/XII/2026' },
      { type: 'paragraph', text: 'Yang bertanda tangan di bawah ini, Kepala DockAnything Studio, menerangkan bahwa:' },
      { type: 'paragraph', text: 'Nama: ' + (o.name || '________________') },
      { type: 'paragraph', text: 'NIK: ________________' },
      { type: 'paragraph', text: 'Alamat: ________________' },
      { type: 'paragraph', text: 'Adalah benar yang bersangkutan tercatat sebagai anggota tim pada periode Januari–Desember 2026.' },
      { type: 'paragraph', text: 'Demikian surat ini dibuat untuk dipergunakan sebagaimana mestinya.' },
      { type: 'paragraph', text: 'Bandung, 1 Desember 2026' },
      { type: 'paragraph', text: 'Kepala DockAnything Studio' },
      { type: 'spacer' },
      { type: 'paragraph', text: '(________________)' },
    ],
  }),

  laporan: (o) => ({
    title: 'LAPORAN MINGGUAN',
    subtitle: o.topic || 'Periode 24–30 November 2026',
    blocks: [
      { type: 'heading', level: 1, text: '1. Ringkasan' },
      { type: 'paragraph', text: 'Editor menulis OOXML langsung, MCP server melayani 15 tool, dan API menerima satu JSON untuk empat format keluaran.' },
      { type: 'heading', level: 1, text: '2. Capaian' },
      { type: 'list', ordered: true, items: [
        'Engine ZIP/XML/DOCX lulus seluruh uji.',
        'Editor: ribbon, tabel, daftar, paginasi, zoom.',
        'API: /render, /convert, /batch, /schema.',
      ] },
      { type: 'heading', level: 1, text: '3. Kendala' },
      { type: 'paragraph', text: 'Pemetaan style bawaan Word belum lengkap untuk dokumen lama.' },
      { type: 'heading', level: 1, text: '4. Rencana' },
      { type: 'list', ordered: true, items: ['Impor .doc', 'Komentar dan track changes', 'Ekspor PDF'] },
    ],
  }),

  cv: (o) => ({
    title: o.name || 'NAMA LENGKAP',
    subtitle: 'Software Engineer · Bandung, Indonesia · email@domain.dev · +62 8xx',
    blocks: [
      { type: 'heading', level: 1, text: 'RINGKASAN' },
      { type: 'paragraph', text: 'Enam tahun membangun aplikasi web, fokus pada sistem dokumen, OOXML, dan integrasi AI agent.' },
      { type: 'heading', level: 1, text: 'PENGALAMAN' },
      { type: 'paragraph', text: '2023–sekarang · DockAnything — penulis engine OOXML dan editor web.' },
      { type: 'paragraph', text: '2020–2023 · Studio Nusantara — frontend lead, 12 proyek klien.' },
      { type: 'heading', level: 1, text: 'PENDIDIKAN' },
      { type: 'paragraph', text: 'S1 Teknik Informatika, Universitas Contoh, 2019.' },
      { type: 'heading', level: 1, text: 'KETERAMPILAN' },
      { type: 'list', items: ['JavaScript / Node.js', 'OOXML', 'MCP', 'Playwright', 'PostgreSQL'] },
    ],
  }),

  proposal: (o) => ({
    title: 'PROPOSAL KEGIATAN',
    subtitle: o.topic || 'Judul kegiatan',
    blocks: [
      { type: 'heading', level: 1, text: '1. Latar belakang' },
      { type: 'paragraph', text: 'Tim menulis dokumen kolaboratif secara manual, versi mudah berserakan dan format tidak konsisten.' },
      { type: 'heading', level: 1, text: '2. Tujuan' },
      { type: 'paragraph', text: 'Menyediakan satu editor dokumen yang dipakai manusia dan AI agent di browser mana pun.' },
      { type: 'heading', level: 1, text: '3. Anggaran' },
      { type: 'table', header: ['Komponen', 'Volume', 'Biaya'], rows: [
        ['Pengembangan', '1 paket', rp(15000000)],
        ['Hosting setahun', '1', rp(1800000)],
        ['Pelatihan', '2 sesi', rp(2000000)],
      ] },
      { type: 'heading', level: 1, text: '4. Penutup' },
      { type: 'paragraph', text: 'Demikian proposal ini disusun. Atas perhatiannya kami ucapkan terima kasih.' },
    ],
  }),

  notulen: (o) => ({
    title: 'NOTULEN RAPAT',
    subtitle: o.topic || 'Agenda: rilis versi 1.4',
    blocks: [
      { type: 'table', header: ['Item', 'Keterangan'], rows: [
        ['Hari, tanggal', 'Senin, 1 Desember 2026'],
        ['Waktu', '10.00–11.15 WIB'],
        ['Pemimpin rapat', 'Maftuh'],
        ['Peserta', 'Tim produk, tim engineering'],
      ] },
      { type: 'heading', level: 1, text: '1. Pembahasan' },
      { type: 'paragraph', text: 'Rilis 1.4 menambah API dokumen, 8 template, dan perintah agent kit.' },
      { type: 'heading', level: 1, text: '2. Keputusan' },
      { type: 'list', ordered: true, items: ['Rilis diberi tag v1.4.0 dengan artefak .tgz.', 'API dipublikasikan di halaman /api.'] },
      { type: 'heading', level: 1, text: '3. Tindak lanjut' },
      { type: 'paragraph', text: 'Engineering: catatan rilis. Produk: uji generator di ponsel.' },
    ],
  }),

  kontrak: (o) => ({
    title: 'PERJANJIAN KERJA SAMA',
    subtitle: o.topic || 'Tentang: pengembangan editor dokumen',
    blocks: [
      { type: 'heading', level: 1, text: 'Para pihak' },
      { type: 'paragraph', text: 'PIHAK PERTAMA: DockAnything Studio, berkedudukan di Bandung.' },
      { type: 'paragraph', text: 'PIHAK KEDUA: ' + (o.party2 || '________________') + ', berkedudukan di ________________.' },
      { type: 'heading', level: 2, text: 'Pasal 1 — Ruang lingkup' },
      { type: 'paragraph', text: 'Pihak kedua mengerjakan integrasi editor dokumen dan MCP server sesuai lampiran.' },
      { type: 'heading', level: 2, text: 'Pasal 2 — Jangka waktu' },
      { type: 'paragraph', text: 'Pekerjaan berlangsung 60 hari sejak perjanjian ditandatangani.' },
      { type: 'heading', level: 2, text: 'Pasal 3 — Pembayaran' },
      { type: 'paragraph', text: 'Termin 50% di muka, 50% setelah serah terima.' },
      { type: 'heading', level: 2, text: 'Pasal 4 — Kerahasiaan' },
      { type: 'paragraph', text: 'Kedua pihak menjaga kerahasiaan data dan dokumen yang dipertukarkan.' },
      { type: 'paragraph', text: 'Ditandatangani pada 1 Desember 2026.' },
    ],
  }),

  sop: (o) => ({
    title: 'STANDAR OPERASIONAL PROSEDUR',
    subtitle: o.topic || 'Prosedur: penerbitan dokumen',
    blocks: [
      { type: 'heading', level: 1, text: '1. Tujuan' },
      { type: 'paragraph', text: 'Memastikan setiap dokumen keluar dengan format, nomor, dan peninjauan yang seragam.' },
      { type: 'heading', level: 1, text: '2. Ruang lingkup' },
      { type: 'paragraph', text: 'Berlaku untuk seluruh dokumen resmi yang diterbitkan tim.' },
      { type: 'heading', level: 1, text: '3. Langkah' },
      { type: 'table', header: ['No', 'Langkah', 'Penanggung jawab'], rows: [
        ['1', 'Susun draf di DockAnything', 'Penulis'],
        ['2', 'Periksa nomor dan lampiran', 'Editor'],
        ['3', 'Setujui dan terbitkan', 'Kepala tim'],
      ] },
      { type: 'heading', level: 1, text: '4. Catatan' },
      { type: 'paragraph', text: 'Draf yang belum disetujui disimpan dengan akhiran "-draf".' },
    ],
  }),
};

const LABELS = {
  invoice: 'Faktur / invoice',
  surat: 'Surat resmi',
  laporan: 'Laporan',
  cv: 'CV',
  proposal: 'Proposal',
  notulen: 'Notulen rapat',
  kontrak: 'Kontrak / perjanjian',
  sop: 'SOP',
};

function list() {
  return Object.keys(T).map((id) => ({ id, label: LABELS[id] }));
}

function get(id, opts) {
  const fn = T[String(id || '').toLowerCase()];
  if (!fn) throw new Error('unknown template: ' + id + ' (available: ' + Object.keys(T).join(', ') + ')');
  return fn(opts || {});
}

module.exports = { list, get, ids: Object.keys(T), LABELS };
