#!/usr/bin/env bash
# Prime Desktop — one-command installer.
# Checks prerequisites, detects an existing prime-agent SDK, installs deps,
# and launches the app. Safe to re-run.
set -euo pipefail

# Colors (auto-disable when not a TTY)
if [ -t 1 ]; then
  BOLD=$'\033[1m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'
  RED=$'\033[31m'; CYAN=$'\033[36m'; DIM=$'\033[2m'; RESET=$'\033[0m'
else
  BOLD=""; GREEN=""; YELLOW=""; RED=""; CYAN=""; DIM=""; RESET=""
fi
say()  { printf '%s\n' "${CYAN}${BOLD}[prime-desktop]${RESET} $*"; }
ok()   { printf '%s\n' "${GREEN}✓${RESET} $*"; }
warn() { printf '%s\n' "${YELLOW}!${RESET} $*"; }
err()  { printf '%s\n' "${RED}✗${RESET} $*"; }
die()  { err "$*"; exit 1; }

# --- resolve the directory containing this script (works from any cwd) ---
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

say "Prime Desktop installer"
say "========================"

# --- 1. Node.js + npm ---
NODE_OK=0
if command -v node >/dev/null 2>&1; then
  NODE_VER="$(node -v 2>/dev/null | sed 's/^v//')"
  NODE_MAJOR="${NODE_VER%%.*}"
  # Strip build metadata (e.g. "22.3.0" -> 22; tolerate "v22")
  NODE_MAJOR="${NODE_MAJOR//[^0-9]/}"
  if [ -n "${NODE_MAJOR:-}" ] && [ "$NODE_MAJOR" -ge 20 ]; then
    ok "Node.js ${NODE_VER} found"
    NODE_OK=1
  else
    warn "Node.js ${NODE_VER} found, but 20+ is required."
  fi
else
  warn "Node.js not found on PATH."
fi

if [ "$NODE_OK" -ne 1 ]; then
  err "Node.js 20+ is required to run Prime Desktop."
  err ""
  err "Install it first, e.g.:"
  err "  Windows:   https://nodejs.org  (or: winget install OpenJS.NodeJS.LTS)"
  err "  Debian/U:  sudo apt install -y nodejs npm"
  err "  macOS:     brew install node"
  err "  Generic:   https://github.com/nvm-sh/nvm (then: nvm install --lts)"
  err ""
  err "Then re-run: bash install.sh"
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  die "npm not found on PATH. Install Node.js (which bundles npm) and re-run."
fi
ok "npm $(npm -v 2>/dev/null || echo '?') found"

# --- 2. Detect prime-agent (informational + tailored guidance) ---
say "Looking for prime-agent..."
SDK_FOUND=""
SDK_DESC=""

if [ -n "${PRIME_DESKTOP_SDK:-}" ]; then
  SDK_FOUND="$PRIME_DESKTOP_SDK"
  SDK_DESC="PRIME_DESKTOP_SDK env var"
elif command -v prime-agent >/dev/null 2>&1; then
  SDK_FOUND="$(command -v prime-agent)"
  SDK_DESC="global CLI (on PATH)"
else
  GLOBAL_ROOT="$(npm root -g 2>/dev/null || true)"
  if [ -n "$GLOBAL_ROOT" ]; then
    if [ -d "$GLOBAL_ROOT/prime-agent" ]; then
      SDK_FOUND="$GLOBAL_ROOT/prime-agent"; SDK_DESC="global npm package"
    elif [ -d "$GLOBAL_ROOT/@earendil-works/pi-coding-agent" ]; then
      SDK_FOUND="$GLOBAL_ROOT/@earendil-works/pi-coding-agent"; SDK_DESC="global npm package"
    fi
  fi
  # local project dependency
  if [ -z "$SDK_FOUND" ]; then
    if [ -d "$SCRIPT_DIR/node_modules/@earendil-works/pi-coding-agent" ]; then
      SDK_FOUND="$SCRIPT_DIR/node_modules/@earendil-works/pi-coding-agent"; SDK_DESC="local npm package"
    fi
  fi
fi

if [ -n "$SDK_FOUND" ]; then
  ok "prime-agent detected via ${SDK_DESC}:"
  printf '  %s%s%s\n' "${DIM}" "$SDK_FOUND" "$RESET"
else
  warn "No prime-agent install detected yet. Prime Desktop will still open so you can set it up."
  warn "Install it with one of:"
  warn "  npm i -g prime-agent                       # global CLI"
  warn "  npm i @earendil-works/pi-coding-agent      # local dependency"
  warn "  set PRIME_DESKTOP_SDK=/path/to/sdk        # or point directly at an SDK"
fi

# --- 3. Ensure bash.exe on Windows (agent shell tools need it) ---
if [ "$(uname -s 2>/dev/null || echo '')" = "MINGW"* ] || [ "$OS" = "Windows_NT" ]; then
  if ! command -v bash >/dev/null 2>&1; then
    warn "bash.exe not found on PATH. prime-agent shell tools need Cygwin/MSYS2/WSL bash."
    warn "Install it and add to PATH, then restart the app."
  fi
fi

# --- 4. Install / prune dependencies ---
say "Installing dependencies..."
# If node_modules exists, just prune; otherwise a fresh install.
if [ -d node_modules ]; then
  if command -v npm >/dev/null 2>&1; then
    npm prune --no-audit --no-fund >/dev/null 2>&1 || true
    ok "Dependencies already present (pruned)."
  fi
else
  # npm may block electron's postinstall; approve it explicitly then install.
  npm install --no-audit --no-fund || {
    warn "npm install hit a blocked postinstall. Approving Electron and retrying..."
    npm install-scripts approve electron 2>/dev/null || true
    node node_modules/electron/install.js 2>/dev/null || true
    npm install --no-audit --no-fund
  }
  ok "Dependencies installed."
fi

# --- 5. Launch ---
say "Launching Prime Desktop..."
if command -v npx >/dev/null 2>&1; then
  # Run in the terminal foreground; Ctrl+C stops it. On Windows use start.
  npx electron . || {
    # On Windows, npx may spawn oddly; try electron directly.
    if [ -x node_modules/.bin/electron ]; then
      node_modules/.bin/electron .
    else
      die "Failed to launch Electron."
    fi
  }
else
  node_modules/.bin/electron . || die "Failed to launch Electron."
fi
