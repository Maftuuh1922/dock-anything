#!/bin/bash
# Minimal DockAnything client (cURL + bash).
# Usage: ./render.sh [base-url] [output.docx]
#   DOCK_API_KEY=dk_... ./render.sh   (against a server with tenant keys)
set -e
BASE="${1:-${DOCK_API_URL:-http://127.0.0.1:8000}}"
OUT="${2:-output.docx}"
AUTH=()
if [ -n "$DOCK_API_KEY" ]; then AUTH=(-H "Authorization: Bearer $DOCK_API_KEY"); fi
curl -sS -f -X POST "$BASE/api/v1/render" \
  -H 'content-type: application/json' \
  "${AUTH[@]}" \
  -d '{"title":"Kontrak Contoh","blocks":[{"type":"heading","level":1,"text":"Kontrak Contoh"},{"type":"paragraph","text":"Dokumen ini dibuat lewat DockAnything REST API."}]}' \
  -o "$OUT"
echo "wrote $OUT ($(wc -c < "$OUT" | tr -d ' ') bytes)"
