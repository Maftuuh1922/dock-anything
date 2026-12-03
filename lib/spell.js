#!/usr/bin/env node
/*
 * Offline spell checker backed by two bundled word lists:
 *   data/dict/en.txt   ~370k English words
 *   data/dict/kbbi.txt KBBI v6 entries
 * Lists load once per process and are held as lower-case Sets.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DICT_DIR = process.env.DOCK_DICT_DIR || path.join(__dirname, '..', 'data', 'dict');
const cache = {};

function load(lang) {
  const key = lang === 'en' ? 'en' : 'id';
  if (cache[key]) return cache[key];
  const file = path.join(DICT_DIR, key === 'en' ? 'en.txt' : 'kbbi.txt');
  const set = new Set();
  try {
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      const w = line.trim().toLowerCase();
      if (!w || w.length > 40) continue;
      set.add(w);
      // KBBI lines can carry a short gloss after a tab/space; index the head word too.
      const head = w.split(/\s+/)[0];
      if (head && head !== w) set.add(head);
    }
  } catch (e) { /* missing list: checker reports nothing */ }
  cache[key] = set;
  return set;
}

const WORD_RE = /[\p{L}][\p{L}'’-]{1,40}/gu;

function tokenize(text) {
  return String(text || '').match(WORD_RE) || [];
}

function normalize(word) {
  return word.toLowerCase().replace(/[’']/g, "'").replace(/^'+|'+$/g, '');
}

/**
 * @param {string} text
 * @param {{lang?:'id'|'en', custom?:string[]}} opts
 * @returns {{unknown: Array<{word:string,count:number}>, known:number, total:number, lang:string}}
 */
const ID_PREFIX = ['memper', 'member', 'menge', 'meng', 'meny', 'mem', 'men', 'me', 'pember', 'peng', 'peny', 'pem', 'pen', 'pe', 'ber', 'ter', 'di', 'ke', 'se'];
const ID_SUFFIX = ['kannya', 'annya', 'inya', 'nya', 'kan', 'an', 'lah', 'kah', 'pun', 'i'];

/** Indonesian affix stripping: accept a word when a plausible root is known. */
function rootOf(word, dict, custom) {
  for (const pre of ID_PREFIX) {
    if (!word.startsWith(pre) || word.length - pre.length < 3) continue;
    let stem = word.slice(pre.length);
    for (const suf of ID_SUFFIX) {
      if (!stem.endsWith(suf) || stem.length - suf.length < 3) continue;
      const base = stem.slice(0, -suf.length);
      if (dict.has(base) || custom.has(base)) return true;
    }
    if (dict.has(stem) || custom.has(stem)) return true;
  }
  for (const suf of ID_SUFFIX) {
    if (!word.endsWith(suf) || word.length - suf.length < 3) continue;
    const base = word.slice(0, -suf.length);
    if (dict.has(base) || custom.has(base)) return true;
  }
  return false;
}

function checkText(text, opts = {}) {
  const lang = opts.lang === 'en' ? 'en' : 'id';
  const dict = load(lang);
  const custom = new Set((opts.custom || []).map((w) => normalize(w)).filter(Boolean));
  const counts = new Map();
  let total = 0;
  let known = 0;
  for (const raw of tokenize(text)) {
    const w = normalize(raw);
    if (!w || w.length < 3) { total++; known++; continue; }
    if (/\d/.test(w)) { total++; known++; continue; }
    total++;
    if (dict.has(w) || custom.has(w)) { known++; continue; }
    if (lang === 'id' && rootOf(w, dict, custom)) { known++; continue; }
    // Plurals/hyphenated forms: accept when every part is known.
    const parts = w.split(/[-']/).filter(Boolean);
    if (parts.length > 1 && parts.every((p) => dict.has(p) || custom.has(p))) { known++; continue; }
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  const unknown = [...counts.entries()]
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
  return { unknown, known, total, lang, dictionarySize: dict.size };
}

module.exports = { checkText, tokenize, normalize };
