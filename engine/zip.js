/*
 * DockAnything — ZIP reader/writer for DOCX packages.
 * Zero dependencies; runs in browsers (CompressionStream) and Node (node:zlib).
 * Handles methods 0 (store) and 8 (deflate) — the only two used by DOCX files.
 */
(function (ns) {
  'use strict';

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(buf) {
    var c = 0xffffffff;
    for (var i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  var hasCompression = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
  var nodeZlib = null;

  async function loadNodeZlib() {
    if (!nodeZlib) {
      var zlib = await import('node:zlib');
      var util = await import('node:util');
      nodeZlib = {
        inflateRaw: util.promisify(zlib.inflateRaw),
        deflateRaw: util.promisify(zlib.deflateRaw),
      };
    }
    return nodeZlib;
  }

  async function inflateRaw(bytes) {
    if (hasCompression) {
      var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    var z = await loadNodeZlib();
    return new Uint8Array(await z.inflateRaw(Buffer.from(bytes)));
  }

  async function deflateRaw(bytes) {
    if (hasCompression) {
      var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    var z = await loadNodeZlib();
    return new Uint8Array(await z.deflateRaw(Buffer.from(bytes)));
  }

  function u16(view, off) { return view.getUint16(off, true); }
  function u32(view, off) { return view.getUint32(off, true); }

  /**
   * Read a ZIP archive.
   * @param {Uint8Array} bytes
   * @returns {Map<string, {method:number, data:Uint8Array}>} decompressed entries
   */
  async function readZip(bytes) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // EOCD: scan backwards for signature 0x06054b50 within the last 64 KB + 22.
    var eocd = -1;
    var stop = Math.max(0, bytes.length - 22 - 65535);
    for (var i = bytes.length - 22; i >= stop; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('zip: end-of-central-directory not found');

    var MAX_ENTRIES = 10000;
    var MAX_ENTRY_BYTES = 50 * 1024 * 1024;
    var MAX_TOTAL_BYTES = 150 * 1024 * 1024;
    var totalDecompressed = 0;
    var total = u16(view, eocd + 10);
    if (total > MAX_ENTRIES) {
      var eCnt = new Error('zip security: entry count ' + total + ' exceeds limit ' + MAX_ENTRIES);
      eCnt.code = 'ZIP_BOMB';
      throw eCnt;
    }
    var cdOffset = u32(view, eocd + 16);
    var entries = new Map();
    var dec = new TextDecoder('utf-8');
    var pos = cdOffset;

    for (var n = 0; n < total; n++) {
      if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) {
        throw new Error('zip: bad central directory entry at ' + pos);
      }
      var flags = u16(view, pos + 8);
      var method = u16(view, pos + 10);
      var compSize = u32(view, pos + 20);
      var uncompSize = u32(view, pos + 24);
      if (uncompSize > MAX_ENTRY_BYTES) {
        var eBig = new Error('zip security: entry exceeds max decompressed size (' + uncompSize + ' bytes)');
        eBig.code = 'ZIP_BOMB';
        throw eBig;
      }
      if (uncompSize > 1024 * 1024 && compSize > 0 && (uncompSize / compSize) > 150) {
        var eRat = new Error('zip security: suspicious compression ratio (' + Math.round(uncompSize / compSize) + ':1)');
        eRat.code = 'ZIP_BOMB';
        throw eRat;
      }
      var nameLen = u16(view, pos + 28);
      var extraLen = u16(view, pos + 30);
      var commentLen = u16(view, pos + 32);
      var localOffset = u32(view, pos + 42);
      var name = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;

      // Local header: sizes may be zeroed when a data descriptor was used (bit 3);
      // the central directory always holds the authoritative sizes.
      if (view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error('zip: bad local header for ' + name);
      }
      var lNameLen = u16(view, localOffset + 26);
      var lExtraLen = u16(view, localOffset + 28);
      var dataStart = localOffset + 30 + lNameLen + lExtraLen;
      var comp = bytes.subarray(dataStart, dataStart + compSize);

      if (name.endsWith('/')) continue; // directory entry
      var data;
      if (method === 0) data = comp.slice();
      else if (method === 8) data = await inflateRaw(comp);
      else throw new Error('zip: unsupported compression method ' + method + ' for ' + name);
      void flags;
      if (data.length > MAX_ENTRY_BYTES || (totalDecompressed + data.length) > MAX_TOTAL_BYTES) {
        var eTot = new Error('zip security: total decompressed size exceeds limit');
        eTot.code = 'ZIP_BOMB';
        throw eTot;
      }
      if (data.length > 1024 * 1024 && compSize > 0 && (data.length / compSize) > 150) {
        var eRat2 = new Error('zip security: decompressed ratio exceeds 150:1');
        eRat2.code = 'ZIP_BOMB';
        throw eRat2;
      }
      totalDecompressed += data.length;
      entries.set(name, { method: method, data: data });
    }
    return entries;
  }

  /**
   * Write a ZIP archive (deflate, falling back to store when larger).
   * @param {Map<string, Uint8Array>} entries
   * @returns {Promise<Uint8Array>}
   */
  async function writeZip(entries) {
    var enc = new TextEncoder();
    var chunks = [];
    var central = [];
    var offset = 0;
    var now = new Date();
    var dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() / 2) & 0x1f);
    var dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

    for (var _pair of entries) {
      var name = _pair[0];
      var data = _pair[1];
      var nameBytes = enc.encode(name);
      var comp = await deflateRaw(data);
      var method = 8;
      if (comp.length >= data.length) { comp = data; method = 0; }
      var crc = crc32(data);

      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);          // version needed
      lv.setUint16(6, 0x0800, true);      // flags: UTF-8 names
      lv.setUint16(8, method, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, comp.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      local.set(nameBytes, 30);

      chunks.push(local, comp);

      var cd = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);          // version made by
      cv.setUint16(6, 20, true);          // version needed
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, method, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, comp.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + comp.length;
    }

    var centralSize = central.reduce(function (s, c) { return s + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.size, true);
    ev.setUint16(10, entries.size, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    var out = new Uint8Array(offset + centralSize + 22);
    var pos = 0;
    for (var c1 of chunks) { out.set(c1, pos); pos += c1.length; }
    for (var c2 of central) { out.set(c2, pos); pos += c2.length; }
    out.set(eocd, pos);
    return out;
  }

  ns.zip = { crc32: crc32, readZip: readZip, writeZip: writeZip, inflateRaw: inflateRaw, deflateRaw: deflateRaw };
})(globalThis.DockAnything = globalThis.DockAnything || {});
