/*
 * lib/update.js — `dock update`: bring the install to the latest GitHub
 * release with one command. Zero runtime dependencies (Node >= 18).
 *
 * Install kinds (see detectInstall):
 *   - git:        a checkout of Maftuuh1922/dock-anything → `git pull --ff-only`
 *   - npm-global: installed under node_modules/dock-anything (install.sh
 *                 tarball, or a local `npm i -g <dir>`) → release .tgz
 *                 asset when the release has one, else a shallow clone of
 *                 the tag + `npm i -g <dir>`. The package is NOT on the npm
 *                 registry, so `npm install -g dock-anything@latest` 404s
 *                 and is never attempted.
 *   - unknown:    anything else — update refuses with manual instructions.
 *
 * Safety: update only ever touches the install directory (git pull / npm
 * install -g). User data — documents, ~/.config/dock-anything — is never
 * read, moved, or deleted. After an update the new binary is run
 * (`--version`) and its version must equal the latest release before the
 * command reports success.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = 'Maftuuh1922/dock-anything';
const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;

class UpdateError extends Error {
  constructor(message, hint) {
    super(message);
    this.name = 'UpdateError';
    this.hint = hint || null;
  }
}

/**
 * Parse a version string into { major, minor, patch, pre }.
 * Accepts an optional leading `v` and an optional `-pre.release` suffix.
 * Returns null when the string is not a three-part numeric version.
 */
function parseVersion(s) {
  if (typeof s !== 'string') return null;
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(s.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
  };
}

/** Compare two version strings: -1 (a older), 0 (equal), 1 (a newer). */
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa) throw new UpdateError(`not a version: ${a}`);
  if (!pb) throw new UpdateError(`not a version: ${b}`);
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] < pb[k] ? -1 : 1;
  }
  // A release outranks its own pre-release; pre-release identifiers
  // compare numerically when both are numbers, lexically otherwise.
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const n = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < n; i++) {
    if (pa.pre[i] === undefined) return -1;
    if (pb.pre[i] === undefined) return 1;
    if (pa.pre[i] === pb.pre[i]) continue;
    const na = /^\d+$/.test(pa.pre[i]) ? Number(pa.pre[i]) : null;
    const nb = /^\d+$/.test(pb.pre[i]) ? Number(pb.pre[i]) : null;
    if (na !== null && nb !== null) return na < nb ? -1 : 1;
    return pa.pre[i] < pb.pre[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Detect how this install was made from the install root.
 *   - a `.git` directory means a checkout of the repo (git pull updates it)
 *   - a path under `node_modules/dock-anything` means a global install
 *     (install.sh tarball or `npm i -g <dir>`)
 *   - anything else is unknown — update refuses with manual instructions.
 */
function detectInstall(root) {
  const abs = path.resolve(root);
  if (fs.existsSync(path.join(abs, '.git'))) return { kind: 'git', root: abs };
  const parts = abs.split(path.sep);
  const i = parts.lastIndexOf('dock-anything');
  if (i > 0 && parts[i - 1] === 'node_modules') return { kind: 'npm-global', root: abs };
  return { kind: 'unknown', root: abs };
}

/** Default GitHub API fetch: JSON on 2xx, an Error otherwise. */
async function defaultFetchJson(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'dock-update', accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}`);
  return res.json();
}

function tgzAssetUrl(assets) {
  const hit = (assets || []).find((a) => typeof a.name === 'string' && a.name.endsWith('.tgz'));
  return hit ? (hit.browser_download_url || null) : null;
}

/**
 * Latest release of Maftuuh1922/dock-anything: `gh` first (authenticated,
 * no rate-limit trouble), GitHub API as fallback. Returns
 * { tag, version, tgzUrl } — tgzUrl is null when the release ships no .tgz.
 * Throws UpdateError with a manual fallback when neither source works.
 */
async function fetchLatest({ spawn = spawnSync, fetchJson = defaultFetchJson } = {}) {
  let ghJson = null;
  try {
    const res = spawn('gh', ['release', 'view', '--repo', REPO, '--json', 'tagName,assets'], { encoding: 'utf8' });
    if (!res.error && res.status === 0 && res.stdout) ghJson = JSON.parse(res.stdout);
  } catch (_) { /* fall through to the API */ }
  const raw = ghJson || await fetchJson(API_LATEST).catch(() => {
    throw new UpdateError(
      'tidak bisa mengecek versi terbaru — gh dan GitHub API sama-sama gagal (periksa jaringan)',
      'cek manual: gh release list --repo Maftuuh1922/dock-anything  atau  https://github.com/Maftuuh1922/dock-anything/releases',
    );
  });
  const tag = raw.tagName || raw.tag_name;
  const version = parseVersion(tag);
  if (!version) throw new UpdateError(`not a version: ${tag}`);
  return { tag, version: tag.replace(/^v/, ''), tgzUrl: tgzAssetUrl(raw.assets) };
}

/** Compare the installed version with the latest release. */
function checkUpdate(current, latest) {
  return {
    current,
    latest: latest.version,
    tag: latest.tag,
    available: compareVersions(current, latest.version) < 0,
  };
}

/** Default downloader for the release .tgz asset. */
async function defaultFetchBuffer(url) {
  const res = await fetch(url, { headers: { 'user-agent': 'dock-update' } });
  if (!res.ok) throw new Error(`download ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Run one external command; throw UpdateError with a readable tail on failure. */
function runCmd(spawn, cmd, args, { failLabel, hint, cwd } = {}) {
  const res = spawn(cmd, args, { encoding: 'utf8', ...(cwd ? { cwd } : {}) });
  if (res.error) throw new UpdateError(`${failLabel || cmd} gagal dijalankan: ${res.error.message}`, hint || null);
  if (res.status !== 0) {
    const tail = String(res.stderr || res.stdout || '').trim().slice(0, 500);
    throw new UpdateError(`${failLabel || cmd} gagal${tail ? `: ${tail}` : ''}`, hint || null);
  }
  return res.stdout || '';
}

/**
 * Full update: detect the install kind, check the latest release, update
 * when a newer one exists, then verify the new binary reports the latest
 * version before claiming success. Never touches user data — only the
 * install directory. Returns { current, latest, tag, available, updated,
 * installKind, newVersion }.
 */
async function runUpdate({ root, current, checkOnly = false, spawn = spawnSync, fetchJson = defaultFetchJson, fetchBuffer = defaultFetchBuffer } = {}) {
  const install = detectInstall(root);
  const latest = await fetchLatest({ spawn, fetchJson });
  const check = checkUpdate(current, latest);
  const base = { ...check, updated: false, installKind: install.kind, newVersion: current };
  if (!check.available || checkOnly) return base;
  if (install.kind === 'unknown') {
    throw new UpdateError(
      'cara instalasi tidak dikenali — dock update tidak tahu cara memperbarui instalasi ini',
      'update manual: git clone https://github.com/Maftuuh1922/dock-anything lalu npm link, atau jalankan ulang install.sh dari https://github.com/Maftuuh1922/dock-anything#install',
    );
  }
  let binPath;
  if (install.kind === 'git') {
    const branch = runCmd(spawn, 'git', ['-C', install.root, 'rev-parse', '--abbrev-ref', 'HEAD']).trim();
    if (branch !== 'master' && branch !== 'main') {
      throw new UpdateError(
        `checkout ada di branch ${branch} — dock update hanya bekerja dari branch master/main`,
        'pindah dulu: git checkout master  (lalu dock update lagi)',
      );
    }
    runCmd(spawn, 'git', ['-C', install.root, 'pull', '--ff-only'], {
      failLabel: 'git pull',
      hint: `coba manual: git -C ${install.root} pull --ff-only (selesaikan dulu perubahan lokal — commit atau stash — bila pull menolak)`,
    });
    binPath = path.join(install.root, 'bin', 'dock.js');
  } else {
    const npmRoot = runCmd(spawn, 'npm', ['root', '-g']).trim();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-update-'));
    try {
      let source;
      if (latest.tgzUrl) {
        const file = path.join(tmp, `dock-anything-${latest.version}.tgz`);
        fs.writeFileSync(file, await fetchBuffer(latest.tgzUrl));
        source = file;
      } else {
        // No .tgz asset on this release (and the package is not on the npm
        // registry) — pack a shallow clone of the release tag and install
        // the tarball. The tarball matters: `npm i -g <dir>` installs the
        // directory as a SYMLINK, so deleting the temp dir afterwards would
        // destroy the install; a tarball install is a real copy.
        const dir = path.join(tmp, 'dock-anything');
        runCmd(spawn, 'git', ['clone', '--depth', '1', '--branch', latest.tag, `https://github.com/${REPO}.git`, dir], {
          failLabel: 'git clone',
          hint: `periksa jaringan, lalu coba manual: git clone --depth 1 --branch ${latest.tag} https://github.com/${REPO}.git`,
        });
        const packOut = runCmd(spawn, 'npm', ['pack', dir], {
          cwd: tmp,
          failLabel: 'npm pack',
          hint: 'periksa jaringan, lalu coba manual: npm pack <clone> && npm i -g dock-anything-*.tgz',
        }).trim();
        const tgzName = packOut.split('\n').pop().trim() || `dock-anything-${latest.version}.tgz`;
        source = path.join(tmp, tgzName);
      }
      runCmd(spawn, 'npm', ['i', '-g', source], {
        failLabel: 'npm install -g',
        hint: 'bila ini soal izin (EACCES), coba dengan sudo, atau instal ulang lewat install.sh',
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    binPath = path.join(npmRoot, 'dock-anything', 'bin', 'dock.js');
  }
  const out = runCmd(spawn, process.execPath, [binPath, '--version'], { failLabel: 'verifikasi' });
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(out);
  const verified = m ? m[1] : null;
  if (verified !== latest.version) {
    throw new UpdateError(
      `verifikasi gagal: binary baru melaporkan ${verified || '(tidak terbaca)'}, diharapkan ${latest.version}`,
      'instalasi mungkin tidak berubah — coba update manual (lihat README seksi Update)',
    );
  }
  return { ...base, updated: true, newVersion: latest.version };
}

module.exports = { REPO, API_LATEST, UpdateError, parseVersion, compareVersions, detectInstall, fetchLatest, checkUpdate, runUpdate };
