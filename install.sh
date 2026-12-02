#!/usr/bin/env bash
# DockAnything installer — one line, no dependencies.
#
#   curl -fsSL https://raw.githubusercontent.com/Maftuuh1922/dock-anything/master/install.sh | bash
#
# Environment:
#   PREFIX=/some/path   install there instead of the npm global prefix
#   DOCK_VERSION=1.4.0  pin a release instead of "latest"
#   DRY_RUN=1           print what would happen, install nothing
set -euo pipefail

REPO="Maftuuh1922/dock-anything"
VERSION="${DOCK_VERSION:-latest}"
DRY_RUN="${DRY_RUN:-0}"

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || die "node is required (>= 18). Install Node first: https://nodejs.org"
command -v npm  >/dev/null 2>&1 || die "npm is required (ships with Node)"
say "node $(node -v) · npm $(npm -v)"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
TGZ="$TMP/dock-anything.tgz"

if [ "$VERSION" = "latest" ]; then
  URL="https://github.com/$REPO/releases/latest/download/dock-anything.tgz"
  # release assets are versioned; resolve the real name through the API
  ASSET="$(node -e '
    const https=require("https");
    https.get("https://api.github.com/repos/Maftuuh1922/dock-anything/releases/latest",
      {headers:{"user-agent":"dock-install","accept":"application/vnd.github+json"}}, r => {
        let b=""; r.on("data",d=>b+=d); r.on("end",()=>{
          try{const j=JSON.parse(b);const a=(j.assets||[]).find(x=>x.name.endsWith(".tgz"));
            if(!a){process.exit(1)};process.stdout.write(a.browser_download_url);}catch(e){process.exit(1)}
        });
      }).on("error",()=>process.exit(1));' 2>/dev/null || true)"
  if [ -z "$ASSET" ]; then
    # The API is rate-limited for anonymous callers; the release redirect is not.
    TAG="$(curl -sI -H 'Cache-Control: no-cache' "https://github.com/$REPO/releases/latest?cb=$(date +%s)" \
      | tr -d '\r' | awk -F'/tag/' '/^location:/{print $2}')" 
    [ -n "$TAG" ] || die "could not resolve the latest release tag"
    ASSET="https://github.com/$REPO/releases/download/$TAG/dock-anything-${TAG#v}.tgz"
  fi
  URL="$ASSET"
else
  URL="https://github.com/$REPO/releases/download/v$VERSION/dock-anything-$VERSION.tgz"
fi

say "downloading $URL"
if [ "$DRY_RUN" = "1" ]; then say "dry run: would download to $TGZ and run npm i -g"; exit 0; fi
curl -fsSL "$URL" -o "$TGZ" || die "download failed: $URL"
say "package $(wc -c < "$TGZ" | tr -d ' ') bytes"

if [ -n "${PREFIX:-}" ]; then
  say "installing into $PREFIX"
  npm i -g --prefix "$PREFIX" "$TGZ" >/dev/null
  BIN="$PREFIX/bin/dock"
else
  say "installing globally (npm i -g)"
  if ! npm i -g "$TGZ" >/dev/null 2>&1; then
    PREFIX="$HOME/.local"
    say "global install not permitted; installing into $PREFIX instead"
    mkdir -p "$PREFIX"
    npm i -g --prefix "$PREFIX" "$TGZ" >/dev/null
    BIN="$PREFIX/bin/dock"
    say "add to PATH: export PATH=\"$PREFIX/bin:\$PATH\""
  else
    BIN="$(command -v dock || true)"
  fi
fi

[ -n "$BIN" ] && [ -x "$BIN" ] || die "install finished but the dock binary was not found"
say ""
say "installed: $("$BIN" version)"
say ""
say "next:"
say "  dock serve 8000        # editor + REST API at http://127.0.0.1:8000"
say "  dock mcp               # MCP server over stdio"
say "  dock template          # list the 8 templates"
say "  dock kit .             # make a repo agent-native"
