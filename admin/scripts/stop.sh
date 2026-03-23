#!/bin/zsh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RUNDIR="$ROOT/admin/run"
BACKEND_SESSION="forgeflow-admin-backend"
FRONTEND_SESSION="forgeflow-admin-frontend"

if tmux has-session -t "$BACKEND_SESSION" 2>/dev/null; then
  tmux kill-session -t "$BACKEND_SESSION"
  echo "stopped backend session=$BACKEND_SESSION"
else
  echo "backend not running"
fi

if tmux has-session -t "$FRONTEND_SESSION" 2>/dev/null; then
  tmux kill-session -t "$FRONTEND_SESSION"
  echo "stopped frontend session=$FRONTEND_SESSION"
else
  echo "frontend not running"
fi

rm -f "$RUNDIR/backend.pid" "$RUNDIR/frontend.pid"
