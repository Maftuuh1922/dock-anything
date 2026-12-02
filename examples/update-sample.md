# `dock update` — sample outputs (real runs, 2026-12-02)

All outputs below are from real runs against the live repo
(Maftuuh1922/dock-anything), not from tests. The installed version at the
time was 1.6.0 (the latest release), so the "already latest" runs show the
no-op path; the update paths were proven end-to-end from a 1.5.0 install.

## 1. `dock update --check` — already latest (worktree, git checkout)

```
$ dock update --check
terinstal: 1.6.0
terbaru:   1.6.0 (v1.6.0)
update tersedia: tidak — sudah versi terbaru
```

```json
$ dock update --check --json
{
  "current": "1.6.0",
  "latest": "1.6.0",
  "tag": "v1.6.0",
  "available": false,
  "updated": false,
  "installKind": "git",
  "newVersion": "1.6.0"
}
```

```
$ dock update
dock-anything 1.6.0 — sudah versi terbaru (v1.6.0)
```

## 2. Git checkout, 1.5.0 → 1.6.0 (scratch clone, real `git pull`)

A scratch clone was put on local `master` at tag v1.5.0 (tracking
origin/master), then updated with the new code:

```
CHECK:  {"current":"1.5.0","latest":"1.6.0","tag":"v1.6.0","available":true,"updated":false,"installKind":"git","newVersion":"1.5.0"}
UPDATE: {"current":"1.5.0","latest":"1.6.0","tag":"v1.6.0","available":true,"updated":true,"installKind":"git","newVersion":"1.6.0"}
$ git log --oneline -1
de6b902 docs: mark 1.6.0 as released
$ dock version
dock-anything 1.6.0
```

## 3. Global install, 1.5.0 → 1.6.0 (fake npm prefix, real clone + pack + install)

A fake global prefix (`npm_config_prefix=/tmp/fakeglobal`) held a 1.5.0
install; v1.6.0 ships no `.tgz` asset, so the update cloned the tag,
packed it, and installed the tarball:

```
$ dock version
dock-anything 1.5.0
$ dock update
updated: 1.5.0 → 1.6.0 (terverifikasi: dock-anything 1.6.0)
$ dock version
dock-anything 1.6.0
```

After the update, `/tmp/fakeglobal/lib/node_modules/dock-anything` is a real
directory (a copy), not a symlink, and the `dock` shim works.

## 4. A real bug this evidence caught

The first npm-global run failed at verification: `npm i -g <dir>` installs
the directory as a **symlink**, and the temp dir was deleted afterwards,
destroying the install. The verify step caught it (that is its job); the
fix packs the clone and installs the tarball instead — a real copy — and
section 3 above is the re-run after the fix. The same run also exposed a
doubled "gagal gagal" in error messages, fixed in the same pass.
