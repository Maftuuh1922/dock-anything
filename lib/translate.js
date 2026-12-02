#!/usr/bin/env node
/*
 * Translation through the same AI provider the chat panel uses. Batched: one
 * request per screenful of paragraphs, answered as a JSON array so the caller
 * can keep paragraph alignment between pane A and pane B.
 */
'use strict';

const AI = require('./ai-providers');

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const LANG = {
  id: 'Indonesian', en: 'English', es: 'Spanish', fr: 'French', de: 'German',
  ar: 'Arabic', zh: 'Chinese (Simplified)', ja: 'Japanese', ko: 'Korean',
  ms: 'Malay', th: 'Thai', vi: 'Vietnamese', hi: 'Hindi', ru: 'Russian',
};

async function request(cfg, key, prompt, fetchFn) {
  const base = String(cfg.baseUrl || '').replace(/\/+$/, '');
  if (!base) throw new Error('no AI provider configured (Settings → Penyedia AI)');
  if (cfg.api === 'anthropic') {
    const res = await fetchFn(base + '/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: cfg.model, max_tokens: 4000, temperature: 0,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error((data.error && data.error.message) || ('HTTP ' + res.status));
    return (data.content || []).map((c) => c.text || '').join('');
  }
  const res = await fetchFn(base + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model: cfg.model, temperature: 0, max_tokens: 4000,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error((data.error && (data.error.message || data.error.code)) || ('HTTP ' + res.status));
  const choice = (data.choices || [])[0] || {};
  const msg = choice.message || {};
  return msg.content || msg.reasoning_content || '';
}

function parseArray(text, expected) {
  const raw = String(text || '').trim();
  const fenced = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = fenced.indexOf('[');
  const end = fenced.lastIndexOf(']');
  if (start === -1 || end === -1) throw new Error('model did not return a JSON array');
  let arr;
  try { arr = JSON.parse(fenced.slice(start, end + 1)); }
  catch (e) { throw new Error('translation JSON is invalid'); }
  if (!Array.isArray(arr)) throw new Error('translation is not an array');
  const out = arr.map((x) => (typeof x === 'string' ? x : String(x == null ? '' : x)));
  while (out.length < expected) out.push('');
  return out.slice(0, expected);
}

/**
 * @param {string[]} texts
 * @param {{from?:string,to?:string,batch?:number}} opts
 * @returns {Promise<string[]>} aligned translations
 */
async function translateTexts(texts, opts = {}) {
  const list = (texts || []).map((t) => String(t == null ? '' : t));
  if (!list.length) return [];
  const cfg = AI.resolveProviderConfig();
  const key = AI.getApiKey();
  if (cfg.needsKey && !key) {
    const err = new Error('no API key for provider ' + cfg.provider + ' (Settings → Penyedia AI)');
    err.code = 'NO_KEY';
    throw err;
  }
  const from = LANG[opts.from] || opts.from || 'Indonesian';
  const to = LANG[opts.to] || opts.to || 'English';
  const fetchFn = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') throw new Error('fetch is not available');

  const out = [];
  for (const group of chunk(list, opts.batch || 25)) {
    const withText = group.filter((t) => t.trim() !== '');
    if (!withText.length) { out.push(...group.map(() => '')); continue; }
    const prompt = [
      'You are a translation engine.',
      'Translate every string in the JSON array from ' + from + ' to ' + to + '.',
      'Keep the same order and the same number of items. Do not add explanations.',
      'Preserve punctuation, line breaks and numbers. Respond with ONLY a JSON array of strings.',
      JSON.stringify(withText),
    ].join('\n');
    const raw = await request(cfg, key, prompt, fetchFn);
    const translated = parseArray(raw, withText.length);
    let k = 0;
    for (const t of group) out.push(t.trim() === '' ? '' : (translated[k++] || ''));
  }
  return out;
}

module.exports = { translateTexts, LANG };
