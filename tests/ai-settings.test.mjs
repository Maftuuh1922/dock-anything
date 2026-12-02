/*
 * AI Settings test: provider registry + config file + connection probe
 * (lib/ai-providers.js), the settings REST endpoints (server/api.js),
 * and `dock ai` (server/ai-cli.js).
 *
 *   node tests/ai-settings.test.mjs
 *
 * TDD seams (one public boundary each):
 *   - registry: listProviders / getPreset / resolveProviderConfig
 *     (pure: env + file config in, resolved provider out)
 *   - config file: readAiConfig / writeAiConfig (explicit path, 0600,
 *     merge-only-known-fields, key never logged)
 *   - probe: testProvider (injected fetch, GET {baseUrl}/models)
 *   - REST: GET/POST /api/v1/settings/ai, POST /api/v1/settings/ai/test
 *     against a real spawned server in a temp HOME (key never echoed)
 *   - CLI: `dock ai` via node bin/dock.js in a temp HOME
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const AI = require(path.join(ROOT, 'lib', 'ai-providers.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-ai-settings-'));
const cfgPath = (name) => path.join(tmp, name || 'config.json');

const ENV_KEYS = ['DOCK_AI_PROVIDER', 'DOCK_AI_API_KEY', 'DOCK_AI_BASE_URL', 'DOCK_AI_MODEL'];
const savedEnv = {};
before(() => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
});
after(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

// --- registry ---------------------------------------------------------------

test('registry lists five presets with no key material', () => {
  const list = AI.listProviders();
  assert.deepEqual(list.map((p) => p.id), ['openai', 'hermes', 'opencode', 'custom', 'claude']);
  for (const p of list) {
    assert.equal(typeof p.name, 'string');
    assert.equal(typeof p.baseUrl, 'string');
    assert.equal(typeof p.model, 'string');
    assert.equal(typeof p.needsKey, 'boolean');
    assert.equal(typeof p.jsonMode, 'boolean');
    assert.equal(typeof p.api, 'string');
    assert.equal(typeof p.hint, 'string');
    assert.ok(!('apiKey' in p) && !JSON.stringify(p).includes('sk-'), p.id);
  }
});

test('hermes preset points at the local Hermes API server', () => {
  const h = AI.getPreset('hermes');
  assert.equal(h.baseUrl, 'http://localhost:8642/v1');
  assert.equal(h.model, 'hermes-agent');
  assert.equal(h.needsKey, true);
  assert.equal(h.jsonMode, false);
});

test('opencode preset points at the local OpenCode Bridge', () => {
  const o = AI.getPreset('opencode');
  assert.equal(o.baseUrl, 'http://127.0.0.1:8080/v1');
  assert.equal(o.needsKey, false);
  assert.equal(o.jsonMode, false);
});

test('claude preset points at the Anthropic Messages API', () => {
  const c = AI.getPreset('claude');
  assert.equal(c.baseUrl, 'https://api.anthropic.com/v1');
  assert.equal(c.model, 'claude-sonnet-5-5');
  assert.equal(c.needsKey, true);
  assert.equal(c.jsonMode, false);
  assert.equal(c.api, 'anthropic');
});

test('openai preset keeps the historical defaults', () => {
  const o = AI.getPreset('openai');
  assert.equal(o.baseUrl, 'https://api.openai.com/v1');
  assert.equal(o.model, 'gpt-4o-mini');
  assert.equal(o.needsKey, true);
  assert.equal(o.jsonMode, true);
  assert.equal(o.api, 'openai');
});

test('unknown preset id returns null', () => {
  assert.equal(AI.getPreset('nope'), null);
  assert.equal(AI.getPreset(''), null);
  assert.equal(AI.getPreset(undefined), null);
});

// --- resolution: env > file > preset default --------------------------------

test('resolve with nothing configured falls back to the OpenAI preset, local mode', () => {
  const r = AI.resolveProviderConfig({ env: {}, fileCfg: {} });
  assert.equal(r.provider, 'openai');
  assert.equal(r.baseUrl, 'https://api.openai.com/v1');
  assert.equal(r.model, 'gpt-4o-mini');
  assert.equal(r.hasKey, false);
  assert.equal(r.mode, 'local');
  assert.equal(r.jsonMode, true);
  assert.deepEqual(r.overriddenByEnv, { provider: false, baseUrl: false, model: false, apiKey: false });
});

test('resolve from a hermes file config: provider mode, no JSON mode', () => {
  const r = AI.resolveProviderConfig({
    env: {},
    fileCfg: { provider: 'hermes', apiKey: 'hermes-secret' },
  });
  assert.equal(r.provider, 'hermes');
  assert.equal(r.baseUrl, 'http://localhost:8642/v1');
  assert.equal(r.model, 'hermes-agent');
  assert.equal(r.hasKey, true);
  assert.equal(r.mode, 'provider');
  assert.equal(r.jsonMode, false);
});

test('resolve: opencode needs no key, so it is provider mode without one', () => {
  const r = AI.resolveProviderConfig({ env: {}, fileCfg: { provider: 'opencode' } });
  assert.equal(r.provider, 'opencode');
  assert.equal(r.hasKey, false);
  assert.equal(r.mode, 'provider');
});

test('resolve: env wins over the file config for every field', () => {
  const r = AI.resolveProviderConfig({
    env: {
      DOCK_AI_PROVIDER: 'custom',
      DOCK_AI_BASE_URL: 'https://env.example/v1/',
      DOCK_AI_MODEL: 'env-model',
      DOCK_AI_API_KEY: 'env-key',
    },
    fileCfg: { provider: 'hermes', baseUrl: 'http://file/v1', model: 'file-model', apiKey: 'file-key' },
  });
  assert.equal(r.provider, 'custom');
  assert.equal(r.baseUrl, 'https://env.example/v1');
  assert.equal(r.model, 'env-model');
  assert.equal(r.hasKey, true);
  assert.deepEqual(r.overriddenByEnv, { provider: true, baseUrl: true, model: true, apiKey: true });
});

test('resolve: an unknown provider id in the file falls back to custom', () => {
  const r = AI.resolveProviderConfig({ env: {}, fileCfg: { provider: 'mystery', baseUrl: 'http://x/v1', model: 'm' } });
  assert.equal(r.provider, 'custom');
  assert.equal(r.baseUrl, 'http://x/v1');
  assert.equal(r.model, 'm');
});

// Saved per-provider settings beat env vars when no env provider pins
// the set — this is what makes one-click switching work when an old
// DOCK_AI_API_KEY (for another provider) lingers in the shell.
test('resolve: saved per-provider settings beat env vars when no env provider is set', () => {
  const env = { DOCK_AI_BASE_URL: 'https://env.example/v1', DOCK_AI_MODEL: 'env-model', DOCK_AI_API_KEY: 'env-key' };
  const fileCfg = {
    provider: 'claude',
    providers: { claude: { baseUrl: 'http://file-claude/v1', model: 'c-model', apiKey: 'file-claude-key' } },
  };
  const r = AI.resolveProviderConfig({ env, fileCfg });
  assert.equal(r.provider, 'claude');
  assert.equal(r.baseUrl, 'http://file-claude/v1');
  assert.equal(r.model, 'c-model');
  assert.equal(r.hasKey, true);
  assert.equal(AI.getApiKey({ env, fileCfg }), 'file-claude-key');
  assert.deepEqual(r.overriddenByEnv, { provider: false, baseUrl: false, model: false, apiKey: false });
});

// ...but when DOCK_AI_PROVIDER is set, the whole env set wins, even
// with saved settings for that provider (the deployment pinned it).
test('resolve: an env provider pins the whole env set, even with saved settings', () => {
  const env = {
    DOCK_AI_PROVIDER: 'custom',
    DOCK_AI_BASE_URL: 'https://env.example/v1',
    DOCK_AI_MODEL: 'env-model',
    DOCK_AI_API_KEY: 'env-key',
  };
  const fileCfg = {
    provider: 'custom',
    providers: { custom: { baseUrl: 'http://file/v1', model: 'file-model', apiKey: 'file-key' } },
  };
  const r = AI.resolveProviderConfig({ env, fileCfg });
  assert.equal(r.provider, 'custom');
  assert.equal(r.baseUrl, 'https://env.example/v1');
  assert.equal(r.model, 'env-model');
  assert.equal(r.hasKey, true);
  assert.equal(AI.getApiKey({ env, fileCfg }), 'env-key');
  assert.deepEqual(r.overriddenByEnv, { provider: true, baseUrl: true, model: true, apiKey: true });
});

// A setup with no saved settings at all behaves exactly as before:
// the env vars win.
test('resolve: env vars still win when nothing is saved for the provider', () => {
  const r = AI.resolveProviderConfig({
    env: { DOCK_AI_BASE_URL: 'https://env.example/v1', DOCK_AI_MODEL: 'env-model', DOCK_AI_API_KEY: 'env-key' },
    fileCfg: {},
  });
  assert.equal(r.provider, 'openai');
  assert.equal(r.baseUrl, 'https://env.example/v1');
  assert.equal(r.model, 'env-model');
  assert.equal(r.hasKey, true);
  assert.equal(AI.getApiKey({
    env: { DOCK_AI_BASE_URL: 'https://env.example/v1', DOCK_AI_MODEL: 'env-model', DOCK_AI_API_KEY: 'env-key' },
    fileCfg: {},
  }), 'env-key');
  assert.deepEqual(r.overriddenByEnv, { provider: false, baseUrl: true, model: true, apiKey: true });
});

test('resolve: custom with no base URL stays in local mode', () => {
  const r = AI.resolveProviderConfig({ env: {}, fileCfg: { provider: 'custom', model: 'm' } });
  assert.equal(r.provider, 'custom');
  assert.equal(r.baseUrl, '');
  assert.equal(r.mode, 'local');
});

test('resolve: legacy DOCK_AI_* keys in the file still work', () => {
  const r = AI.resolveProviderConfig({
    env: {},
    fileCfg: { DOCK_AI_BASE_URL: 'http://legacy/v1', DOCK_AI_MODEL: 'legacy', DOCK_AI_API_KEY: 'k' },
  });
  assert.equal(r.baseUrl, 'http://legacy/v1');
  assert.equal(r.model, 'legacy');
  assert.equal(r.hasKey, true);
});

test('resolve: per-provider file settings are used for that provider', () => {
  const r = AI.resolveProviderConfig({
    env: {},
    fileCfg: {
      provider: 'hermes',
      baseUrl: 'http://flat/v1', model: 'flat-model', apiKey: 'flat-key',
      providers: { hermes: { baseUrl: 'http://h/v1', model: 'h-model', apiKey: 'h-key' } },
    },
  });
  assert.equal(r.baseUrl, 'http://h/v1');
  assert.equal(r.model, 'h-model');
  assert.equal(r.hasKey, true);
  assert.equal(r.api, 'openai');
});

test('resolve: env provider + file key for another provider does not leak the key', () => {
  const r = AI.resolveProviderConfig({
    env: { DOCK_AI_PROVIDER: 'hermes' },
    fileCfg: { provider: 'openai', apiKey: 'sk-openai' },
  });
  assert.equal(r.provider, 'hermes');
  assert.equal(r.hasKey, false);
  assert.equal(r.mode, 'local');
});

test('resolve: resolved config carries the provider api kind', () => {
  const r = AI.resolveProviderConfig({ env: {}, fileCfg: { provider: 'claude', apiKey: 'sk-ant' } });
  assert.equal(r.provider, 'claude');
  assert.equal(r.api, 'anthropic');
  assert.equal(r.baseUrl, 'https://api.anthropic.com/v1');
  assert.equal(r.model, 'claude-sonnet-5-5');
  assert.equal(r.mode, 'provider');
});

// --- config file ------------------------------------------------------------

test('config file: missing file reads as empty, corrupt file reads as empty', () => {
  assert.deepEqual(AI.readAiConfig(cfgPath('missing.json')), {});
  fs.writeFileSync(cfgPath('bad.json'), '{not json');
  assert.deepEqual(AI.readAiConfig(cfgPath('bad.json')), {});
});

test('config file: write merges known fields and writes mode 0600', () => {
  const p = cfgPath('c1.json');
  fs.writeFileSync(p, JSON.stringify({ provider: 'openai', other: 'keep-me' }));
  AI.writeAiConfig({ provider: 'hermes', model: 'hermes-agent' }, p);
  const back = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(back.provider, 'hermes');
  assert.equal(back.model, 'hermes-agent');
  assert.equal(back.other, 'keep-me');
  assert.equal(fs.statSync(p).mode & 0o777, 0o600);
});

test('config file: an empty apiKey clears the stored key', () => {
  const p = cfgPath('c2.json');
  AI.writeAiConfig({ provider: 'openai', apiKey: 'sk-secret' }, p);
  assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).apiKey, 'sk-secret');
  AI.writeAiConfig({ apiKey: '' }, p);
  const back = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(!('apiKey' in back) && !('DOCK_AI_API_KEY' in back));
});

test('config file: unknown fields are not stored', () => {
  const p = cfgPath('c3.json');
  AI.writeAiConfig({ provider: 'openai', evil: 'x', apiKey: 'k' }, p);
  const back = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(!('evil' in back));
  assert.equal(back.apiKey, 'k');
});

test('config file: switching provider keeps each provider key', () => {
  const p = cfgPath('c4.json');
  AI.writeAiConfig({ provider: 'openai', apiKey: 'sk-openai' }, p);
  AI.writeAiConfig({ provider: 'hermes', apiKey: 'hermes-secret' }, p);
  // Switch back with a provider-only patch: the OpenAI key must survive.
  AI.writeAiConfig({ provider: 'openai' }, p);
  let r = AI.resolveProviderConfig({ env: {}, configPath: p });
  assert.equal(r.provider, 'openai');
  assert.equal(r.hasKey, true);
  assert.equal(AI.getApiKey({ configPath: p }), 'sk-openai');
  AI.writeAiConfig({ provider: 'hermes' }, p);
  r = AI.resolveProviderConfig({ env: {}, configPath: p });
  assert.equal(r.provider, 'hermes');
  assert.equal(AI.getApiKey({ configPath: p }), 'hermes-secret');
  // The flat mirror always describes the active provider; the
  // per-provider map remembers both keys.
  const back = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(back.apiKey, 'hermes-secret');
  assert.equal(back.providers.openai.apiKey, 'sk-openai');
  assert.equal(back.providers.hermes.apiKey, 'hermes-secret');
});

test('config file: switching provider restores that provider base URL + model', () => {
  const p = cfgPath('c5.json');
  AI.writeAiConfig({ provider: 'custom', baseUrl: 'http://custom.example/v1', model: 'custom-model' }, p);
  AI.writeAiConfig({ provider: 'hermes' }, p);
  let r = AI.resolveProviderConfig({ env: {}, configPath: p });
  assert.equal(r.baseUrl, 'http://localhost:8642/v1');
  assert.equal(r.model, 'hermes-agent');
  AI.writeAiConfig({ provider: 'custom' }, p);
  r = AI.resolveProviderConfig({ env: {}, configPath: p });
  assert.equal(r.baseUrl, 'http://custom.example/v1');
  assert.equal(r.model, 'custom-model');
});

test('config file: clearing one provider key keeps the other provider key', () => {
  const p = cfgPath('c6.json');
  AI.writeAiConfig({ provider: 'openai', apiKey: 'sk-openai' }, p);
  AI.writeAiConfig({ provider: 'claude', apiKey: 'sk-ant' }, p);
  AI.writeAiConfig({ provider: 'openai', apiKey: '' }, p);
  assert.equal(AI.getApiKey({ configPath: p }), '');
  AI.writeAiConfig({ provider: 'claude' }, p);
  assert.equal(AI.getApiKey({ configPath: p }), 'sk-ant');
});

test('public view reports hasKey per provider, never the key', () => {
  const view = AI.publicSettings({
    env: {},
    fileCfg: {
      provider: 'openai',
      apiKey: 'sk-openai-123',
      providers: { hermes: { apiKey: 'hermes-secret-123' } },
    },
  });
  assert.equal(view.hasKey, true);
  assert.ok(!JSON.stringify(view).includes('sk-openai-123'));
  assert.ok(!JSON.stringify(view).includes('hermes-secret-123'));
  const byId = {};
  for (const p of view.providers) byId[p.id] = p;
  assert.equal(byId.openai.hasKey, true);
  assert.equal(byId.hermes.hasKey, true);
  assert.equal(byId.opencode.hasKey, false);
  assert.equal(byId.claude.hasKey, false);
});

test('public view never contains the key', () => {
  const view = AI.publicSettings({
    env: {},
    fileCfg: { provider: 'hermes', apiKey: 'hermes-secret-123' },
  });
  assert.equal(view.hasKey, true);
  assert.ok(!JSON.stringify(view).includes('hermes-secret-123'));
  assert.ok(!('apiKey' in view));
  assert.equal(view.provider, 'hermes');
});

// --- connection probe -------------------------------------------------------

function fakeFetch(response) {
  return async (url, opts) => response(url, opts);
}

test('probe: /models ok lists the models', async () => {
  const seen = [];
  const res = await AI.testProvider({
    baseUrl: 'http://localhost:8642/v1',
    model: 'hermes-agent',
    apiKey: 'k',
    fetchImpl: fakeFetch(async (url, opts) => {
      seen.push([url, opts]);
      return {
        ok: true, status: 200,
        json: async () => ({ data: [{ id: 'hermes-agent' }, { id: 'other' }] }),
        text: async () => '',
      };
    }),
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.models, ['hermes-agent', 'other']);
  assert.equal(seen[0][0], 'http://localhost:8642/v1/models');
  assert.equal(seen[0][1].headers.Authorization, 'Bearer k');
});

test('probe: anthropic preset uses x-api-key + anthropic-version, not Bearer', async () => {
  const seen = [];
  const res = await AI.testProvider({
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-5-5',
    apiKey: 'sk-ant-test',
    api: 'anthropic',
    fetchImpl: fakeFetch(async (url, opts) => {
      seen.push([url, opts]);
      return {
        ok: true, status: 200,
        json: async () => ({ data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5' }] }),
        text: async () => '',
      };
    }),
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.models, ['claude-sonnet-5-5', 'claude-opus-5-5']);
  assert.equal(seen[0][0], 'https://api.anthropic.com/v1/models');
  assert.equal(seen[0][1].headers['x-api-key'], 'sk-ant-test');
  assert.equal(typeof seen[0][1].headers['anthropic-version'], 'string');
  assert.ok(!('Authorization' in seen[0][1].headers));
});

test('probe: 401 reports failure with the status, not the key', async () => {
  const res = await AI.testProvider({
    baseUrl: 'http://localhost:8642/v1',
    model: 'hermes-agent',
    apiKey: 'wrong-key',
    fetchImpl: fakeFetch(async () => ({
      ok: false, status: 401,
      json: async () => { throw new Error('no json'); },
      text: async () => 'unauthorized',
    })),
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /401/);
  assert.ok(!JSON.stringify(res).includes('wrong-key'));
});

test('probe: network failure reports failure with the reason', async () => {
  const res = await AI.testProvider({
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'x',
    fetchImpl: fakeFetch(async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:8080'); }),
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /ECONNREFUSED/);
});

test('probe: connection refused is unreachable, in plain language', async () => {
  const res = await AI.testProvider({
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'x',
    fetchImpl: fakeFetch(async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:8080'); }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.unreachable, true);
  assert.match(res.error, /cannot reach http:\/\/127\.0\.0\.1:8080\/v1/);
  assert.match(res.error, /is the server running/);
  // The raw reason stays in the message for diagnosis.
  assert.match(res.error, /ECONNREFUSED/);
});

test('probe: undici-style fetch failure with an ECONNREFUSED cause is unreachable', async () => {
  const err = new TypeError('fetch failed');
  err.cause = { code: 'ECONNREFUSED' };
  const res = await AI.testProvider({
    baseUrl: 'http://localhost:8642/v1',
    model: 'hermes-agent',
    fetchImpl: fakeFetch(async () => { throw err; }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.unreachable, true);
  assert.match(res.error, /is the server running/);
});

test('probe: a non-connection failure is not unreachable', async () => {
  const res = await AI.testProvider({
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'x',
    fetchImpl: fakeFetch(async () => { throw new Error('socket hang up'); }),
  });
  assert.equal(res.ok, false);
  assert.ok(!res.unreachable);
  assert.match(res.error, /socket hang up/);
});

test('probe: no base URL is a failure, not a request', async () => {
  let called = 0;
  const res = await AI.testProvider({
    baseUrl: '',
    model: 'm',
    fetchImpl: fakeFetch(async () => { called++; return { ok: true, status: 200, json: async () => ({}), text: async () => '' }; }),
  });
  assert.equal(res.ok, false);
  assert.equal(called, 0);
});

// --- REST: settings endpoints against a real server --------------------------

const PORT = 4261;
const BASE = `http://127.0.0.1:${PORT}`;
const srvHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-ai-srv-home-'));
const srvCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-ai-srv-cwd-'));
let srv;

const srvEnv = { ...process.env, HOME: srvHome };
for (const k of ENV_KEYS) delete srvEnv[k];

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)],
    { stdio: 'ignore', cwd: srvCwd, env: srvEnv });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) return; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start');
});

after(() => {
  if (srv) srv.kill();
  fs.rmSync(srvHome, { recursive: true, force: true });
  fs.rmSync(srvCwd, { recursive: true, force: true });
});

test('REST: GET /api/v1/settings/ai shows the public view, no key', async () => {
  const j = await (await fetch(BASE + '/api/v1/settings/ai')).json();
  assert.equal(j.ok, true);
  assert.equal(j.provider, 'openai');
  assert.equal(j.hasKey, false);
  assert.equal(j.mode, 'local');
  assert.ok(Array.isArray(j.providers) && j.providers.length === 5);
  assert.ok(!('apiKey' in j));
});

test('REST: POST /api/v1/settings/ai saves hermes and never echoes the key', async () => {
  const r = await fetch(BASE + '/api/v1/settings/ai', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'hermes', apiKey: 'hermes-secret-xyz' }),
  });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.ok, true);
  assert.equal(j.provider, 'hermes');
  assert.equal(j.hasKey, true);
  assert.equal(j.baseUrl, 'http://localhost:8642/v1');
  assert.ok(!JSON.stringify(j).includes('hermes-secret-xyz'));
  const saved = JSON.parse(fs.readFileSync(path.join(srvHome, '.config', 'dock-anything', 'config.json'), 'utf8'));
  assert.equal(saved.provider, 'hermes');
  assert.equal(saved.apiKey, 'hermes-secret-xyz');
  assert.equal(fs.statSync(path.join(srvHome, '.config', 'dock-anything', 'config.json')).mode & 0o777, 0o600);
  // A later GET still never echoes it.
  const g = await (await fetch(BASE + '/api/v1/settings/ai')).json();
  assert.ok(!JSON.stringify(g).includes('hermes-secret-xyz'));
});

test('REST: POST /api/v1/settings/ai rejects an unknown provider and a bad URL', async () => {
  const bad1 = await fetch(BASE + '/api/v1/settings/ai', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'mystery' }),
  });
  assert.equal(bad1.status, 400);
  const bad2 = await fetch(BASE + '/api/v1/settings/ai', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'custom', baseUrl: 'not a url' }),
  });
  assert.equal(bad2.status, 400);
});

test('REST: POST /api/v1/settings/ai/test reports unreachable Hermes as failure', async () => {
  const r = await fetch(BASE + '/api/v1/settings/ai/test', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.ok, false);
  assert.equal(j.unreachable, true);
  assert.equal(typeof j.error, 'string');
  assert.match(j.error, /cannot reach|is the server running/);
});

test('REST: openapi lists the settings endpoints', async () => {
  const j = await (await fetch(BASE + '/api/v1/openapi.json')).json();
  assert.ok(j.paths['/settings/ai'], 'settings path missing');
  assert.ok(j.paths['/settings/ai/test'], 'settings test path missing');
});

// Fake OpenAI-compatible chat server: records what the chat sent it
// (model, response_format, Authorization) and answers every completion
// with an envelope whose reply is `marker`.
function startFakeChat(marker, seen) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
          const parsed = JSON.parse(body || '{}');
          seen.push({
            model: parsed.model,
            response_format: parsed.response_format,
            authorization: req.headers.authorization || null,
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ reply: marker, actions: [] }) } }],
          }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      resolve({ url: `http://127.0.0.1:${port}/v1`, close: () => srv.close() });
    });
  });
}

// Fake /models endpoint: records GET hits and lists one model.
function startFakeModels(modelId, seen) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url.endsWith('/models')) {
        seen.push({
          authorization: req.headers.authorization || null,
          'x-api-key': req.headers['x-api-key'] || null,
          'anthropic-version': req.headers['anthropic-version'] || null,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: modelId }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      resolve({ url: `http://127.0.0.1:${port}/v1`, close: () => srv.close() });
    });
  });
}

// The quality bar: saving settings must change the provider the NEXT
// chat actually calls — and switching provider must switch the call.
// This test saves custom -> fake1, chats (fake1 must be hit with the
// saved model + key + JSON mode), then switches to hermes -> fake2 and
// chats again (fake2 must be hit, fake1 must NOT be hit again, and no
// response_format must be sent — Hermes jsonMode is false).
test('REST: saving settings changes the provider the next chat uses', async () => {
  const seen1 = [];
  const fake1 = await startFakeChat('marker-satu', seen1);
  const seen2 = [];
  const fake2 = await startFakeChat('marker-dua', seen2);
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'bin', 'dock.js'), 'new', 'ai-chat.docx'],
      { encoding: 'utf8', cwd: srvCwd, env: srvEnv });
    let r = await fetch(BASE + '/api/v1/settings/ai', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'custom', baseUrl: fake1.url, model: 'model-satu', apiKey: 'key-satu' }),
    });
    assert.equal(r.status, 200);
    let chat = await (await fetch(BASE + '/api/v1/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file: 'ai-chat.docx', message: 'halo' }),
    })).json();
    assert.equal(chat.ok, true);
    assert.equal(chat.mode, 'provider');
    assert.match(chat.reply, /marker-satu/);
    assert.equal(seen1.length, 1);
    assert.equal(seen1[0].model, 'model-satu');
    assert.equal(seen1[0].authorization, 'Bearer key-satu');
    assert.deepEqual(seen1[0].response_format, { type: 'json_object' });
    assert.equal(seen2.length, 0);

    r = await fetch(BASE + '/api/v1/settings/ai', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'hermes', baseUrl: fake2.url, model: 'hermes-agent', apiKey: 'key-dua' }),
    });
    assert.equal(r.status, 200);
    chat = await (await fetch(BASE + '/api/v1/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file: 'ai-chat.docx', message: 'halo lagi' }),
    })).json();
    assert.equal(chat.ok, true);
    assert.equal(chat.mode, 'provider');
    assert.match(chat.reply, /marker-dua/);
    assert.equal(seen1.length, 1, 'the old provider must not be called again');
    assert.equal(seen2.length, 1);
    assert.equal(seen2[0].model, 'hermes-agent');
    assert.equal(seen2[0].authorization, 'Bearer key-dua');
    assert.equal(seen2[0].response_format, undefined);
  } finally {
    fake1.close();
    fake2.close();
  }
});

test('REST: POST /api/v1/settings/ai without apiKey keeps the stored key', async () => {
  const before = JSON.parse(fs.readFileSync(path.join(srvHome, '.config', 'dock-anything', 'config.json'), 'utf8'));
  assert.equal(before.apiKey, 'key-dua');
  const r = await fetch(BASE + '/api/v1/settings/ai', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'hermes-agent-2' }),
  });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.model, 'hermes-agent-2');
  assert.equal(j.hasKey, true);
  assert.ok(!JSON.stringify(j).includes('key-dua'));
  const after = JSON.parse(fs.readFileSync(path.join(srvHome, '.config', 'dock-anything', 'config.json'), 'utf8'));
  assert.equal(after.apiKey, 'key-dua');
});

// A Claude test candidate must probe with the stored Claude key as
// x-api-key — never as Bearer, never a key from another provider.
test('REST: settings test for a Claude candidate uses the stored Claude key (x-api-key)', async () => {
  const seen = [];
  const fake = await startFakeModels('claude-sonnet-5-5', seen);
  try {
    let r = await fetch(BASE + '/api/v1/settings/ai', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'claude', baseUrl: fake.url, model: 'claude-sonnet-5-5', apiKey: 'sk-ant-stored' }),
    });
    assert.equal(r.status, 200);
    r = await fetch(BASE + '/api/v1/settings/ai/test', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'claude', baseUrl: fake.url, model: 'claude-sonnet-5-5' }),
    });
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.equal(j.ok, true);
    assert.deepEqual(j.models, ['claude-sonnet-5-5']);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]['x-api-key'], 'sk-ant-stored');
    assert.equal(seen[0]['anthropic-version'], '2023-06-01');
    assert.equal(seen[0].authorization, null);
    assert.ok(!JSON.stringify(j).includes('sk-ant-stored'));
  } finally {
    fake.close();
  }
});

// Regression: a test candidate must probe the candidate, never the env
// vars. (A server with DOCK_AI_* set used to probe the env URL instead
// of the URL shown in the form.)
// One click switches the brain: a provider-only POST must switch the
// next chat AND restore the provider's stored key — no key retyping.
test('REST: one-click switch back restores the stored key for that provider', async () => {
  const seen1 = [];
  const fake1 = await startFakeChat('marker-satu', seen1);
  const seen2 = [];
  const fake2 = await startFakeChat('marker-dua', seen2);
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'bin', 'dock.js'), 'new', 'ai-switch.docx'],
      { encoding: 'utf8', cwd: srvCwd, env: srvEnv });
    let r = await fetch(BASE + '/api/v1/settings/ai', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'custom', baseUrl: fake1.url, model: 'model-satu', apiKey: 'key-satu' }),
    });
    assert.equal(r.status, 200);
    let chat = await (await fetch(BASE + '/api/v1/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file: 'ai-switch.docx', message: 'halo' }),
    })).json();
    assert.equal(chat.ok, true);
    assert.match(chat.reply, /marker-satu/);
    assert.equal(seen1.length, 1);
    assert.equal(seen1[0].authorization, 'Bearer key-satu');

    r = await fetch(BASE + '/api/v1/settings/ai', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'hermes', baseUrl: fake2.url, model: 'hermes-agent', apiKey: 'key-dua' }),
    });
    assert.equal(r.status, 200);
    chat = await (await fetch(BASE + '/api/v1/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file: 'ai-switch.docx', message: 'halo lagi' }),
    })).json();
    assert.equal(chat.ok, true);
    assert.match(chat.reply, /marker-dua/);
    assert.equal(seen2.length, 1);

    // One click: provider only, no key, no base URL, no model.
    r = await fetch(BASE + '/api/v1/settings/ai', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'custom' }),
    });
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.equal(j.provider, 'custom');
    assert.equal(j.baseUrl, fake1.url);
    assert.equal(j.model, 'model-satu');
    assert.equal(j.hasKey, true);
    assert.ok(!JSON.stringify(j).includes('key-satu'));
    chat = await (await fetch(BASE + '/api/v1/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file: 'ai-switch.docx', message: 'halo ketiga' }),
    })).json();
    assert.equal(chat.ok, true);
    assert.match(chat.reply, /marker-satu/);
    assert.equal(seen1.length, 2, 'the first provider must be called again');
    assert.equal(seen1[1].authorization, 'Bearer key-satu', 'the stored key must be reused');
    assert.equal(seen2.length, 1, 'the second provider must not be called again');
  } finally {
    fake1.close();
    fake2.close();
  }
});


test('REST: settings test probes the candidate, not the env vars', async () => {
  const envSeen = [];
  const envFake = await startFakeModels('env-model', envSeen);
  const candSeen = [];
  const candFake = await startFakeModels('candidate-model', candSeen);
  const envHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-ai-env-home-'));
  const envCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-ai-env-cwd-'));
  const port = 4262;
  const base = `http://127.0.0.1:${port}`;
  const srv2 = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(port)], {
    stdio: 'ignore',
    cwd: envCwd,
    env: Object.assign({}, process.env, {
      HOME: envHome,
      DOCK_AI_PROVIDER: 'custom',
      DOCK_AI_BASE_URL: envFake.url,
      DOCK_AI_MODEL: 'env-model',
      DOCK_AI_API_KEY: 'env-key',
    }),
  });
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(base + '/api/v1/health'); if (r.ok) break; } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    const r = await fetch(base + '/api/v1/settings/ai/test', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'custom', baseUrl: candFake.url, model: 'candidate-model', apiKey: 'candidate-key' }),
    });
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.equal(j.ok, true);
    assert.deepEqual(j.models, ['candidate-model']);
    assert.equal(j.provider, 'custom');
    assert.equal(j.model, 'candidate-model');
    assert.equal(candSeen.length, 1, 'the candidate provider must be probed');
    assert.equal(candSeen[0].authorization, 'Bearer candidate-key');
    assert.equal(envSeen.length, 0, 'the env provider must NOT be probed');
  } finally {
    srv2.kill();
    envFake.close();
    candFake.close();
    fs.rmSync(envHome, { recursive: true, force: true });
    fs.rmSync(envCwd, { recursive: true, force: true });
  }
});

// --- CLI: dock ai ------------------------------------------------------------

test('CLI: dock ai status shows local mode with no key', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'bin', 'dock.js'), 'ai', 'status'], {
    encoding: 'utf8', env: { ...process.env, HOME: tmp }, cwd: tmp,
  });
  assert.match(out, /provider:\s*openai/);
  assert.match(out, /mode:\s*local/);
  assert.match(out, /key:\s*not set/);
});

test('CLI: dock ai set + status round-trips the provider (key never printed)', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'bin', 'dock.js'), 'ai', 'set', '--provider', 'hermes', '--api-key', 'cli-secret-1'], {
    encoding: 'utf8', env: { ...process.env, HOME: tmp }, cwd: tmp,
  });
  const out = execFileSync(process.execPath, [path.join(ROOT, 'bin', 'dock.js'), 'ai', 'status'], {
    encoding: 'utf8', env: { ...process.env, HOME: tmp }, cwd: tmp,
  });
  assert.match(out, /provider:\s*hermes/);
  assert.match(out, /mode:\s*provider/);
  assert.match(out, /key:\s*set/);
  assert.ok(!out.includes('cli-secret-1'));
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, '.config', 'dock-anything', 'config.json'), 'utf8'));
  assert.equal(saved.provider, 'hermes');
  assert.equal(saved.apiKey, 'cli-secret-1');
});

test('CLI: dock ai providers lists the five presets', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'bin', 'dock.js'), 'ai', 'providers'], {
    encoding: 'utf8', env: { ...process.env, HOME: tmp }, cwd: tmp,
  });
  for (const id of ['openai', 'hermes', 'opencode', 'custom', 'claude']) assert.ok(out.includes(id), id);
});

test('CLI: dock ai test probes the configured provider (ok + failure)', async () => {
  // Async spawn (not execFileSync): the fake provider lives in this
  // process, and a synchronous spawn would block the event loop, so the
  // fake could never answer the child's probe.
  const runCli = (args, env) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'dock.js'), ...args], { env, cwd: tmp });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  const seen = [];
  const fake = await startFakeModels('cli-model', seen);
  const cliEnv = { ...process.env, HOME: tmp };
  try {
    let r = await runCli(['ai', 'set', '--provider', 'custom', '--base-url', fake.url, '--model', 'cli-model', '--api-key', 'cli-test-key'], cliEnv);
    assert.equal(r.status, 0, r.stderr);
    r = await runCli(['ai', 'test'], cliEnv);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /connection ok/);
    assert.match(r.stdout, /cli-model/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].authorization, 'Bearer cli-test-key');
    assert.ok(!r.stdout.includes('cli-test-key'));
    // Claude: the probe must use x-api-key + anthropic-version, never Bearer.
    r = await runCli(['ai', 'set', '--provider', 'claude', '--base-url', fake.url, '--model', 'claude-sonnet-5-5', '--api-key', 'sk-ant-cli'], cliEnv);
    assert.equal(r.status, 0, r.stderr);
    r = await runCli(['ai', 'test'], cliEnv);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /connection ok/);
    assert.equal(seen.length, 2);
    assert.equal(seen[1]['x-api-key'], 'sk-ant-cli');
    assert.equal(seen[1]['anthropic-version'], '2023-06-01');
    assert.equal(seen[1].authorization, null);
    assert.ok(!r.stdout.includes('sk-ant-cli'));
    // Failure: unreachable provider -> exit 1 + an honest failure message.
    r = await runCli(['ai', 'set', '--provider', 'custom', '--base-url', 'http://127.0.0.1:9/v1', '--model', 'x'], cliEnv);
    assert.equal(r.status, 0, r.stderr);
    r = await runCli(['ai', 'test'], cliEnv);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /connection failed/);
  } finally {
    fake.close();
  }
});
