/*
 * lib/update.js — `dock update`: bring the install to the latest GitHub
 * release with one command. Zero runtime dependencies (Node >= 18).
 *
 * Install kinds (see detectInstall):
 *   - git:        a checkout of Maftuuh1922/dock-anything → `git pull --ff-only`
 *                 (master/main only; no rebuild step — the runtime is
 *                 zero-dependency pure JS, `dock build` only builds the
 *                 landing site, not the installed runtime)
 *   - npm-global: installed under node_modules/dock-anything (install.sh
 *                 tarball, or a local `npm i -g <dir>`) → release .tgz
 *                 asset when the release has one, else a shallow clone of
 *                 the tag, packed and installed with `npm i -g`. The
 *                 install goes to the same prefix this install came from,
 *                 so a PREFIX install is updated in place. The package is
 *                 NOT on the npm registry, so `npm install -g
 *                 dock-anything@latest` 404s and is never attempted.
 *   - unknown:    anything else — update refuses with manual instructions.
 *
 * Safety: update only ever touches the install directory (git pull / npm
 * install -g). User data — documents, ~/.config/dock-anything — is never
 * read, moved, or deleted. After an update the new binary is run
 * (`--version`) and its version must equal the latest release before the
 * command reports success. When verification fails after the install
 * changed, the old install is rolled back (git: reset --hard to the
 * pre-pull HEAD when the tree was clean; npm-global: the pre-install
 * directory is restored from backup).
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = 'Maftuuh1922/dock-anything';
const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;

const INSTALL_KINDS = Object.freeze({ GIT: 'git', NPM_GLOBAL: 'npm-global', UNKNOWN: 'unknown' });
const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

function defaultCachePath(env = process.env) {
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'dock-anything', 'update-cache.json');
}

function readUpdateCache(cachePath = defaultCachePath()) {
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (!raw || typeof raw.latest !== 'string' || typeof raw.checkedAt !== 'number') return null;
    return raw;
  } catch (_) { return null; }
}

function writeUpdateCache(cachePath = defaultCachePath(), entry = {}) {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify({
      latest: String(entry.latest || ''),
      tag: String(entry.tag || ''),
      releaseUrl: entry.releaseUrl || null,
      checkedAt: Number(entry.checkedAt) || Date.now(),
    }, null, 2));
  } catch (_) { /* best-effort cache */ }
}

class UpdateError extends Error {
  constructor(message, hint) {
    super(message);
    this.name = 'UpdateError';
    this.hint = hint || null;
  }
}

// One shared version pattern: parseVersion anchors it, findVersion searches
// with it, so the two can never drift apart.
const VERSION_CORE = String.raw`(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?`;
const VERSION_FULL = new RegExp(`^v?${VERSION_CORE}$`);
const VERSION_FIND = new RegExp(VERSION_CORE);

/**
 * Parse a version string into { major, minor, patch, pre }.
 * Accepts an optional leading `v` and an optional `-pre.release` suffix.
 * Returns null when the string is not a three-part numeric version.
 */
function parseVersion(s) {
  if (typeof s !== 'string') return null;
  const match = VERSION_FULL.exec(s.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  };
}

/** First version-looking token inside free text, or null. */
function findVersion(text) {
  if (typeof text !== 'string') return null;
  const match = VERSION_FIND.exec(text);
  return match ? match[0] : null;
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
  if (fs.existsSync(path.join(abs, '.git'))) return { kind: INSTALL_KINDS.GIT, root: abs };
  const parts = abs.split(path.sep);
  const i = parts.lastIndexOf('dock-anything');
  if (i > 0 && parts[i - 1] === 'node_modules') return { kind: INSTALL_KINDS.NPM_GLOBAL, root: abs };
  return { kind: INSTALL_KINDS.UNKNOWN, root: abs };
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
  if (!hit) return null;
  // The REST API names it browser_download_url; `gh release view --json`
  // names the same browser download URL `url` (apiUrl is the API URL).
  return hit.browser_download_url || hit.url || null;
}

/**
 * Latest release of Maftuuh1922/dock-anything: `gh` first (authenticated,
 * no rate-limit trouble), GitHub API as fallback. Returns
 * { tag, version, tgzUrl } — tgzUrl is null when the release ships no .tgz.
 * Throws UpdateError with a manual fallback when neither source works.
 * `deps` is the injected-externals bundle { spawn, fetchJson }.
 */
async function fetchLatest(deps = {}) {
  const spawn = deps.spawn || spawnSync;
  const fetchJson = deps.fetchJson || defaultFetchJson;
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
 * install directory. When a step after the install fails, the old install
 * is rolled back and the rollback is named in the error. Returns
 * { current, latest, tag, available, updated, installKind, newVersion }.
 */
async function runUpdate({ root, current, checkOnly = false, spawn = spawnSync, fetchJson = defaultFetchJson, fetchBuffer = defaultFetchBuffer } = {}) {
  const deps = { spawn, fetchJson, fetchBuffer };
  const install = detectInstall(root);
  const latest = await fetchLatest(deps);
  const check = checkUpdate(current, latest);
  const report = { ...check, updated: false, installKind: install.kind, newVersion: current };
  if (!check.available || checkOnly) return report;
  if (install.kind === INSTALL_KINDS.UNKNOWN) {
    throw new UpdateError(
      'cara instalasi tidak dikenali — dock update tidak tahu cara memperbarui instalasi ini',
      'update manual: git clone https://github.com/Maftuuh1922/dock-anything lalu npm link, atau jalankan ulang install.sh dari https://github.com/Maftuuh1922/dock-anything#install',
    );
  }
  // Rollback: set only after the mutating step, runs only when a later step
  // fails. It never throws — it returns a note naming what happened.
  let rollback = null;
  let tmp = null;
  try {
    if (install.kind === INSTALL_KINDS.GIT) {
      const branch = runCmd(deps.spawn, 'git', ['-C', install.root, 'rev-parse', '--abbrev-ref', 'HEAD']).trim();
      if (branch !== 'master' && branch !== 'main') {
        throw new UpdateError(
          `checkout ada di branch ${branch} — dock update hanya bekerja dari branch master/main`,
          'pindah dulu: git checkout master  (lalu dock update lagi)',
        );
      }
      const oldHead = runCmd(deps.spawn, 'git', ['-C', install.root, 'rev-parse', 'HEAD']).trim();
      const clean = runCmd(deps.spawn, 'git', ['-C', install.root, 'status', '--porcelain']).trim() === '';
      // No rebuild step: the runtime is zero-dependency pure JS; `dock
      // build` only builds the landing site (docs/), not the runtime.
      runCmd(deps.spawn, 'git', ['-C', install.root, 'pull', '--ff-only'], {
        failLabel: 'git pull',
        hint: `coba manual: git -C ${install.root} pull --ff-only (selesaikan dulu perubahan lokal — commit atau stash — bila pull menolak)`,
      });
      rollback = () => {
        if (!clean) return `rollback dilewati (ada perubahan lokal) — pulihkan manual: git reset --hard ${oldHead}`;
        try {
          runCmd(deps.spawn, 'git', ['-C', install.root, 'reset', '--hard', oldHead]);
          return `rollback: checkout dikembalikan ke ${oldHead}`;
        } catch (_) {
          return `rollback gagal — pulihkan manual: git reset --hard ${oldHead}`;
        }
      };
    } else {
      // npm-global: install into the same prefix this install came from
      // (ROOT is <prefix>/lib/node_modules/dock-anything), so a PREFIX
      // install is updated in place instead of at the default global root.
      const prefix = path.resolve(install.root, '..', '..', '..');
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-update-'));
      const backup = path.join(tmp, 'backup');
      fs.cpSync(install.root, backup, { recursive: true });
      rollback = () => {
        try {
          fs.rmSync(install.root, { recursive: true, force: true });
          fs.cpSync(backup, install.root, { recursive: true });
          return `rollback: instalasi lama (${current}) dipulihkan`;
        } catch (_) {
          return 'rollback gagal — instal ulang manual (lihat README seksi Update)';
        }
      };
      let source;
      if (latest.tgzUrl) {
        const file = path.join(tmp, `dock-anything-${latest.version}.tgz`);
        fs.writeFileSync(file, await deps.fetchBuffer(latest.tgzUrl));
        source = file;
      } else {
        // No .tgz asset on this release (and the package is not on the npm
        // registry) — pack a shallow clone of the release tag and install
        // the tarball. The tarball matters: `npm i -g <dir>` installs the
        // directory as a SYMLINK, so deleting the temp dir afterwards would
        // destroy the install; a tarball install is a real copy.
        const dir = path.join(tmp, 'dock-anything');
        runCmd(deps.spawn, 'git', ['clone', '--depth', '1', '--branch', latest.tag, `https://github.com/${REPO}.git`, dir], {
          failLabel: 'git clone',
          hint: `periksa jaringan, lalu coba manual: git clone --depth 1 --branch ${latest.tag} https://github.com/${REPO}.git`,
        });
        const packOut = runCmd(deps.spawn, 'npm', ['pack', dir], {
          cwd: tmp,
          failLabel: 'npm pack',
          hint: 'periksa jaringan, lalu coba manual: npm pack <clone> && npm i -g dock-anything-*.tgz',
        }).trim();
        const tgzName = packOut.split('\n').pop().trim() || `dock-anything-${latest.version}.tgz`;
        source = path.join(tmp, tgzName);
      }
      runCmd(deps.spawn, 'npm', ['i', '-g', '--prefix', prefix, source], {
        failLabel: 'npm install -g',
        hint: 'bila ini soal izin (EACCES), coba dengan sudo, atau instal ulang lewat install.sh',
      });
    }
    const binPath = path.join(install.root, 'bin', 'dock.js');
    const out = runCmd(deps.spawn, process.execPath, [binPath, '--version'], { failLabel: 'verifikasi' });
    const verified = findVersion(out);
    if (verified !== latest.version) {
      throw new UpdateError(
        `verifikasi gagal: binary baru melaporkan ${verified || '(tidak terbaca)'}, diharapkan ${latest.version}`,
        'instalasi mungkin tidak berubah — coba update manual (lihat README seksi Update)',
      );
    }
    writeUpdateCache(defaultCachePath(), { latest: latest.version, tag: latest.tag, releaseUrl: `https://github.com/${REPO}/releases/tag/${latest.tag}`, checkedAt: Date.now() });
    return { ...report, updated: true, newVersion: latest.version };
  } catch (e) {
    if (rollback) {
      let note;
      try { note = rollback(); } catch (_) { note = 'rollback gagal — pulihkan manual (lihat README seksi Update)'; }
      if (e instanceof UpdateError) e.message += ` — ${note}`;
      else throw new UpdateError(`${e.message} — ${note}`, null);
    }
    throw e;
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Cached non-blocking update status for CLI banners and Web Editor UI.
 * Never throws; returns offline/disabled flags cleanly when network is unavailable.
 */
async function getUpdateStatus({
  root,
  current,
  force = false,
  cachePath = defaultCachePath(),
  ttlMs = DEFAULT_TTL_MS,
  env = process.env,
  spawn = spawnSync,
  fetchJson = defaultFetchJson,
} = {}) {
  const install = root ? detectInstall(root) : { kind: INSTALL_KINDS.UNKNOWN, root: '' };
  const releaseFallback = `https://github.com/${REPO}/releases`;
  if (env && (env.DOCK_NO_UPDATE_CHECK === '1' || env.DOCK_NO_UPDATE_CHECK === 'true')) {
    return { current, latest: current, tag: `v${current}`, available: false, disabled: true, installKind: install.kind, releaseUrl: releaseFallback, checkedAt: null, cached: false };
  }
  const cached = !force ? readUpdateCache(cachePath) : null;
  if (cached && (Date.now() - cached.checkedAt) < ttlMs && parseVersion(cached.latest)) {
    const available = compareVersions(current, cached.latest) < 0;
    return {
      current,
      latest: cached.latest,
      tag: cached.tag || `v${cached.latest}`,
      available,
      installKind: install.kind,
      releaseUrl: cached.releaseUrl || `https://github.com/${REPO}/releases/tag/${cached.tag || 'v' + cached.latest}`,
      checkedAt: cached.checkedAt,
      cached: true,
    };
  }
  try {
    const latest = await Promise.race([
      fetchLatest({ spawn, fetchJson }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('update check timeout')), 4000).unref?.()),
    ]);
    const now = Date.now();
    const releaseUrl = `https://github.com/${REPO}/releases/tag/${latest.tag}`;
    writeUpdateCache(cachePath, { latest: latest.version, tag: latest.tag, releaseUrl, checkedAt: now });
    const available = compareVersions(current, latest.version) < 0;
    return {
      current,
      latest: latest.version,
      tag: latest.tag,
      available,
      installKind: install.kind,
      releaseUrl,
      checkedAt: now,
      cached: false,
    };
  } catch (_) {
    if (cached && parseVersion(cached.latest)) {
      const available = compareVersions(current, cached.latest) < 0;
      return {
        current,
        latest: cached.latest,
        tag: cached.tag || `v${cached.latest}`,
        available,
        installKind: install.kind,
        releaseUrl: cached.releaseUrl || releaseFallback,
        checkedAt: cached.checkedAt,
        cached: true,
        offline: true,
      };
    }
    return { current, latest: current, tag: `v${current}`, available: false, offline: true, installKind: install.kind, releaseUrl: releaseFallback, checkedAt: null, cached: false };
  }
}

module.exports = {
  REPO, API_LATEST, INSTALL_KINDS, DEFAULT_TTL_MS, UpdateError,
  parseVersion, findVersion, compareVersions, detectInstall,
  fetchLatest, checkUpdate, runUpdate,
  defaultCachePath, readUpdateCache, writeUpdateCache, getUpdateStatus,
};
