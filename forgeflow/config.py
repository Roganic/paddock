"""ForgeFlow configuration management."""
from __future__ import annotations

import os
from pathlib import Path


def _detect_root() -> Path:
    """Detect ForgeFlow root directory."""
    env = os.environ.get("FORGEFLOW_ROOT")
    if env:
        return Path(env).resolve()
    # Walk up from this file: forgeflow/config.py -> ForgeFlow/
    return Path(__file__).resolve().parent.parent


FORGEFLOW_ROOT = _detect_root()
DB_PATH = FORGEFLOW_ROOT / os.environ.get("FORGEFLOW_DB", "runtime/forgeflow.db")
TEMPLATES_DIR = FORGEFLOW_ROOT / "templates"
RUNTIME_DIR = FORGEFLOW_ROOT / "runtime"
PROJECTS_DIR = FORGEFLOW_ROOT / "projects"
SCRIPTS_DIR = FORGEFLOW_ROOT / "scripts"

# Supervisor defaults
DEFAULT_POLL_SECONDS = int(os.environ.get("FORGEFLOW_POLL_SECONDS", "20"))
DEFAULT_PLANNER_COOLDOWN = int(os.environ.get("FORGEFLOW_PLANNER_COOLDOWN", "300"))
DEFAULT_DURATION_MINUTES = 60
DEFAULT_MAX_PARALLEL = 2

# Logging
LOG_LEVEL = os.environ.get("FORGEFLOW_LOG_LEVEL", "INFO")

# Proxy env for agent CLI calls
DEFAULT_PROXY_ENV = {
    "HTTP_PROXY": "http://127.0.0.1:7897",
    "HTTPS_PROXY": "http://127.0.0.1:7897",
    "ALL_PROXY": "http://127.0.0.1:7897",
    "NO_PROXY": "localhost,127.0.0.1,::1",
    "NODE_OPTIONS": "--use-env-proxy",
}


def resolve_project_path(relative_path: str) -> Path:
    """Resolve a path relative to FORGEFLOW_ROOT."""
    p = Path(relative_path)
    if p.is_absolute():
        return p
    return (FORGEFLOW_ROOT / p).resolve()


def ensure_runtime_dirs(project_id: str | None = None) -> None:
    """Ensure runtime directories exist."""
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    if project_id:
        logs_dir = RUNTIME_DIR / "projects" / project_id / "logs"
        logs_dir.mkdir(parents=True, exist_ok=True)


def build_agent_env() -> dict[str, str]:
    """Build environment dict for agent subprocess calls."""
    env = os.environ.copy()
    for key, value in DEFAULT_PROXY_ENV.items():
        env.setdefault(key, value)
        env.setdefault(key.lower(), value)
    return env
