#!/usr/bin/env node
/*
 * DockAnything AI provider registry + settings.
 *
 * One place owns "which AI talks to Dock": the preset list, the
 * resolution order (env > file config > preset default), the config
 * file, the public view (key never leaves this module), and the
 * connection probe (GET {baseUrl}/models).
 *
 * Presets (verified against primary sources, 2026-12-02):
 *   - openai:   https://api.openai.com/v1, model gpt-4o-mini, key required.
 *   - hermes:   the Hermes Agent API server (Nous Research) — enable with
 *     API_SERVER_ENABLED=true + API_SERVER_KEY in ~/.hermes/.env, then
 *     `hermes gateway` (listens on 127.0.0.1:8642). Base URL
 *     http://localhost:8642/v1, model "hermes-agent" (the agent itself;
 *     GET /v1/models lists profile names). Docs:
 *     https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server
 *     Hermes returns plain text, not a JSON envelope, so jsonMode is false:
 *     Dock does not send response_format and parses the reply leniently
 *     (JSON envelope when present, otherwise reply text, no actions).
 *   - opencode: OpenCode's own `opencode serve` (port 4096) is NOT
 *     OpenAI-compatible — it speaks OpenCode's session API. Dock talks to
 *     the community OpenCode Bridge instead
 *     (github.com/bcfnjxbtd/opencode-bridge-landing — needs Node 18+ and
 *     OpenCode v2; run `opencode service start`, then start the bridge),
 *     which exposes OpenCode models over OpenAI chat completions on
 *     127.0.0.1:8080. No key required (the bridge accepts any string).
 *     Model must be one the bridge lists at GET /v1/models
 *     (example: opencode/hy4-flash-free). jsonMode is false for the same
 *     reason as Hermes.
 *   - custom:   any OpenAI-compatible server (Ollama, vLLM, LiteLLM,
 *     LM Studio, …). Base URL + model are fully user-editable.
 *   - claude:   Anthropic's Messages API (api.anthropic.com/v1/messages) —
 *     NOT OpenAI-compatible: it takes the system prompt as a top-level
 *     field, messages without a system role, x-api-key +
 *     anthropic-version headers, and returns content blocks
 *     ([{type:'text', text}]). Default model claude-sonnet-5-5
 *     (Anthropic docs, 2026-12-02: Sonnet 4.5 retired 2026-11-30, replaced
 *     by Sonnet 5.5; Opus 5.5 is the docs' general starting point, Sonnet
 *     5.5 the balanced default — the model field stays user-editable).
 *     jsonMode is false: Claude has no response_format, so Dock asks for
 *     JSON in the system prompt and parses leniently like Hermes.
 *
 * Each preset carries `api`: 'openai' (chat completions) or 'anthropic'
 * (Messages API). The chat adapter (server/chat.js) and the connection
 * probe branch on it — same public seams, different wire shape.
 *
 * Backward compatible: env DOCK_AI_API_KEY / DOCK_AI_BASE_URL /
 * DOCK_AI_MODEL and the legacy DOCK_AI_* keys in the config file still
 * work. Precedence per field: DOCK_AI_PROVIDER pins the whole env set
 * (when it is set, the env vars win); otherwise the provider's SAVED
 * settings win over the env vars, and env vars are the fallback for
 * providers with nothing saved. The saved-beats-env rule is what
 * makes one-click switching work when an old DOCK_AI_API_KEY lingers
 * in the shell — otherwise switching to Claude would send the OpenAI
 * key to Anthropic. A setup with no saved settings at all behaves
 * exactly as before (env wins).
 *
 * The key is NEVER returned by any function here, NEVER logged, and
 * NEVER committed — it only travels in the Authorization header of the
 * provider request itself. The config file is written mode 0600.
 *
 * Zero runtime dependencies.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4o-mini';
// Network error codes that mean the server is not there at all (refused
// connection, unresolvable host) — one list for the probe's unreachable
// check, whether the code arrives as an error cause (undici) or inside
// the message (a plain Error).
const UNREACHABLE_CODES = ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'EAI_AGAIN'];
// The Anthropic API version Dock sends. 2023-06-01 is the long-stable
// Messages API version; newer versions (e.g. 2026-10-21) reject sampling
// parameters, which Dock never sends to Claude anyway.
const ANTHROPIC_VERSION = '2023-06-01';

const PRESETS = Object.freeze([
  Object.freeze({
    id: 'openai',
    name: 'OpenAI',
    baseUrl: DEFAULT_BASE_URL,
    model: DEFAULT_MODEL,
    needsKey: true,
    jsonMode: true,
    api: 'openai',
    hint: 'Get a key at platform.openai.com/api-keys and paste it below.',
  }),
  Object.freeze({
    id: 'hermes',
    name: 'Hermes (Nous)',
    baseUrl: 'http://localhost:8642/v1',
    model: 'hermes-agent',
    needsKey: true,
    jsonMode: false,
    api: 'openai',
    hint: 'Run the Hermes API server first: add API_SERVER_ENABLED=true and '
      + 'API_SERVER_KEY=<key> to ~/.hermes/.env, then run `hermes gateway` '
      + '(listens on 127.0.0.1:8642). The key below must match API_SERVER_KEY. '
      + 'Model "hermes-agent" is the agent itself.',
  }),
  Object.freeze({
    id: 'opencode',
    name: 'OpenCode (via Bridge)',
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'opencode/hy4-flash-free',
    needsKey: false,
    jsonMode: false,
    api: 'openai',
    hint: 'Needs the community OpenCode Bridge '
      + '(github.com/bcfnjxbtd/opencode-bridge-landing — Node 18+, OpenCode v2): '
      + 'run `opencode service start`, then start the bridge (127.0.0.1:8080). '
      + 'OpenCode\'s own `opencode serve` (port 4096) is NOT OpenAI-compatible, so Dock '
      + 'talks to the bridge, not to serve directly. The model must be one '
      + 'the bridge lists at GET /v1/models.',
  }),
  Object.freeze({
    id: 'custom',
    name: 'Custom (OpenAI-compatible)',
    baseUrl: '',
    model: '',
    needsKey: true,
    jsonMode: true,
    api: 'openai',
    hint: 'Any server that speaks OpenAI chat completions '
      + '(POST /v1/chat/completions): Ollama, vLLM, LiteLLM, LM Studio, … — '
      + 'paste its base URL (with /v1) and model.',
  }),
  Object.freeze({
    id: 'claude',
    name: 'Claude (Anthropic)',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-5-5',
    needsKey: true,
    jsonMode: false,
    api: 'anthropic',
    hint: 'Get a key at console.anthropic.com/settings/keys and paste it '
      + 'below. Dock calls the Anthropic Messages API '
      + '(POST /v1/messages) — not OpenAI-compatible — with model '
      + 'claude-sonnet-5-5 by default; change the model to any current '
      + 'Claude model (e.g. claude-opus-5-5, claude-haiku-5-5).',
  }),
]);

const CUSTOM_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    needsKey: true,
    hint: 'Get a free/paid key at aistudio.google.com/apikey — uses Gemini OpenAI-compatible endpoint.',
  }),
  Object.freeze({
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
    needsKey: true,
    hint: 'Access 200+ models (Claude, GPT, Gemini, Llama, DeepSeek) with one key at openrouter.ai/keys.',
  }),
  Object.freeze({
    id: 'groq',
    name: 'Groq (Ultra-Fast)',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    needsKey: true,
    hint: 'Free & ultra-fast inference at console.groq.com/keys.',
  }),
  Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    needsKey: true,
    hint: 'Get an API key at platform.deepseek.com.',
  }),
  Object.freeze({
    id: 'ollama',
    name: 'Ollama (Local, Free)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llama3.2',
    needsKey: false,
    hint: '100% local & private — run `ollama serve` + `ollama pull llama3.2`. No API key needed!',
  }),
  Object.freeze({
    id: 'lmstudio',
    name: 'LM Studio (Local)',
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
    needsKey: false,
    hint: 'Start LM Studio Local Server on port 1234. No API key needed!',
  }),
]);

function isLocalEndpoint(urlStr) {
  try {
    const u = new URL(String(urlStr || ''));
    const h = u.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch (e) {
    return false;
  }
}

function listCustomTemplates() {
  return CUSTOM_TEMPLATES.map((t) => Object.assign({}, t));
}

function listProviders() {
  return PRESETS.map((p) => Object.assign({}, p));
}

function getPreset(id) {
  if (typeof id !== 'string' || !id) return null;
  return PRESETS.find((p) => p.id === id) || null;
}

function configFilePath() {
  return path.join(os.homedir(), '.config', 'dock-anything', 'config.json');
}

function readAiConfig(configPath) {
  const file = configPath || configFilePath();
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const cfg = JSON.parse(raw);
    return cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {};
  } catch (e) {
    return {};
  }
}

const KNOWN_FIELDS = ['provider', 'baseUrl', 'model', 'apiKey'];
const PROVIDER_FIELDS = ['baseUrl', 'model', 'apiKey'];

/**
 * Auth headers for the Anthropic API: x-api-key + anthropic-version.
 * One builder for the probe (testProvider) and the chat adapter
 * (server/chat.js) — Anthropic rejects Bearer tokens.
 */
function anthropicHeaders(apiKey) {
  return Object.assign(
    { 'anthropic-version': ANTHROPIC_VERSION },
    apiKey ? { 'x-api-key': apiKey } : {},
  );
}

/**
 * Parse a base URL, or return null when it is not an http(s) URL.
 * One helper for validateAiSettings and testProvider (the same check
 * written twice was a duplicated-code smell).
 */
function parseHttpUrl(s) {
  if (typeof s !== 'string' || !s.trim()) return null;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return u;
}

/**
 * Validate a settings patch. Returns an error string, or null when valid.
 * Only known fields are accepted; anything else is rejected here so the
 * config file can never be used to smuggle arbitrary keys.
 */
function validateAiSettings(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return 'body must be an object: {provider?, baseUrl?, model?, apiKey?}';
  }
  for (const k of Object.keys(patch)) {
    if (!KNOWN_FIELDS.includes(k)) return `unknown field: ${k}`;
  }
  if (patch.provider !== undefined && !getPreset(patch.provider)) {
    return `unknown provider: ${patch.provider} (use ${PRESETS.map((p) => p.id).join(', ')})`;
  }
  if (patch.baseUrl !== undefined) {
    if (typeof patch.baseUrl !== 'string' || !patch.baseUrl.trim()) {
      return 'baseUrl must be a non-empty string';
    }
    if (!parseHttpUrl(patch.baseUrl)) {
      return `baseUrl must be an http(s) URL: ${patch.baseUrl}`;
    }
  }
  if (patch.model !== undefined) {
    if (typeof patch.model !== 'string' || !patch.model.trim() || patch.model.length > 200) {
      return 'model must be a non-empty string (max 200 chars)';
    }
  }
  if (patch.apiKey !== undefined && typeof patch.apiKey !== 'string') {
    return 'apiKey must be a string';
  }
  return null;
}

/**
 * Per-provider settings from the config file: fileCfg.providers[id], or
 * {}. Sanitised — a hand-edited file can hold anything, so only
 * string-valued baseUrl/model/apiKey survive.
 */
function providerSettings(fileCfg, id) {
  const all = fileCfg && typeof fileCfg === 'object' ? fileCfg.providers : null;
  const one = all && typeof all === 'object' && !Array.isArray(all) ? all[id] : null;
  if (!one || typeof one !== 'object' || Array.isArray(one)) return {};
  const out = {};
  for (const k of PROVIDER_FIELDS) {
    if (typeof one[k] === 'string' && one[k] !== '') out[k] = one[k];
  }
  return out;
}

/**
 * Which provider the flat legacy fields (baseUrl/model/apiKey,
 * DOCK_AI_*) belong to: the provider named by fileCfg.provider when it
 * is a known preset, otherwise the resolved provider. A file written
 * before per-provider storage has no `providers` map, so its flat
 * fields belong to its provider (or the resolved default when the
 * provider field is absent); an unknown provider id falls back to the
 * resolved provider, keeping the old flat-fields behaviour.
 */
function flatFieldsOwner(fileCfg, resolvedProvider) {
  const named = fileCfg && typeof fileCfg.provider === 'string' ? getPreset(fileCfg.provider) : null;
  return named ? named.id : resolvedProvider;
}

/**
 * The file's saved settings for one provider: the per-provider map
 * entry merged with the flat legacy fields (which belong to the
 * provider named by fileCfg.provider, or the resolved provider when
 * the file names none / an unknown one). One place owns the fallback
 * chain — resolveProviderConfig and getApiKeyFor both read through it.
 */
function fileSettingsFor(fileCfg, provider) {
  const stored = providerSettings(fileCfg, provider);
  const legacy = flatFieldsOwner(fileCfg, provider) === provider ? fileCfg : {};
  return {
    baseUrl: stored.baseUrl || legacy.baseUrl || legacy.DOCK_AI_BASE_URL || '',
    model: stored.model || legacy.model || legacy.DOCK_AI_MODEL || '',
    apiKey: stored.apiKey || legacy.apiKey || legacy.DOCK_AI_API_KEY || '',
  };
}

/**
 * Copy the flat fields (which describe `providerId`) into
 * merged.providers[providerId], so switching away and back restores
 * them. A missing key means "cleared" — it is dropped from the
 * snapshot instead of resurrecting an old key.
 */
function snapshotFlatInto(merged, providerId) {
  const snap = providerSettings(merged, providerId);
  for (const k of PROVIDER_FIELDS) {
    if (typeof merged[k] === 'string' && merged[k] !== '') snap[k] = merged[k];
  }
  for (const [flatKey, k] of [['DOCK_AI_BASE_URL', 'baseUrl'], ['DOCK_AI_MODEL', 'model'], ['DOCK_AI_API_KEY', 'apiKey']]) {
    if (typeof merged[flatKey] === 'string' && merged[flatKey] !== '' && snap[k] === undefined) snap[k] = merged[flatKey];
  }
  if (merged.apiKey === undefined && merged.DOCK_AI_API_KEY === undefined) delete snap.apiKey;
  if (Object.keys(snap).length) {
    merged.providers = Object.assign({}, merged.providers, { [providerId]: snap });
  }
}

/**
 * Mirror one provider's stored settings (or its preset defaults) into
 * the flat fields, so the flat mirror always describes the active
 * provider — old readers that only know the flat fields keep working.
 */
function mirrorProviderIntoFlat(merged, providerId) {
  const preset = getPreset(providerId) || getPreset('custom');
  const stored = providerSettings(merged, providerId);
  merged.provider = providerId;
  merged.baseUrl = stored.baseUrl || preset.baseUrl || '';
  merged.model = stored.model || preset.model || '';
  if (stored.apiKey) merged.apiKey = stored.apiKey;
  else { delete merged.apiKey; delete merged.DOCK_AI_API_KEY; }
  if (!merged.baseUrl) delete merged.baseUrl;
  if (!merged.model) delete merged.model;
}

/**
 * Merge a validated patch into the config file. Settings are stored
 * per provider (merged.providers[id]) and mirrored into the flat
 * fields for the active provider, so switching provider is one click
 * and switching back restores that provider's base URL, model and key.
 * An empty apiKey clears the stored key for that provider. Existing
 * fields not in the patch are kept. Returns the public view (never the
 * key) — getApiKey() is the only way to read the key back.
 */
function writeAiConfig(patch, configPath) {
  const file = configPath || configFilePath();
  // Merge known fields only — unknown fields are dropped, never stored.
  const known = {};
  for (const k of KNOWN_FIELDS) if (patch[k] !== undefined) known[k] = patch[k];
  const err = validateAiSettings(known);
  if (err) throw new Error(err);
  const merged = readAiConfig(file);
  const oldProvider = (merged.provider && getPreset(merged.provider)) ? merged.provider : 'openai';
  const targetId = known.provider || oldProvider;
  // Switching provider: snapshot the flat fields (they describe the
  // old provider) before they are re-mirrored for the new one.
  if (known.provider && known.provider !== oldProvider) {
    snapshotFlatInto(merged, oldProvider);
  }
  const stored = providerSettings(merged, targetId);
  if (known.baseUrl !== undefined) stored.baseUrl = known.baseUrl;
  if (known.model !== undefined) stored.model = known.model;
  if (known.apiKey !== undefined) {
    if (known.apiKey === '') delete stored.apiKey;
    else stored.apiKey = known.apiKey;
  }
  if (Object.keys(stored).length) {
    merged.providers = Object.assign({}, merged.providers, { [targetId]: stored });
  } else if (merged.providers) {
    delete merged.providers[targetId];
    if (!Object.keys(merged.providers).length) delete merged.providers;
  }
  mirrorProviderIntoFlat(merged, targetId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Atomic + 0600 from the first byte: write a temp file in the same
  // directory (mode 0600 on creation, so the key is never readable by
  // other local users), then rename over the target — same pattern as
  // lib/tenant.js saveStore. A crash mid-write leaves the old file
  // intact instead of a corrupt half-written config.
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
  return publicSettings({ fileCfg: merged });
}

/**
 * Resolve the effective provider config. Resolution order, per field:
 * DOCK_AI_PROVIDER pins the whole env set — when it is set, the env
 * vars win. Otherwise the provider's SAVED file settings win over the
 * env vars, and env vars are the fallback for providers with nothing
 * saved. The returned object never contains the key itself.
 * overriddenByEnv reports, per field, whether the env var actually
 * determined the value (not merely whether it is set).
 */
function resolveProviderConfig(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const fileCfg = o.fileCfg || readAiConfig(o.configPath);
  const rawProvider = env.DOCK_AI_PROVIDER || fileCfg.provider || 'openai';
  const preset = getPreset(rawProvider) || getPreset('custom');
  const provider = preset.id;
  const file = fileSettingsFor(fileCfg, provider);
  const envPinned = !!env.DOCK_AI_PROVIDER;
  const baseUrl = String(
    envPinned
      ? (env.DOCK_AI_BASE_URL || file.baseUrl || preset.baseUrl || '')
      : (file.baseUrl || env.DOCK_AI_BASE_URL || preset.baseUrl || ''),
  ).replace(/\/+$/, '');
  // Normalise types: a corrupt config could hold a non-string model.
  const model = String(
    envPinned
      ? (env.DOCK_AI_MODEL || file.model || preset.model || '')
      : (file.model || env.DOCK_AI_MODEL || preset.model || ''),
  );
  const apiKey = resolveApiKey(env, fileCfg, provider);
  const hasKey = !!apiKey;
  const effectiveNeedsKey = (provider === 'custom' && isLocalEndpoint(baseUrl)) ? false : preset.needsKey;
  const mode = baseUrl && (hasKey || !effectiveNeedsKey) ? 'provider' : 'local';
  return {
    provider,
    name: preset.name,
    baseUrl,
    model,
    hasKey,
    mode,
    api: preset.api,
    jsonMode: preset.jsonMode,
    needsKey: effectiveNeedsKey,
    overriddenByEnv: {
      provider: envPinned,
      baseUrl: !!env.DOCK_AI_BASE_URL && (envPinned || !file.baseUrl),
      model: !!env.DOCK_AI_MODEL && (envPinned || !file.model),
      apiKey: !!env.DOCK_AI_API_KEY && (envPinned || !file.apiKey),
    },
  };
}

/** The key for one provider: the saved file key when one exists,
 *  otherwise the env key — except when DOCK_AI_PROVIDER pins the env
 *  set, in which case the env key wins. One helper for
 *  resolveProviderConfig (hasKey) and getApiKey (the value itself). */
function resolveApiKey(env, fileCfg, provider) {
  const fileKey = getApiKeyFor(provider, { fileCfg });
  if (env.DOCK_AI_PROVIDER) return env.DOCK_AI_API_KEY || fileKey;
  return fileKey || env.DOCK_AI_API_KEY || '';
}

/** The stored key for one provider, from the config file only (no env).
 *  Used by the test-candidate probe, which must test exactly the
 *  provider the form shows. */
function getApiKeyFor(providerId, opts) {
  const o = opts || {};
  const fileCfg = o.fileCfg || readAiConfig(o.configPath);
  const preset = getPreset(providerId) || getPreset('custom');
  return fileSettingsFor(fileCfg, preset.id).apiKey;
}

/** Internal: the raw key for the RESOLVED provider, for the
 *  Authorization / x-api-key header only.
 *  Never exposed via REST, CLI output, or any public view. */
function getApiKey(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const fileCfg = o.fileCfg || readAiConfig(o.configPath);
  const resolved = resolveProviderConfig({ env, fileCfg });
  return resolveApiKey(env, fileCfg, resolved.provider);
}
function publicSettings(opts) {
  const o = opts || {};
  const resolved = resolveProviderConfig(o);
  const fileCfg = o.fileCfg || readAiConfig(o.configPath);
  // Each provider card reports whether a key is stored for THAT
  // provider, so the editor can mark it ready / needs-key without ever
  // seeing the key. The active provider's hasKey includes an env key
  // (it is the key the next chat would use); the others are file-only.
  const providers = listProviders().map((p) => Object.assign({}, p, {
    hasKey: p.id === resolved.provider ? resolved.hasKey : !!getApiKeyFor(p.id, { fileCfg }),
  }));
  return Object.assign({}, resolved, { providers, customTemplates: listCustomTemplates() });
}

/** Capability probe — safe to expose: mode + model only, never key detail. */
function getCapabilities(opts) {
  const cfg = resolveProviderConfig(opts);
  return { mode: cfg.mode, model: cfg.model };
}

/**
 * Probe a provider: GET {baseUrl}/models with the key (when present).
 * Returns {ok, baseUrl, model, models, error}. Never includes the key.
 * fetchImpl is injected for tests; defaults to global fetch.
 */
async function testProvider(opts) {
  const o = opts || {};
  const baseUrl = String(o.baseUrl || '').replace(/\/+$/, '');
  const model = o.model || '';
  if (!baseUrl) {
    return { ok: false, baseUrl, model, models: [], error: 'no base URL configured — pick a provider or set a custom base URL' };
  }
  if (!parseHttpUrl(baseUrl)) {
    return { ok: false, baseUrl, model, models: [], error: `base URL must be an http(s) URL: ${baseUrl}` };
  }
  const fetchFn = o.fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return { ok: false, baseUrl, model, models: [], error: 'fetch is not available in this Node runtime' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), o.timeoutMs ?? 10000);
  // Anthropic's /v1/models needs its own auth: x-api-key +
  // anthropic-version, never a Bearer token (Anthropic rejects it).
  const headers = o.api === 'anthropic'
    ? anthropicHeaders(o.apiKey)
    : Object.assign(
      {},
      o.apiKey ? { Authorization: 'Bearer ' + o.apiKey } : {},
      /openrouter\.ai/i.test(baseUrl) ? { 'HTTP-Referer': 'https://dockanything.dev', 'X-Title': 'DockAnything' } : {},
    );
  let res;
  try {
    res = await fetchFn(baseUrl + '/models', {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const reason = String((e && e.message) || e);
    // A refused connection (or unresolvable host) means the server is
    // not there at all — say so in plain language, and flag it, so the
    // editor can show the provider's run command next to the error
    // instead of a bare "fetch failed". Undici wraps the cause
    // (TypeError 'fetch failed', cause.code ECONNREFUSED); a plain
    // Error carries the code in its message instead.
    const causeCode = e && e.cause && e.cause.code;
    const isUnreachable = UNREACHABLE_CODES.includes(causeCode)
      || UNREACHABLE_CODES.some((c) => reason.includes(c));
    if (isUnreachable) {
      return {
        ok: false, baseUrl, model, models: [],
        error: `cannot reach ${baseUrl} — is the server running? (${reason})`,
        unreachable: true,
      };
    }
    return { ok: false, baseUrl, model, models: [], error: reason };
  }
  clearTimeout(timer);
  if (!res.ok) {
    // Status only: a provider error body could echo request details,
    // so it is never copied into the failure message.
    return {
      ok: false, baseUrl, model, models: [],
      error: `provider error: HTTP ${res.status}`,
    };
  }
  let data;
  try {
    data = await res.json();
  } catch (e) {
    return { ok: false, baseUrl, model, models: [], error: 'provider returned invalid JSON from /models' };
  }
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : []);
  const models = list
    .map((m) => (typeof m === 'string' ? m : (m && m.id)))
    .filter((m) => typeof m === 'string' && m);
  return { ok: true, baseUrl, model, models, error: '' };
}

module.exports = {
  PRESETS,
  CUSTOM_TEMPLATES,
  listProviders,
  listCustomTemplates,
  isLocalEndpoint,
  getPreset,
  configFilePath,
  readAiConfig,
  writeAiConfig,
  validateAiSettings,
  resolveProviderConfig,
  publicSettings,
  getCapabilities,
  getApiKey,
  getApiKeyFor,
  anthropicHeaders,
  testProvider,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  ANTHROPIC_VERSION,
};
