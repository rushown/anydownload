#!/usr/bin/env bash
# anydownload — set up and run everything with one command (Linux / macOS / WSL).
#
#   ./run.sh                 set up (first time), build, start, open the browser
#   ./run.sh --dev           development mode: hot reload at http://localhost:5173
#   ./run.sh --port 9000     use another port (default 8787; next free one is picked if busy)
#   ./run.sh --lan           let phones/laptops on your Wi-Fi open it
#   ./run.sh --rebuild       force a fresh build of the web app
#   ./run.sh --no-browser    don't open the browser
#   ./run.sh --setup         only install/build, don't start
#   ./run.sh --docker        build and run the Docker image instead
#
# Needs: bash, curl, tar. Node.js 20+ and yt-dlp are used from your system if present,
# otherwise downloaded into .local/ (nothing is installed system-wide). Ctrl+C stops it.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLIENT="$ROOT/client"
SERVER="$ROOT/server"
LOCAL="$ROOT/.local"
NODE_MAJOR=22

PORT=8787 DEV=0 LAN=0 REBUILD=0 BROWSER=1 SETUP_ONLY=0 DOCKER=0

# ---------- output ----------
if [ -t 1 ]; then B=$'\033[1m' D=$'\033[2m' G=$'\033[38;5;191m' Y=$'\033[33m' R=$'\033[31m' N=$'\033[0m'; else B= D= G= Y= R= N=; fi
step() { printf '  %s·%s %s\n' "$D" "$N" "$*"; }
ok()   { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
die()  { printf '  %s✗%s %s\n' "$R" "$N" "$1" >&2; [ -n "${2:-}" ] && printf '    %s\n' "$2" >&2; exit 1; }

usage() { sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0; }

while [ $# -gt 0 ]; do
  case "$1" in
    --port) [ -n "${2:-}" ] || die "--port needs a number"; PORT="$2"; shift ;;
    --port=*) PORT="${1#*=}" ;;
    --dev) DEV=1 ;;
    --lan) LAN=1 ;;
    --rebuild) REBUILD=1 ;;
    --no-browser) BROWSER=0 ;;
    --setup) SETUP_ONLY=1 ;;
    --docker) DOCKER=1 ;;
    -h|--help) usage ;;
    *) die "Unknown option: $1" "Run ./run.sh --help" ;;
  esac
  shift
done
case "$PORT" in ''|*[!0-9]*) die "Port must be a number: $PORT" ;; esac

printf '\n  %sanydownload%s  %ssetup & run%s\n\n' "$B" "$N" "$D" "$N"
[ -d "$CLIENT" ] && [ -d "$SERVER" ] || die "client/ and server/ not found next to run.sh."
command -v curl >/dev/null || die "curl is required." "Install it with your package manager (apt/dnf/brew install curl)."
mkdir -p "$LOCAL"

# ---------- platform ----------
OS="$(uname -s)" ARCH="$(uname -m)"
case "$OS" in Linux) NODE_OS=linux ;; Darwin) NODE_OS=darwin ;; *) die "Unsupported OS: $OS" "On Windows use WSL, or run: py run.py" ;; esac
case "$ARCH" in x86_64|amd64) NODE_ARCH=x64 ;; aarch64|arm64) NODE_ARCH=arm64 ;; *) die "Unsupported CPU: $ARCH" ;; esac

# Progress bars only when someone is watching; quiet in logs/CI.
if [ -t 2 ]; then CURL_PROGRESS=--progress-bar; else CURL_PROGRESS=-sS; fi
export NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
older_than_day() { [ ! -e "$1" ] || [ -n "$(find "$1" -mmin +1440 2>/dev/null)" ]; }

random_hex() {
  if command -v openssl >/dev/null; then openssl rand -hex 32
  else od -An -tx1 -N32 /dev/urandom | tr -d ' \n'; fi
}

# ---------- docker mode ----------
if [ "$DOCKER" = 1 ]; then
  command -v docker >/dev/null || die "Docker is not installed." "Get it from https://docs.docker.com/get-docker/ or run without --docker."
  [ -f "$LOCAL/secret" ] || random_hex > "$LOCAL/secret"
  step "Building the Docker image (first time takes a few minutes)…"
  docker build -t anydownload "$ROOT"
  ok "Image built"
  args=(-p "$PORT:10000" -e "SECRET=$(cat "$LOCAL/secret")" -e TRUST_PROXY=0)
  if [ -f "$ROOT/cookies.txt" ]; then args+=(-e "COOKIES_B64=$(base64 < "$ROOT/cookies.txt" | tr -d '\n')"); ok "Using cookies.txt"; fi
  [ "$SETUP_ONLY" = 1 ] && exit 0
  printf '\n  %sStarting →%s %shttp://localhost:%s%s  %s(Ctrl+C to stop)%s\n\n' "$G$B" "$N" "$B" "$PORT" "$N" "$D" "$N"
  exec docker run --rm -it --name anydownload "${args[@]}" anydownload
fi

# ---------- Node.js ----------
node_ok() { command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 20 ]; }
[ -x "$LOCAL/node/bin/node" ] && export PATH="$LOCAL/node/bin:$PATH"
if ! node_ok; then
  command -v tar >/dev/null || die "tar is required to set up Node.js."
  have="$(command -v node >/dev/null && node --version || echo none)"
  step "Node.js 20+ not found (have: $have). Downloading Node $NODE_MAJOR into .local/ (one time)…"
  base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  sums="$(curl -fsSL "$base/SHASUMS256.txt")" || die "Couldn't reach nodejs.org." "Install Node.js 20+ yourself from https://nodejs.org"
  file="$(printf '%s\n' "$sums" | awk -v s="-${NODE_OS}-${NODE_ARCH}.tar.gz" '$2 ~ s"$" {print $2; exit}')"
  want="$(printf '%s\n' "$sums" | awk -v f="$file" '$2==f {print $1}')"
  [ -n "$file" ] || die "No Node.js build for ${NODE_OS}-${NODE_ARCH}."
  tmp="$LOCAL/$file"
  curl -fL $CURL_PROGRESS -o "$tmp" "$base/$file" || die "Node.js download failed."
  [ "$(sha256 "$tmp")" = "$want" ] || { rm -f "$tmp"; die "Node.js download is corrupted (checksum mismatch). Run again."; }
  rm -rf "$LOCAL/node" && mkdir -p "$LOCAL/node"
  tar -xzf "$tmp" -C "$LOCAL/node" --strip-components=1 && rm -f "$tmp"
  export PATH="$LOCAL/node/bin:$PATH"
  node_ok || die "Node.js setup failed." "Delete $LOCAL/node and try again, or install Node.js 20+ from https://nodejs.org"
fi
ok "Node.js $(node --version)"

# ---------- yt-dlp ----------
case "$NODE_OS-$NODE_ARCH" in
  darwin-*) YT_ASSET=yt-dlp_macos ;;
  linux-arm64) YT_ASSET=yt-dlp_linux_aarch64 ;;
  *) YT_ASSET=yt-dlp_linux ;;
esac
YTDLP="${YTDLP_PATH:-}"
if [ -z "$YTDLP" ]; then
  if [ -x "$LOCAL/yt-dlp" ]; then YTDLP="$LOCAL/yt-dlp"
  elif command -v yt-dlp >/dev/null; then YTDLP="$(command -v yt-dlp)"
  else
    step "Downloading yt-dlp (one time)…"
    curl -fL $CURL_PROGRESS -o "$LOCAL/yt-dlp.part" "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$YT_ASSET" \
      || die "Couldn't download yt-dlp." "Install it yourself (pip install -U yt-dlp) and run again."
    chmod +x "$LOCAL/yt-dlp.part" && mv "$LOCAL/yt-dlp.part" "$LOCAL/yt-dlp"
    YTDLP="$LOCAL/yt-dlp"
    touch "$LOCAL/ytdlp-updated"
  fi
fi
# Sites change often: update yt-dlp at most once a day.
if older_than_day "$LOCAL/ytdlp-updated"; then
  step "Checking for yt-dlp updates…"
  out="$("$YTDLP" -U 2>&1 || true)"
  if printf '%s' "$out" | grep -qi pip && command -v python3 >/dev/null; then
    python3 -m pip install -U -q yt-dlp >/dev/null 2>&1 || warn "Couldn't update yt-dlp with pip (continuing)."
  fi
  touch "$LOCAL/ytdlp-updated"
fi
YTV="$("$YTDLP" --version 2>/dev/null || true)"
[ -n "$YTV" ] || die "yt-dlp doesn't run ($YTDLP)." "Delete $LOCAL/yt-dlp and run again."
ok "yt-dlp $YTV"

# ---------- packages ----------
npm_install() { # folder name
  local dir="$1" name="$2" marker="$1/node_modules/.installed"
  if [ -f "$marker" ] && [ ! "$dir/package-lock.json" -nt "$marker" ] && [ ! "$dir/package.json" -nt "$marker" ]; then
    ok "$name packages ready"; return
  fi
  step "Installing $name packages (first run takes a minute)…"
  local cmd=install; [ -f "$dir/package-lock.json" ] && cmd=ci
  (cd "$dir" && npm "$cmd" --no-audit --no-fund --loglevel=error) || die "npm $cmd failed in $name."
  touch "$marker"
  ok "$name packages installed"
}
npm_install "$SERVER" server
npm_install "$CLIENT" "web app"

build_client() {
  local dist="$CLIENT/dist/index.html"
  if [ "$REBUILD" = 0 ] && [ -f "$dist" ] && [ -z "$(find "$CLIENT/src" "$CLIENT/public" "$CLIENT/index.html" "$CLIENT/vite.config.js" "$CLIENT/package.json" \
       -type f -newer "$dist" -not -path "*/public/ffmpeg/*" 2>/dev/null | head -1)" ]; then
    ok "Web app is up to date"; return
  fi
  step "Building the web app…"
  local log="$LOCAL/build.log"
  (cd "$CLIENT" && npm run build) >"$log" 2>&1 || { tail -30 "$log"; die "Build failed (full log: $log)."; }
  ok "Web app built"
}
[ "$DEV" = 1 ] || build_client

[ -f "$LOCAL/secret" ] || { random_hex > "$LOCAL/secret"; chmod 600 "$LOCAL/secret"; }

if [ "$SETUP_ONLY" = 1 ]; then
  printf '\n  %sSetup complete.%s Start it with %s./run.sh%s\n\n' "$G" "$N" "$B" "$N"; exit 0
fi

# ---------- run ----------
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
if port_busy "$PORT"; then
  start=$PORT
  for p in $(seq $((PORT + 1)) $((PORT + 50))); do port_busy "$p" || { PORT=$p; break; }; done
  [ "$PORT" != "$start" ] || die "Port $start is busy." "Use another: ./run.sh --port 9000"
  warn "Port $start is busy, using $PORT"
fi

export PORT YTDLP_PATH="$YTDLP"
export SECRET="${SECRET:-$(cat "$LOCAL/secret")}"
export CLIENT_ORIGIN="${CLIENT_ORIGIN:-*}"
export TRUST_PROXY="${TRUST_PROXY:-0}"   # nothing sits in front locally
[ "$LAN" = 1 ] && export HOST="${HOST:-0.0.0.0}" || export HOST="${HOST:-127.0.0.1}"
if [ -f "$ROOT/cookies.txt" ] && [ -z "${COOKIES_FILE:-}" ]; then export COOKIES_FILE="$ROOT/cookies.txt"; ok "Using cookies.txt"; fi

PIDS=()
cleanup() {
  trap - INT TERM EXIT
  [ ${#PIDS[@]} -gt 0 ] || return 0
  printf '\n'; step "Stopping…"
  for p in "${PIDS[@]}"; do kill -TERM "$p" 2>/dev/null || true; pkill -TERM -P "$p" 2>/dev/null || true; done
  for _ in $(seq 50); do
    alive=0; for p in "${PIDS[@]}"; do kill -0 "$p" 2>/dev/null && alive=1; done
    [ "$alive" = 0 ] && break; sleep 0.1
  done
  for p in "${PIDS[@]}"; do kill -KILL "$p" 2>/dev/null || true; done
  ok "Stopped"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [ "$DEV" = 1 ]; then
  WEB_PORT=5173
  (cd "$SERVER" && exec node --watch src/index.js) & PIDS+=($!)
  host=(); [ "$LAN" = 1 ] && host=(--host)
  (cd "$CLIENT" && VITE_DEV_API="http://localhost:$PORT" exec npx vite --port "$WEB_PORT" --strictPort ${host[@]+"${host[@]}"}) & PIDS+=($!)
  URL="http://localhost:$WEB_PORT" SHOWN_PORT=$WEB_PORT
else
  (cd "$SERVER" && STATIC_DIR="$CLIENT/dist" NODE_ENV=production exec node src/index.js) & PIDS+=($!)
  URL="http://localhost:$PORT" SHOWN_PORT=$PORT
fi

step "Starting…"
ready=0
for _ in $(seq 120); do
  for p in "${PIDS[@]}"; do kill -0 "$p" 2>/dev/null || die "The server stopped while starting. See the error above."; done
  if curl -fs -o /dev/null "http://127.0.0.1:$PORT/api/health" && { [ "$DEV" = 0 ] || curl -fs -o /dev/null "$URL"; }; then ready=1; break; fi
  sleep 0.5
done
[ "$ready" = 1 ] || die "The server didn't start within a minute. See the messages above."

printf '\n  %sReady →%s %s%s%s\n' "$G$B" "$N" "$B" "$URL" "$N"
if [ "$LAN" = 1 ]; then
  ip="$( (hostname -I 2>/dev/null || ipconfig getifaddr en0 2>/dev/null || true) | awk '{print $1}')"
  [ -n "$ip" ] && printf '  %sOn your Wi-Fi: http://%s:%s%s\n' "$D" "$ip" "$SHOWN_PORT" "$N"
fi
printf '  %sPress Ctrl+C to stop.%s\n\n' "$D" "$N"

if [ "$BROWSER" = 1 ]; then
  if command -v xdg-open >/dev/null; then xdg-open "$URL" >/dev/null 2>&1 || true
  elif command -v open >/dev/null; then open "$URL" || true
  elif command -v wslview >/dev/null; then wslview "$URL" || true
  fi
fi

# Stay up until a process exits (or Ctrl+C).
while :; do
  for p in "${PIDS[@]}"; do kill -0 "$p" 2>/dev/null || { warn "A process exited. Stopping."; exit 1; }; done
  sleep 1
done
