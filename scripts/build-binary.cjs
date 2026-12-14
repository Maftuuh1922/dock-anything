#!/usr/bin/env node
/*
 * Build a standalone, zero-dependency, container-free native executable binary
 * (`dist/dock-rpc`) using Node.js Single Executable Applications (SEA).
 *
 * The resulting binary bundles the entire OOXML engine + canonical Document API +
 * JSON-RPC 2.0 stdio bridge (`dock rpc`) into ONE native OS executable so
 * Python, Ruby, Java, PHP, Go, and Rust apps can run DockAnything with ZERO
 * Node.js installation and ZERO Docker containers.
 *
 * Usage: npm run build:binary
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
fs.mkdirSync(DIST, { recursive: true });

const ENGINE_FILES = ['zip.js', 'xml.js', 'docx.js', 'ops.js', 'pdf-writer.js', 'doc-api.js'];
const engineBundle = ENGINE_FILES.map((f) => {
  const code = fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8');
  return '/* === engine/' + f + ' === */\n' + code + '\n';
}).join('\n');

// Inline index.js and server/rpc.js into a single CJS entry with zero relative requires
let indexSrc = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
// Replace the dynamic engine loader loop in index.js with our pre-loaded engine
indexSrc = indexSrc.replace(
  /for \(const f of \['zip\.js', 'xml\.js', 'docx\.js', 'ops\.js', 'pdf-writer\.js', 'doc-api\.js'\]\) \{[\s\S]*?\}/,
  '// Engine pre-loaded inline for SEA standalone binary'
);

let rpcSrc = fs.readFileSync(path.join(ROOT, 'server', 'rpc.js'), 'utf8');
rpcSrc = rpcSrc.replace(/^\uFEFF?#!.*(?:\r?\n|$)/, '');
rpcSrc = rpcSrc.replace("const { DockClient } = require('../index.js');", 'const { DockClient } = __dockIndexModule.exports;');

const bundleSrc = `#!/usr/bin/env node
'use strict';
// DockAnything Single-Executable JSON-RPC 2.0 Engine Binary (Zero Deps, Zero Containers)
${engineBundle}

const __dockIndexModule = { exports: {} };
(function (module, exports) {
${indexSrc}
})(__dockIndexModule, __dockIndexModule.exports);

(function () {
${rpcSrc}
})();
`;

const bundlePath = path.join(DIST, 'dock-rpc.bundle.cjs');
fs.writeFileSync(bundlePath, bundleSrc, 'utf8');

const isWin = process.platform === 'win32';
const binOut = path.join(DIST, isWin ? 'dock-rpc.exe' : 'dock-rpc');
const seaConfigPath = path.join(DIST, 'sea-config.json');

fs.writeFileSync(seaConfigPath, JSON.stringify({
  main: bundlePath,
  output: binOut,
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false,
}, null, 2));

console.log('Bundled SEA script:', path.relative(ROOT, bundlePath), '(' + (Buffer.byteLength(bundleSrc) / 1024).toFixed(1) + ' KB)');

// Node >= 25.5 supports native --build-sea directly without postject!
const help = execFileSync(process.execPath, ['--help'], { encoding: 'utf8' });
if (help.includes('--build-sea')) {
  execFileSync(process.execPath, ['--build-sea=' + seaConfigPath], { stdio: 'inherit', cwd: ROOT });
  fs.chmodSync(binOut, 0o755);
  const st = fs.statSync(binOut);
  console.log('Built standalone native binary:', path.relative(ROOT, binOut), '(' + (st.size / (1024 * 1024)).toFixed(1) + ' MB)');
} else {
  // Fallback for Node 20-24: produce SEA blob + instructions
  const blobPath = path.join(DIST, 'dock-rpc.blob');
  fs.writeFileSync(seaConfigPath, JSON.stringify({
    main: bundlePath,
    output: blobPath,
    disableExperimentalSEAWarning: true,
  }, null, 2));
  execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], { stdio: 'inherit', cwd: ROOT });
  console.log('Built SEA blob:', path.relative(ROOT, blobPath), '(upgrade to Node >= 25.5 or inject with postject for single binary)');
}
