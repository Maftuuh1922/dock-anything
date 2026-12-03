#!/usr/bin/env bash
# Install the optional native helpers that unlock PDF rendering, legacy .doc
# layout and ODT/RTF fidelity. Safe to re-run; skips what is already present.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENDOR="$ROOT/vendor"
mkdir -p "$VENDOR"

need() { [ ! -e "$1" ]; }

if need "$VENDOR/lo"; then
  echo "• LibreOffice headless (≈210 MB) untuk .doc/.odt layout"
  TMP=$(mktemp -d)
  curl -fsSL -o "$TMP/lo.tar.gz" \
    "https://download.documentfoundation.org/libreoffice/stable/26.8.3/deb/x86_64/LibreOffice_26.8.3_Linux_x86-64_deb.tar.gz"
  tar xzf "$TMP/lo.tar.gz" -C "$TMP"
  mkdir -p "$VENDOR/lo"
  for deb in "$TMP"/LibreOffice_*/DEBS/*.deb; do dpkg-deb -x "$deb" "$VENDOR/lo"; done
  rm -rf "$TMP"
else
  echo "✓ LibreOffice sudah ada"
fi

if ! TMPDIR="$VENDOR/.tmp" python3 -c "import sys;sys.path.insert(0,'$VENDOR');import pymupdf" 2>/dev/null; then
  echo "• PyMuPDF (≈120 MB) untuk render halaman PDF"
  mkdir -p "$VENDOR/.tmp"
  TMPDIR="$VENDOR/.tmp" python3 -m pip install --quiet --no-cache-dir --no-deps --target "$VENDOR" pymupdf
  rm -rf "$VENDOR/.tmp"
else
  echo "✓ PyMuPDF sudah ada"
fi

if need "$VENDOR/antiword/usr/bin/antiword"; then
  echo "• antiword (≈120 KB) fallback .doc"
  TMP=$(mktemp -d)
  curl -fsSL -o "$TMP/antiword.deb" \
    "http://deb.debian.org/debian/pool/main/a/antiword/antiword_0.37-16_amd64.deb"
  mkdir -p "$VENDOR/antiword"
  dpkg-deb -x "$TMP/antiword.deb" "$VENDOR/antiword"
  rm -rf "$TMP"
else
  echo "✓ antiword sudah ada"
fi

echo "Selesai. Cek: $ROOT/vendor"
