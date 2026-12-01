# Prompt galeri — art & logo DockAnything

Semua prompt ditulis untuk hasil **line-art putih di atas latar transparan**, supaya bisa
ditempel ke hero merah tanpa edit warna.

---

## 1. Hero art (ilustrasi utama)

**Style inti (pakai untuk semua model):**

> Engraving-style technical line art, single-weight white strokes (#F2F2F2) on a fully
> transparent background, 1.4px stroke, no fills, no gradients, no shading. Subject: a
> single document sheet with a folded top-right corner floating at the centre of three
> concentric orbital rings. The outer ring carries 180 fine tick marks; the middle ring is
> dashed; the inner ring is a solid hairline. Eight curved arms radiate from the sheet, each
> ending in a small diamond node. Two symmetric feather fans (eleven tapered arcs per side)
> sweep upward behind the document. Four cardinal crosshair marks outside the rings, and
> fourteen small constellation dots scattered between the rings. Balanced, symmetrical,
> blueprint / astronomical-instrument feeling. Crisp vector geometry, uniform stroke
> weight, no text, no letters, no watermark.

**Negative prompt (wajib):**

> color, gradient, glow, blur, drop shadow, 3D render, photo, texture, grunge, handwriting,
> letters, words, logo, watermark, frame, border, background, red background, noise,
> low contrast, thick varied strokes, cartoon, emoji, paper texture

**Per model:**

| Model | Tambahan |
|---|---|
| Midjourney v7 | `--ar 1:1 --style raw --v 7 --no color,text` |
| Flux 1.1 / FLUX.2 | `guidance 3.5, steps 40, 1024×1024`; sertakan "transparent background" |
| DALL·E 3 / gpt-image | "square 1024×1024, transparent background PNG" |
| SDXL / Illustrious | CFG 5.5, negative prompt di atas, LoRA "lineart" bila ada |

**Cara pasang (tanpa ubah kode):**

```bash
# simpan hasil sebagai PNG transparan 1024×1024
cp ~/Downloads/hero-art.png site/art/hero.png
# ganti referensi di site/index.html:
#   <img class="art-img" src="art/hero.svg" ...>  →  src="art/hero.png"
npm run build && node tests/site.test.mjs
```

`site/art/hero.svg` yang sekarang **dibuat oleh kode** (`node scripts/make-art.mjs`) — bisa
dipertahankan sebagai fallback, atau diganti PNG hasil generator.

---

## 2. Logo mark (ikon aplikasi, 1:1)

**Prompt A — monogram halaman:**

> Minimal flat vector logo mark, 1024×1024, transparent background. A single rounded-corner
> document sheet with a folded top-right corner, drawn in off-white (#F5F1EA) on a deep
> crimson (#B00020) rounded square. A short horizontal "dock" line enters the sheet from the
> left and terminates in a small gold dot (#FFD166). Geometric, sharp corners, uniform 3.2px
> stroke, generous padding, centered, no text, no letters, no gradient, no shadow, no 3D.

**Prompt B — huruf D dari lipatan kertas:**

> Minimal monogram logo, letter D constructed from a folded document page, negative space
> forming the counter of the D, deep crimson square background, off-white line work,
> geometric grid construction, optical balance, app-icon proportions, flat vector, no text,
> no gradient, no shadow.

**Prompt C — lockup (mark + wordmark):**

> Horizontal logo lockup on transparent background: the document mark at left, and the
> wordmark "DockAnything" at right in a condensed light grotesk, letter-spacing -1%, color
> off-white. Monochrome, flat vector, no tagline, no gradient.

**Negative:** `3D, bevel, gloss, gradient, rainbow, clipart, mascot, letters other than D,
text, watermark, busy detail, thin hairline <1px`

**Cara pasang:**

```bash
# mark: 24×24 di nav, juga favicon
cp ~/Downloads/logo.png site/art/logo.png
# lalu di site/index.html:
#   <img class="mark" src="art/logo.svg" ...>  →  src="art/logo.png"
#   <link rel="icon" href="art/logo.svg" ...>  →  href="art/logo.png"
npm run build
```

---

## 3. Aturan visual (biar konsisten dengan halaman)

| Token | Nilai |
|---|---|
| Merah utama | `#B00020` (hero gradient sampai `#8A0018`) |
| Merah dalam | `#72000F` |
| Kertas | `#F5F1EA` |
| Tinta di merah | `#F2F2F2` |
| Aksen bintang | `#FFD166` |
| Stroke art | 1.2–1.4px, putih, opasitas 0.2–0.96 |
| Bentuk | sudut tajam, radius 3px, tanpa bayangan |

Hasil generator yang punya latar putih: hapus latar (Photopea/`rembg`) **atau** pakai
`mix-blend-mode: screen` di CSS — tapi transparan asli lebih tajam di gradient merah.