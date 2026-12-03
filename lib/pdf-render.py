#!/usr/bin/env python3
"""Render every PDF page to PNG so import can keep the exact layout."""
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'vendor'))

def main():
    if len(sys.argv) < 3:
        print(json.dumps({"error": "usage: pdf-render.py input.pdf outdir"}))
        return 1
    src, outdir = sys.argv[1], sys.argv[2]
    try:
        import pymupdf
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"error": "pymupdf unavailable: %s" % exc}))
        return 2
    doc = pymupdf.open(src)
    pages = []
    for index in range(min(len(doc), 80)):
        page = doc[index]
        zoom = 150 / 72.0
        pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
        name = 'page-%03d.png' % (index + 1)
        path = os.path.join(outdir, name)
        pix.save(path)
        pages.append({"file": path, "width": pix.width, "height": pix.height})
    doc.close()
    print(json.dumps({"pages": pages}))
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
