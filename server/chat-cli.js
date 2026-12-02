#!/usr/bin/env node
/*
 * DockAnything chat CLI — `dock chat <file.docx> -m "pesan" [--json]`.
 *
 * Wired in by the coordinator into bin/dock.js (`dock chat`); this module is
 * deliberately NOT imported by bin/dock.js itself.
 *
 * Interface (exact, for the coordinator):
 *
 *   const { runChat } = require('./server/chat-cli');
 *   await runChat(argv);
 *
 *   argv — arguments AFTER the word `chat`, e.g.
 *     ['laporan.docx', '-m', 'ringkas dokumen ini']
 *     ['laporan.docx', '-m', 'ganti "lama" dengan "baru"', '--json']
 *     ['laporan.docx']                       // no -m: interactive readline loop
 *
 *   Flags:
 *     -m, --message <text>   one-shot message (omit for interactive mode)
 *     --json                 print the full result object as JSON
 *     --help, -h             usage
 *
 *   Returns: the handleChat result object for one-shot mode
 *     { ok, mode, reply, actions_applied, verify, saved, file, bytes, docx_base64 }
 *   or, for interactive mode, the last result (or null if no message was sent).
 *   On failure it prints the error to stderr, sets process.exitCode = 1 and
 *   returns { ok: false, error } instead of throwing.
 *
 * Behaviour: every turn re-reads the file from disk through server/chat.js,
 * so edits are always applied to the latest on-disk state and are only
 * written back after verify PASS (see server/chat.js).
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const { handleChat } = require('./chat');
const REPORT = require(path.join(__dirname, '..', 'lib', 'verify-report.js'));

function usage() {
  console.log([
    'dock chat <file.docx> -m "pesan" [--json]',
    'dock chat <file.docx>              (interactive mode)',
    '',
    'Chat with a document while editing it. Edits are applied as tracked',
    'changes (author dock-chat) and saved only after verify PASS.',
    'Without a provider key (DOCK_AI_API_KEY) it runs in local offline mode:',
    'summary, word count, structure, find, replace, add paragraph.',
    '',
    '  -m, --message <text>  one-shot message',
    '  --json                print the full result as JSON',
    '  exit / quit           leave interactive mode (or Ctrl-D)',
  ].join('\n'));
}

function printResult(result, asJson) {
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(result.reply);
  if (Array.isArray(result.actions_applied) && result.actions_applied.length) {
    for (const a of result.actions_applied) {
      if (a.op === 'replace') console.log(`  • replace: ${a.replacements} x "${a.find}" → "${a.replace}"`);
      else if (a.op === 'insert_paragraph') console.log(`  • insert paragraph: ${a.inserted_block_id}`);
      else console.log(`  • ${a.op}`);
    }
  }
  if (result.verify) {
    const v = result.verify;
    console.log(v.ok ? 'verify: PASS' : 'verify: FAIL');
    for (const c of v.checks || []) {
      if (!c.ok) console.log(`  FAIL ${c.name}${c.detail ? ' — ' + c.detail : ''} [bukti: ${REPORT.formatEvidence(c.evidence)}]`);
    }
  }
  if (result.saved) console.log(`saved: ${result.file} (${result.bytes} bytes)`);
  else if (result.ok === false) console.log(`not saved: ${result.error || ''}`);
}

async function runChat(argv) {
  const args = Array.isArray(argv) ? argv.slice() : [];
  if (args[0] === 'chat') args.shift(); // tolerate being handed argv after `dock`
  if (args.includes('--help') || args.includes('-h')) {
    usage();
    return { ok: true, help: true };
  }

  const asJson = args.includes('--json');
  const file = args.find((a) => !a.startsWith('-'));
  if (!file) {
    console.error('usage: dock chat <file.docx> -m "pesan" [--json]');
    process.exitCode = 1;
    return { ok: false, error: 'usage: dock chat <file.docx> -m "pesan" [--json]' };
  }
  const absFile = path.resolve(file);
  if (!fs.existsSync(absFile)) {
    console.error(`file not found: ${file}`);
    process.exitCode = 1;
    return { ok: false, error: `file not found: ${file}` };
  }

  const mi = args.findIndex((a) => a === '-m' || a === '--message');
  const oneShot = mi !== -1 ? args[mi + 1] : null;
  if (mi !== -1 && (oneShot == null || oneShot.startsWith('-'))) {
    console.error('usage: dock chat <file.docx> -m "pesan" [--json]');
    process.exitCode = 1;
    return { ok: false, error: '-m needs a message' };
  }

  const history = [];
  const turn = async (message) => {
    const result = await handleChat({ file: absFile, message, history });
    history.push({ role: 'user', content: message });
    history.push({ role: 'assistant', content: result.reply || '' });
    return result;
  };

  // --- one-shot -----------------------------------------------------------
  if (oneShot) {
    try {
      const result = await turn(oneShot);
      printResult(result, asJson);
      if (!result.ok) process.exitCode = 1;
      return result;
    } catch (err) {
      console.error('chat failed: ' + err.message);
      process.exitCode = 1;
      return { ok: false, error: err.message };
    }
  }

  // --- interactive --------------------------------------------------------
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'dock chat> ' });
  console.log(`dock chat — ${file} (local mode unless DOCK_AI_API_KEY is set; type exit to quit)`);
  rl.prompt();
  let last = null;
  try {
    for await (const line of rl) {
      const message = line.trim();
      if (!message) { rl.prompt(); continue; }
      if (/^(exit|quit|keluar)$/i.test(message)) break;
      try {
        last = await turn(message);
        printResult(last, asJson);
        if (!last.ok) process.exitCode = 1;
      } catch (err) {
        console.error('chat failed: ' + err.message);
        last = { ok: false, error: err.message };
        process.exitCode = 1;
      }
      rl.prompt();
    }
  } finally {
    rl.close();
  }
  return last;
}

// Direct invocation: `node server/chat-cli.js chat <file> -m "..."` or
// `node server/chat-cli.js <file> -m "..."`.
if (require.main === module) {
  runChat(process.argv.slice(2)).catch((err) => {
    console.error('chat failed: ' + err.message);
    process.exitCode = 1;
  });
}

module.exports = { runChat, usage };
