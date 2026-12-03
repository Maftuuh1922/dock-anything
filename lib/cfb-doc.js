#!/usr/bin/env node
/*
 * Native OLE2 (Compound File Binary) reader + Word 97 text extraction.
 *
 * No LibreOffice, no antiword: the CFB container is walked through its FAT
 * chains, the WordDocument FIB is read, and the CLX piece table in the table
 * stream decides which bytes are cp1252 and which are UTF-16LE. That is the
 * same mechanism Word uses to store text, so extraction is exact, not a scan.
 */
'use strict';

function readU16(b, o) { return b.readUInt16LE(o); }
function readU32(b, o) { return b.readUInt32LE(o); }

function parseCfb(buf) {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xE011CFD0) throw new Error('not a CFB/OLE2 file');
  const sectorShift = readU16(buf, 0x1E);
  const miniShift = readU16(buf, 0x20);
  const sectorSize = 1 << sectorShift;
  const miniSize = 1 << miniShift;
  const numFat = readU32(buf, 0x2C);
  const dirStart = readU32(buf, 0x30);
  const miniCutoff = readU32(buf, 0x38);
  const miniFatStart = readU32(buf, 0x3C);
  const numMiniFat = readU32(buf, 0x40);
  const difatStart = readU32(buf, 0x44);
  const numDifat = readU32(buf, 0x48);

  const sectorOffset = (s) => 512 + s * sectorSize;
  const readSector = (s) => buf.subarray(sectorOffset(s), sectorOffset(s) + sectorSize);

  // DIFAT: 109 entries in the header, then a chain of sectors.
  const fatSectors = [];
  for (let i = 0; i < 109; i++) {
    const s = readU32(buf, 0x4C + i * 4);
    if (s === 0xFFFFFFFF) break;
    fatSectors.push(s);
  }
  let difat = difatStart;
  for (let n = 0; n < numDifat && difat !== 0xFFFFFFFE && difat !== 0xFFFFFFFF; n++) {
    const sec = readSector(difat);
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per; i++) {
      const s = readU32(sec, i * 4);
      if (s !== 0xFFFFFFFF) fatSectors.push(s);
    }
    difat = readU32(sec, per * 4);
  }

  const fat = [];
  for (const fs of fatSectors) {
    const sec = readSector(fs);
    for (let i = 0; i < sectorSize / 4; i++) fat.push(readU32(sec, i * 4));
  }

  function chain(start, table) {
    const out = [];
    let s = start;
    let guard = 0;
    while (s !== 0xFFFFFFFE && s !== 0xFFFFFFFF && guard++ < 1e6) {
      out.push(s);
      s = table[s];
      if (s === undefined) break;
    }
    return out;
  }

  function readChain(start) {
    return Buffer.concat(chain(start, fat).map(readSector));
  }

  // Directory.
  const dirBytes = readChain(dirStart);
  const entries = [];
  for (let o = 0; o + 128 <= dirBytes.length; o += 128) {
    const nameLen = readU16(dirBytes, o + 0x40);
    if (!nameLen) continue;
    const name = dirBytes.subarray(o, o + Math.max(0, nameLen - 2)).toString('utf16le');
    const type = dirBytes[o + 0x42];
    const start = readU32(dirBytes, o + 0x74);
    const size = Number(dirBytes.readBigUInt64LE(o + 0x78));
    entries.push({ name, type, start, size });
  }

  const root = entries.find((e) => e.type === 5);
  const miniStream = root ? readChain(root.start) : Buffer.alloc(0);
  const miniFatRaw = numMiniFat ? readChain(miniFatStart) : Buffer.alloc(0);
  const miniFat = [];
  for (let i = 0; i + 4 <= miniFatRaw.length; i += 4) miniFat.push(readU32(miniFatRaw, i));

  function readStream(entry) {
    if (entry.size >= miniCutoff) return readChain(entry.start).subarray(0, entry.size);
    const secs = chain(entry.start, miniFat);
    const parts = secs.map((s) => miniStream.subarray(s * miniSize, s * miniSize + miniSize));
    return Buffer.concat(parts).subarray(0, entry.size);
  }

  return { entries, readStream };
}

function readFib(word) {
  const fcMin = readU32(word, 0x18);
  const fcMac = readU32(word, 0x1C);
  const fcClx = readU32(word, 0x01A2);
  const lcbClx = readU32(word, 0x01A6);
  const whichTable = readU16(word, 0x000A) & 0x0200 ? '1Table' : '0Table';
  return { fcMin, fcMac, fcClx, lcbClx, whichTable };
}

function extractText(buf) {
  const cfb = parseCfb(Buffer.from(buf));
  const wordEntry = cfb.entries.find((e) => e.name === 'WordDocument');
  if (!wordEntry) throw new Error('no WordDocument stream');
  const word = cfb.readStream(wordEntry);
  const fib = readFib(word);
  const tableEntry = cfb.entries.find((e) => e.name === fib.whichTable) ||
    cfb.entries.find((e) => /Table$/.test(e.name));
  if (!tableEntry || !fib.lcbClx) {
    return word.subarray(fib.fcMin, fib.fcMac).toString('latin1');
  }
  const table = cfb.readStream(tableEntry);
  const clx = table.subarray(fib.fcClx, fib.fcClx + fib.lcbClx);
  // Skip Prc blocks (0x01), find the Pcdt (0x02).
  let i = 0;
  while (i < clx.length && clx[i] === 0x01) {
    const cb = readU16(clx, i + 1);
    i += 3 + cb;
  }
  if (clx[i] !== 0x02) throw new Error('no piece table (Pcdt) in CLX');
  const lcb = readU32(clx, i + 1);
  const plc = clx.subarray(i + 5, i + 5 + lcb);
  const n = Math.floor((plc.length - 4) / 12);
  const cps = [];
  for (let k = 0; k <= n; k++) cps.push(readU32(plc, k * 4));
  let out = '';
  for (let k = 0; k < n; k++) {
    const pcdOff = (n + 1) * 4 + k * 8;
    const fcRaw = readU32(plc, pcdOff + 2);
    const compressed = (fcRaw & 0x40000000) !== 0;
    const fc = compressed ? (fcRaw & 0x3FFFFFFF) / 2 : (fcRaw & 0x3FFFFFFF);
    const chars = cps[k + 1] - cps[k];
    const bytes = compressed ? chars : chars * 2;
    const slice = word.subarray(fc, fc + bytes);
    out += compressed ? slice.toString('latin1') : slice.toString('utf16le');
  }
  return out;
}

module.exports = { parseCfb, extractText, readFib };
