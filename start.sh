#!/usr/bin/env bash
# LFE Mindlink one-shot launcher: starts the engine + interface immediately.
#
#   ./start.sh                  # serve ./vault on port 7440, open the UI
#   ./start.sh /path/to/vault   # use a different vault
#   PORT=8000 ./start.sh        # different port
#
# This runs the browser-dev mode (no Rust/Tauri needed). For the desktop app
# use `npm run tauri:dev` instead — see README.
set -euo pipefail
cd "$(dirname "$0")"

VAULT="${1:-./vault}"
PORT="${PORT:-7440}"
URL="http://127.0.0.1:${PORT}"

# First run: install dependencies.
if [ ! -d node_modules ]; then
  echo "Installing dependencies (first run)…"
  npm install
fi

# Warn (don't die) if no AI key is configured — the UI still works for
# browsing the graph; add/edit requests will fail until a provider is set.
if [ ! -f .env ] && [ -z "${ANTHROPIC_API_KEY:-}" ] && [ -z "${MINDLINK_PROVIDER:-}" ] && [ -z "${VAULTMIND_PROVIDER:-}" ]; then
  echo "NOTE: no .env found — copy .env.example to .env and add ANTHROPIC_API_KEY"
  echo "      (or run with MINDLINK_PROVIDER=ollama / =mock)."
fi

# Make sure the index exists, then serve.
node engine/src/cli.js init "$VAULT"
node engine/src/cli.js serve "$VAULT" -p "$PORT" &
ENGINE_PID=$!
trap 'kill "$ENGINE_PID" 2>/dev/null' EXIT INT TERM

# Wait until the engine answers, then open the interface.
for _ in $(seq 1 40); do
  if curl -sf -m 1 "$URL/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.25
done

echo "LFE Mindlink running at $URL  (Ctrl+C to stop)"
if grep -qi microsoft /proc/version 2>/dev/null && command -v explorer.exe >/dev/null; then
  explorer.exe "$URL" || true            # WSL: open in the Windows browser
elif command -v xdg-open >/dev/null; then
  xdg-open "$URL" >/dev/null 2>&1 || true
elif command -v open >/dev/null; then
  open "$URL" || true                    # macOS
fi

wait "$ENGINE_PID"
