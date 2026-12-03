#!/usr/bin/env bash
# Backup documents, versions, shares and audit log. Keeps the last 14 archives.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${DOCK_BACKUP_DIR:-$ROOT/backups}"
mkdir -p "$OUT"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
tar czf "$OUT/dock-$STAMP.tar.gz" -C "$ROOT" data server/saved 2>/dev/null || \
  tar czf "$OUT/dock-$STAMP.tar.gz" -C "$ROOT" data
ls -1t "$OUT"/dock-*.tar.gz | tail -n +15 | xargs -r rm -f
echo "backup: $OUT/dock-$STAMP.tar.gz"
