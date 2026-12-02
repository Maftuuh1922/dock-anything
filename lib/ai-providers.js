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
 *
 * Backward compatible: env DOCK_AI_API_KEY / DOCK_AI_BASE_URL /
 * DOCK_AI_MODEL and the legacy DOCK_AI_* keys in the config file still
 * win over the preset, exactly as server/chat.js did before.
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

const PRESETS = Object.freeze([
  Object.freeze({
    id: 'openai',
    name: 'OpenAI',
    baseUrl: DEFAULT_BASE_URL,
    model: DEFAULT_MODEL,
    needsKey: true,
    jsonMode: true,
    hint: 'Get a key at platform.openai.com/api-keys and paste it below.',
  }),
  Object.freeze({
    id: 'hermes',
    name: 'Hermes (Nous)',
    baseUrl: 'http://localhost:8642/v1',
    model: 'hermes-agent',
    needsKey: true,
    jsonMode: false,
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
    hint: 'Any server that speaks OpenAI chat completions '
      + '(POST /v1/chat/completions): Ollama, vLLM, LiteLLM, LM Studio, … — '
      + 'paste its base URL (with /v1) and model.',
  }),
]);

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
 * Merge a validated patch into the config file. An empty apiKey
 * clears the stored key. Existing fields not in the patch are kept.
 * Returns the public view (never the key) — getApiKey() is the only
 * way to read the key back.
 */
function writeAiConfig(patch, configPath) {
  const file = configPath || configFilePath();
  // Merge known fields only — unknown fields are dropped, never stored.
  const known = {};
  for (const k of KNOWN_FIELDS) if (patch[k] !== undefined) known[k] = patch[k];
  const err = validateAiSettings(known);
  if (err) throw new Error(err);
  const merged = readAiConfig(file);
  for (const k of KNOWN_FIELDS) {
    if (patch[k] === undefined) continue;
    if (k === 'apiKey' && patch[k] === '') {
      delete merged.apiKey;
      delete merged.DOCK_AI_API_KEY;
      continue;
    }
    merged[k] = patch[k];
  }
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
 * env var > config file (canonical or legacy DOCK_AI_* key) > preset
 * default. The returned object never contains the key itself.
 */
function resolveProviderConfig(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const fileCfg = o.fileCfg || readAiConfig(o.configPath);
  const rawProvider = env.DOCK_AI_PROVIDER || fileCfg.provider || 'openai';
  const preset = getPreset(rawProvider) || getPreset('custom');
  const provider = preset.id;
  const baseUrl = String(
    env.DOCK_AI_BASE_URL || fileCfg.baseUrl || fileCfg.DOCK_AI_BASE_URL || preset.baseUrl || '',
  ).replace(/\/+$/, '');
  // Normalise types: a corrupt config could hold a non-string model.
  const model = String(env.DOCK_AI_MODEL || fileCfg.model || fileCfg.DOCK_AI_MODEL || preset.model || '');
  const apiKey = env.DOCK_AI_API_KEY || fileCfg.apiKey || fileCfg.DOCK_AI_API_KEY || '';
  const hasKey = !!apiKey;
  const mode = baseUrl && (hasKey || !preset.needsKey) ? 'provider' : 'local';
  return {
    provider,
    name: preset.name,
    baseUrl,
    model,
    hasKey,
    mode,
    jsonMode: preset.jsonMode,
    needsKey: preset.needsKey,
    overriddenByEnv: {
      provider: !!env.DOCK_AI_PROVIDER,
      baseUrl: !!env.DOCK_AI_BASE_URL,
      model: !!env.DOCK_AI_MODEL,
      apiKey: !!env.DOCK_AI_API_KEY,
    },
  };
}

/** Internal: the raw key, for the Authorization header only.
 *  Never exposed via REST, CLI output, or any public view. */
function getApiKey(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const fileCfg = o.fileCfg || readAiConfig(o.configPath);
  return env.DOCK_AI_API_KEY || fileCfg.apiKey || fileCfg.DOCK_AI_API_KEY || '';
}
function publicSettings(opts) {
  const resolved = resolveProviderConfig(opts);
  return Object.assign({}, resolved, { providers: listProviders() });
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
  let res;
  try {
    res = await fetchFn(baseUrl + '/models', {
      method: 'GET',
      headers: Object.assign(
        {},
        o.apiKey ? { Authorization: 'Bearer ' + o.apiKey } : {},
      ),
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, baseUrl, model, models: [], error: String((e && e.message) || e) };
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
  listProviders,
  getPreset,
  configFilePath,
  readAiConfig,
  writeAiConfig,
  validateAiSettings,
  resolveProviderConfig,
  publicSettings,
  getCapabilities,
  getApiKey,
  testProvider,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
};
