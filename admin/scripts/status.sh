#!/bin/zsh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RUNDIR="$ROOT/admin/run"
BACKEND_SESSION="forgeflow-admin-backend"
FRONTEND_SESSION="forgeflow-admin-frontend"

if tmux has-session -t "$BACKEND_SESSION" 2>/dev/null; then
  echo "backend: running session=$BACKEND_SESSION log=$RUNDIR/backend.log"
else
  echo "backend: stopped"
fi

if tmux has-session -t "$FRONTEND_SESSION" 2>/dev/null; then
  echo "frontend: running session=$FRONTEND_SESSION log=$RUNDIR/frontend.log"
else
  echo "frontend: stopped"
fi
