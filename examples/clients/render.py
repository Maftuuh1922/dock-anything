#!/usr/bin/env python3
"""Minimal DockAnything client (Python 3 — standard library only).
Usage: python3 render.py [base-url] [output.docx]
  DOCK_API_KEY=dk_... python3 render.py   (against a server with tenant keys)
"""
import json
import os
import sys
import urllib.request
import urllib.error

BASE = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("DOCK_API_URL", "http://127.0.0.1:8000")).rstrip("/")
OUT = sys.argv[2] if len(sys.argv) > 2 else "output.docx"

SPEC = {
    "title": "Kontrak Contoh",
    "blocks": [
        {"type": "heading", "level": 1, "text": "Kontrak Contoh"},
        {"type": "paragraph", "text": "Dokumen ini dibuat lewat DockAnything REST API."},
    ],
}


def main():
    req = urllib.request.Request(
        BASE + "/api/v1/render",
        data=json.dumps(SPEC).encode("utf-8"),
        method="POST",
    )
    req.add_header("content-type", "application/json")
    if os.environ.get("DOCK_API_KEY"):
        req.add_header("Authorization", "Bearer " + os.environ["DOCK_API_KEY"])
    try:
        with urllib.request.urlopen(req) as res:
            data = res.read()
    except urllib.error.HTTPError as e:
        raise SystemExit(f"render failed: {e.code} {e.read().decode('utf-8', 'replace')}")
    with open(OUT, "wb") as f:
        f.write(data)
    print(f"wrote {OUT} ({len(data)} bytes)")


if __name__ == "__main__":
    main()
