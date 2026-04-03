#!/bin/zsh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RUNDIR="$ROOT/admin/run"
BACKEND_DIR="$ROOT/admin/backend"
FRONTEND_DIR="$ROOT/admin/frontend"
BACKEND_SESSION="paddock-admin-backend"
FRONTEND_SESSION="paddock-admin-frontend"

mkdir -p "$RUNDIR"

# Proxy: set PADDOCK_PROXY to enable, e.g. export PADDOCK_PROXY=http://127.0.0.1:7897
if [ -n "${PADDOCK_PROXY:-}" ]; then
  export HTTP_PROXY="$PADDOCK_PROXY"
  export HTTPS_PROXY="$PADDOCK_PROXY"
  export ALL_PROXY="$PADDOCK_PROXY"
  export NO_PROXY="${PADDOCK_NO_PROXY:-localhost,127.0.0.1,::1}"
  export NODE_OPTIONS="${NODE_OPTIONS:---use-env-proxy}"
fi

if [ -z "${PADDOCK_PROJECT:-}" ]; then
  echo "Error: PADDOCK_PROJECT is not set. Example: export PADDOCK_PROJECT=my-project" >&2
  exit 1
fi
export PADDOCK_ROOT="$ROOT"

if [ ! -d "$BACKEND_DIR/.venv" ]; then
  python3 -m venv "$BACKEND_DIR/.venv"
fi

"$BACKEND_DIR/.venv/bin/pip" install "${BACKEND_DIR}[dev]" >/dev/null

if [ ! -f "$FRONTEND_DIR/package-lock.json" ] || [ ! -d "$FRONTEND_DIR/node_modules" ]; then
  (cd "$FRONTEND_DIR" && npm install >/dev/null)
fi

(cd "$FRONTEND_DIR" && npm run build >/dev/null)

if tmux has-session -t "$BACKEND_SESSION" 2>/dev/null; then
  echo "backend already running session=$BACKEND_SESSION"
else
  tmux new-session -d -s "$BACKEND_SESSION" "/bin/zsh -lc 'cd \"$BACKEND_DIR\" && export PADDOCK_ROOT=\"$ROOT\" PADDOCK_PROJECT=\"$PADDOCK_PROJECT\" && exec \"$BACKEND_DIR/.venv/bin/python\" -m uvicorn src.main:app --host 127.0.0.1 --port 8100 >> \"$RUNDIR/backend.log\" 2>&1'"
  echo "$BACKEND_SESSION" >"$RUNDIR/backend.pid"
  echo "started backend session=$BACKEND_SESSION"
fi

if tmux has-session -t "$FRONTEND_SESSION" 2>/dev/null; then
  echo "frontend already running session=$FRONTEND_SESSION"
else
  tmux new-session -d -s "$FRONTEND_SESSION" "/bin/zsh -lc 'cd \"$FRONTEND_DIR\" && export PADDOCK_PROJECT=\"$PADDOCK_PROJECT\" && exec ./node_modules/.bin/vite preview --host 127.0.0.1 --port 4174 --strictPort >> \"$RUNDIR/frontend.log\" 2>&1'"
  echo "$FRONTEND_SESSION" >"$RUNDIR/frontend.pid"
  echo "started frontend session=$FRONTEND_SESSION"
fi

echo "dashboard: http://127.0.0.1:4174"
echo "api: http://127.0.0.1:8100"
