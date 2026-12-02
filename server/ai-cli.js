#!/usr/bin/env node
/*
 * DockAnything AI CLI — `dock ai [status|providers|set|test]`.
 *
 * The Settings → AI panel in the editor and this command write the same
 * server config file (~/.config/dock-anything/config.json, 0600) through
 * lib/ai-providers.js, so the CLI, the REST endpoints and the editor
 * always agree. The key is NEVER printed — status only says "set" or
 * "not set", and `set` never echoes the value it was given.
 *
 *   dock ai                  show the current AI settings (same as status)
 *   dock ai status           provider, base URL, model, mode, key set/not set
 *   dock ai providers        list the presets: openai, hermes, opencode, custom, claude
 *   dock ai set --provider <id> [--base-url <url>] [--model <m>] [--api-key <key>]
 *                            save settings (only the flags given are changed;
 *                            --api-key '' clears the stored key)
 *   dock ai test             probe the configured provider (GET {baseUrl}/models)
 *                            and print ok + the model list, or the failure reason
 *
 *   const { runAi } = require('./server/ai-cli');
 *   await runAi(argv);   // argv after the word `ai`
 *
 * Zero runtime dependencies.
 */
'use strict';

const AI = require('../lib/ai-providers');

function usage() {
  console.log([
    'dock ai [status]',
    'dock ai providers',
    'dock ai set --provider <id> [--base-url <url>] [--model <m>] [--api-key <key>]',
    'dock ai test',
    '',
    'AI provider settings (same settings as Settings → AI in the editor).',
    'The key is stored in ~/.config/dock-anything/config.json (mode 0600)',
    'and is never printed, logged or echoed back.',
    '',
    '  status     show provider, base URL, model, mode, key set/not set',
    '  providers  list the presets: openai, hermes, opencode, custom, claude',
    '  set        save settings (only the flags given are changed)',
    '  test       probe the configured provider and print the result',
  ].join('\n'));
}

function printStatus(s) {
  console.log(`provider: ${s.provider} (${s.name})`);
  console.log(`base URL: ${s.baseUrl || '(not set)'}`);
  console.log(`model: ${s.model || '(not set)'}`);
  console.log(`mode: ${s.mode}`);
  console.log(`key: ${s.hasKey ? 'set' : 'not set'}`);
  const env = s.overriddenByEnv || {};
  const overridden = ['provider', 'baseUrl', 'model', 'apiKey'].filter((k) => env[k]);
  if (overridden.length) {
    console.log(`note: ${overridden.join(', ')} overridden by environment (DOCK_AI_*) — the file settings are ignored for those`);
  }
}

async function runAi(argv) {
  const args = Array.isArray(argv) ? argv.slice() : [];
  if (args[0] === 'ai') args.shift();
  const sub = args[0] || 'status';
  if (sub === '--help' || sub === '-h') {
    usage();
    return { ok: true, help: true };
  }

  if (sub === 'status') {
    const s = AI.publicSettings();
    printStatus(s);
    return Object.assign({ ok: true }, s);
  }

  if (sub === 'providers') {
    const list = AI.listProviders();
    for (const p of list) {
      console.log(`${p.id} — ${p.name}`);
      console.log(`  base URL: ${p.baseUrl || '(set your own)'}`);
      console.log(`  model: ${p.model || '(set your own)'}`);
      console.log(`  key: ${p.needsKey ? 'required' : 'not required'}`);
      console.log(`  ${p.hint}`);
    }
    return { ok: true, providers: list };
  }

  if (sub === 'set') {
    const take = (name) => {
      const i = args.indexOf(name);
      if (i === -1) return undefined;
      const v = args[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`);
      return v;
    };
    const patch = {};
    try {
      for (const [flag, field] of [['--provider', 'provider'], ['--base-url', 'baseUrl'], ['--model', 'model'], ['--api-key', 'apiKey']]) {
        const v = take(flag);
        if (v !== undefined) patch[field] = v;
      }
    } catch (e) {
      console.error(e.message);
      process.exitCode = 1;
      return { ok: false, error: e.message };
    }
    if (!Object.keys(patch).length) {
      console.error('usage: dock ai set --provider <id> [--base-url <url>] [--model <m>] [--api-key <key>]');
      process.exitCode = 1;
      return { ok: false, error: 'nothing to set — pass at least one flag' };
    }
    const err = AI.validateAiSettings(patch);
    if (err) {
      console.error(err);
      process.exitCode = 1;
      return { ok: false, error: err };
    }
    AI.writeAiConfig(patch);
    const s = AI.publicSettings();
    console.log(`saved: provider ${s.provider}, model ${s.model || '(not set)'}, mode ${s.mode}, key ${s.hasKey ? 'set' : 'not set'}`);
    return Object.assign({ ok: true, saved: true }, s);
  }

  if (sub === 'test') {
    const s = AI.resolveProviderConfig();
    const probe = await AI.testProvider({ baseUrl: s.baseUrl, model: s.model, apiKey: AI.getApiKey(), api: s.api });
    if (probe.ok) {
      console.log(`connection ok: ${probe.baseUrl} (provider ${s.provider}, model ${probe.model || s.model})`);
      console.log(`models: ${probe.models.length ? probe.models.join(', ') : '(none listed)'}`);
    } else {
      console.error(`connection failed: ${probe.error}`);
      process.exitCode = 1;
    }
    return Object.assign({ provider: s.provider, mode: s.mode }, probe);
  }

  console.error(`unknown ai command: ${sub}`);
  usage();
  process.exitCode = 1;
  return { ok: false, error: `unknown ai command: ${sub}` };
}

// Direct invocation: `node server/ai-cli.js status` / `... test`.
if (require.main === module) {
  runAi(process.argv.slice(2)).catch((err) => {
    console.error('ai failed: ' + err.message);
    process.exitCode = 1;
  });
}

module.exports = { runAi, usage };
