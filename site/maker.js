/**
 * DockMaker — "type anything, get a document".
 * Builds a real DockAnything document model (OOXML blocks) from a prompt or a
 * template chip, then hands it to the embedded editor through dock.loadDoc().
 */
(function () {
  var DK = globalThis.DockAnything;
  var TPL_ORDER = ['invoice', 'surat', 'laporan', 'cv', 'proposal', 'notulen', 'kontrak', 'sop'];

  function P(text, style, jc) {
    var p = DK.ops.newParagraph(text || '', style || null);
    if (jc) p.jc = jc;
    return p;
  }

  function cell(text) {
    return { tcPrRaw: null, blocks: [DK.ops.newParagraph(String(text == null ? '' : text))] };
  }

  function TABLE(header, rows) {
    var t = { type: 'table', id: DK.docx.nextId(), tblPrRaw: null, tblGrid: null, rows: [] };
    t.rows.push(header.map(cell));
    (rows || []).forEach(function (r) { t.rows.push(r.map(cell)); });
    return t;
  }

  function DOC(blocks) {
    return {
      blocks: blocks,
      page: DK.docx.parseSectPr(null),
      numbering: { abstract: [], nums: {} },
      entries: new Map(),
      rootAttrs: [['xmlns:w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main']],
    };
  }

  function subject(q) {
    var s = String(q || '').trim();
    if (!s) return '';
    s = s.replace(/\s+/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function rupiah(n) {
    return 'Rp ' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  var TPL = {
    invoice: function (q) {
      var lines = [
        ['1', 'Desain dokumen', '1', rupiah(1500000), rupiah(1500000)],
        ['2', 'Implementasi editor', '1', rupiah(3500000), rupiah(3500000)],
        ['3', 'Integrasi MCP', '2', rupiah(750000), rupiah(1500000)],
      ];
      var total = 6500000;
      var blocks = [
        P('FAKTUR', 'Title'),
        P('DockAnything Studio · Jl. Melati 12, Bandung · halo@dockanything.dev'),
        P('Nomor: INV/2026/12/014', null, 'right'),
        P('Tanggal: 01 Desember 2026', null, 'right'),
        P('Jatuh tempo: 15 Desember 2026', null, 'right'),
        P(q ? 'Untuk: ' + subject(q) : 'Untuk: Pelanggan'),
        TABLE(['No', 'Deskripsi', 'Qty', 'Harga', 'Jumlah'], lines),
        P('Subtotal: ' + rupiah(total), null, 'right'),
        P('PPN 11%: ' + rupiah(715000), null, 'right'),
        P('TOTAL: ' + rupiah(7215000), 'Heading2', 'right'),
        P('Pembayaran ke BCA 1234567890 a.n. DockAnything Studio. Terima kasih.'),
      ];
      return { name: 'FAKTUR — 2026-12-014.docx', blocks: blocks, label: 'Invoice' };
    },

    surat: function (q) {
      var blocks = [
        P('SURAT KETERANGAN', 'Title'),
        P('Nomor: 042/DK/XII/2026'),
        P('Yang bertanda tangan di bawah ini, Kepala DockAnything Studio, menerangkan bahwa:'),
        P('Nama: ' + (q ? subject(q) : '________________')),
        P('NIK: ________________'),
        P('Alamat: ________________'),
        P('Adalah benar yang bersangkutan tercatat sebagai anggota tim pada periode Januari–Desember 2026.'),
        P('Demikian surat ini dibuat untuk dipergunakan sebagaimana mestinya.'),
        P('Bandung, 01 Desember 2026'),
        P('Kepala DockAnything Studio'),
        P(''),
        P('(________________)'),
      ];
      return { name: 'SURAT-KETERANGAN.docx', blocks: blocks, label: 'Formal letter' };
    },

    laporan: function (q) {
      var blocks = [
        P('LAPORAN MINGGUAN', 'Title'),
        P(q ? 'Topik: ' + subject(q) : 'Periode: 24–30 November 2026'),
        P('Disusun oleh: Tim DockAnything'),
        P('1. Ringkasan', 'Heading1'),
        P('Editor menulis OOXML langsung, MCP server melayani 14 tool, dan situs ini memuat demo yang bisa dipakai tanpa Office.'),
        P('2. Capaian', 'Heading1'),
        P('1) Engine ZIP/XML/DOCX lulus 11 uji.'),
        P('2) Editor: ribbon, tabel, daftar, paginasi, zoom.'),
        P('3) MCP: 14 tool, transport stdio dan HTTP.'),
        P('3. Kendala', 'Heading1'),
        P('Pemetaan style bawaan Word belum lengkap untuk dokumen lama.'),
        P('4. Rencana minggu depan', 'Heading1'),
        P('1) Impor .doc lama.'),
        P('2) Komentar dan track changes.'),
        P('3) Ekspor PDF.'),
      ];
      return { name: 'LAPORAN-MINGGUAN.docx', blocks: blocks, label: 'Weekly report' };
    },

    cv: function (q) {
      var blocks = [
        P(q ? subject(q) : 'NAMA LENGKAP', 'Title'),
        P('Software Engineer · Bandung, Indonesia · email@domain.dev · +62 8xx'),
        P('RINGKASAN', 'Heading1'),
        P('Enam tahun membangun aplikasi web, dengan fokus pada sistem dokumen, OOXML, dan integrasi AI agent.'),
        P('PENGALAMAN', 'Heading1'),
        P('2023–sekarang · DockAnything — Penulis engine OOXML dan editor web.'),
        P('2020–2023 · Studio Nusantara — Frontend lead, 12 proyek klien.'),
        P('PENDIDIKAN', 'Heading1'),
        P('S1 Teknik Informatika, Universitas Contoh, 2019.'),
        P('KETERAMPILAN', 'Heading1'),
        P('JavaScript, Node.js, OOXML, MCP, Playwright, PostgreSQL.'),
      ];
      return { name: 'CV.docx', blocks: blocks, label: 'CV' };
    },

    proposal: function (q) {
      var blocks = [
        P('PROPOSAL KEGIATAN', 'Title'),
        P(q ? subject(q) : 'Judul kegiatan'),
        P('1. Latar belakang', 'Heading1'),
        P('Tim masih menulis dokumen kolaboratif secara manual, sehingga versi mudah berserakan dan format tidak konsisten.'),
        P('2. Tujuan', 'Heading1'),
        P('Menyediakan satu editor dokumen yang bisa dipakai manusia dan AI agent di browser mana pun.'),
        P('3. Anggaran', 'Heading1'),
        TABLE(['Komponen', 'Volume', 'Biaya'], [
          ['Pengembangan', '1 paket', rupiah(15000000)],
          ['Hosting setahun', '1', rupiah(1800000)],
          ['Pelatihan', '2 sesi', rupiah(2000000)],
        ]),
        P('4. Penutup', 'Heading1'),
        P('Demikian proposal ini disusun. Atas perhatiannya kami ucapkan terima kasih.'),
      ];
      return { name: 'PROPOSAL.docx', blocks: blocks, label: 'Proposal' };
    },

    notulen: function (q) {
      var blocks = [
        P('NOTULEN RAPAT', 'Title'),
        P(q ? 'Agenda: ' + subject(q) : 'Agenda: rilis versi 1.3'),
        TABLE(['Item', 'Keterangan'], [
          ['Hari, tanggal', 'Senin, 1 Desember 2026'],
          ['Waktu', '10.00–11.15 WIB'],
          ['Pemimpin rapat', 'Maftuh'],
          ['Peserta', 'Tim produk, tim engineering'],
        ]),
        P('1. Pembahasan', 'Heading1'),
        P('Rilis 1.3 mencakup situs baru, menu bintang, generator dokumen, dan paket npm.'),
        P('2. Keputusan', 'Heading1'),
        P('1) Rilis diberi tag v1.3.0 dengan artefak .tgz.'),
        P('2) Halaman "Buat apa saja" masuk ke navigasi.'),
        P('3. Tindak lanjut', 'Heading1'),
        P('Engineering: siapkan catatan rilis. Produk: uji alur generator di ponsel.'),
      ];
      return { name: 'NOTULEN.docx', blocks: blocks, label: 'Meeting minutes' };
    },

    kontrak: function (q) {
      var blocks = [
        P('PERJANJIAN KERJA SAMA', 'Title'),
        P(q ? 'Tentang: ' + subject(q) : 'Tentang: pengembangan editor dokumen'),
        P('Para pihak', 'Heading1'),
        P('PIHAK PERTAMA: DockAnything Studio, berkedudukan di Bandung.'),
        P('PIHAK KEDUA: ________________, berkedudukan di ________________.'),
        P('Pasal 1 — Ruang lingkup', 'Heading2'),
        P('Pihak kedua mengerjakan integrasi editor dokumen dan MCP server sesuai lampiran.'),
        P('Pasal 2 — Jangka waktu', 'Heading2'),
        P('Pekerjaan berlangsung 60 hari sejak perjanjian ditandatangani.'),
        P('Pasal 3 — Pembayaran', 'Heading2'),
        P('Termin 50% di muka, 50% setelah serah terima.'),
        P('Pasal 4 — Kerahasiaan', 'Heading2'),
        P('Kedua pihak menjaga kerahasiaan data dan dokumen yang dipertukarkan.'),
        P('Ditandatangani pada 1 Desember 2026.'),
      ];
      return { name: 'PERJANJIAN.docx', blocks: blocks, label: 'Contract' };
    },

    sop: function (q) {
      var blocks = [
        P('STANDAR OPERASIONAL PROSEDUR', 'Title'),
        P(q ? 'Prosedur: ' + subject(q) : 'Prosedur: penerbitan dokumen'),
        P('1. Tujuan', 'Heading1'),
        P('Memastikan setiap dokumen keluar dengan format, nomor, dan peninjauan yang seragam.'),
        P('2. Ruang lingkup', 'Heading1'),
        P('Berlaku untuk seluruh dokumen resmi yang diterbitkan tim.'),
        P('3. Langkah', 'Heading1'),
        TABLE(['No', 'Langkah', 'Penanggung jawab'], [
          ['1', 'Susun draf di DockAnything', 'Penulis'],
          ['2', 'Periksa nomor dan lampiran', 'Editor'],
          ['3', 'Setujui dan terbitkan', 'Kepala tim'],
        ]),
        P('4. Catatan', 'Heading1'),
        P('Draf yang belum disetujui disimpan dengan akhiran "-draf".'),
      ];
      return { name: 'SOP.docx', blocks: blocks, label: 'SOP' };
    },
  };

  var RULES = [
    [/\b(faktur|invoice|tagihan|nota|kwitansi|bill)\b/, 'invoice'],
    [/\b(surat|keterangan|izin|undangan|pemberitahuan|surat resmi|letter|certificate|sick leave)\b/, 'surat'],
    [/\b(laporan|report|rekap|mingguan|bulanan)\b/, 'laporan'],
    [/\b(cv|resume|riwayat hidup|curriculum)\b/, 'cv'],
    [/\b(proposal|usulan|pengajuan|rab)\b/, 'proposal'],
    [/\b(notulen|minutes|risalah|rapat|meeting)\b/, 'notulen'],
    [/\b(kontrak|perjanjian|mou|kerja sama|pks|contract|agreement)\b/, 'kontrak'],
    [/\b(sop|prosedur|instruksi kerja|panduan|procedure)\b/, 'sop'],
  ];

  function detect(q) {
    var s = String(q || '').toLowerCase();
    for (var i = 0; i < RULES.length; i++) if (RULES[i][0].test(s)) return RULES[i][1];
    return null;
  }

  function build(tpl, q) {
    var fn = TPL[tpl];
    if (!fn) return null;
    var out = fn(q);
    out.tpl = tpl;
    out.doc = DOC(out.blocks);
    out.stats = {
      blocks: out.blocks.length,
      tables: out.blocks.filter(function (b) { return b.type === 'table'; }).length,
      words: DK.ops.docText(out.doc).trim().split(/\s+/).filter(Boolean).length,
    };
    return out;
  }

  function mountUI() {
    var form = document.getElementById('makerForm');
    var input = document.getElementById('makerInput');
    var status = document.getElementById('makerStatus');
    var chips = document.getElementById('makerChips');
    var editor = document.getElementById('editor');
    var frameName = document.querySelector('.frame-bar .name');
    if (!form || !input || !editor) return;

    function run(tpl, q) {
      var dock = editor.__dock;
      if (!dock || !dock.loadDoc) {
        status.innerHTML = 'The editor is not ready yet — try again in a moment.';
        return;
      }
      var built = build(tpl, q);
      if (!built) {
        status.innerHTML = 'No type matched. Try <b>invoice</b>, <b>letter</b>, <b>report</b>, <b>CV</b>, <b>proposal</b>, <b>minutes</b>, <b>contract</b>, or <b>SOP</b>.';
        return;
      }
      dock.loadDoc(built.doc, { fileName: built.name });
      if (frameName) frameName.textContent = built.name;
      status.innerHTML = '<b>' + built.label + '</b> is ready — ' + built.stats.blocks + ' blocks, ' +
        built.stats.tables + ' tables, ' + built.stats.words + ' words. It is in the editor above.';
      chips.querySelectorAll('.chip').forEach(function (c) {
        c.classList.toggle('on', c.dataset.tpl === tpl);
      });
      var demo = document.getElementById('demo');
      if (demo) demo.scrollIntoView({ behavior: 'smooth', block: 'start' });
      window.dispatchEvent(new CustomEvent('dock:made', { detail: { tpl: tpl, stats: built.stats } }));
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = input.value.trim();
      var tpl = detect(q) || 'laporan';
      if (!q) { status.innerHTML = 'Type what you want to make first, or click one of the chips.'; input.focus(); return; }
      run(tpl, q);
    });

    chips.addEventListener('click', function (e) {
      var btn = e.target.closest('.chip');
      if (!btn) return;
      run(btn.dataset.tpl, input.value.trim());
    });

    window.DockMaker = { build: build, detect: detect, templates: TPL_ORDER, run: run };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountUI);
  else mountUI();
})();
