from __future__ import annotations

import json
import os
import signal
import subprocess
from pathlib import Path
from typing import Any

import yaml
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware


ROOT = Path(__file__).resolve().parents[3]
PROJECTS_DIR = ROOT / "projects"
RUNTIME_DIR = ROOT / "runtime" / "projects"
DEFAULT_PROJECT = os.environ.get("FORGEFLOW_PROJECT", "huanjie-2")

app = FastAPI(title="ForgeFlow Admin", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5174", "http://127.0.0.1:5174", "http://127.0.0.1:4174"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _read_yaml(path: Path) -> Any:
    if not path.exists():
        return None
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def _read_json(path: Path) -> Any:
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    rows: list[dict[str, Any]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            rows.append({"type": "parse_error", "raw": line})
    return rows


def _pid_alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _project_config(project: str) -> dict[str, Any]:
    return _read_yaml(PROJECTS_DIR / f"{project}.yaml") or {}


def _project_meta(project: str) -> dict[str, Any]:
    config = _project_config(project)
    meta_path = config.get("project_meta_path")
    if not meta_path:
        return {}
    return _read_yaml(Path(meta_path)) or {}


def _project_meta_path(project: str) -> Path | None:
    config = _project_config(project)
    meta_path = config.get("project_meta_path")
    if not meta_path:
        return None
    return Path(meta_path)


def _write_yaml(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")


def _runtime_root(project: str) -> Path:
    config = _project_config(project)
    return Path(config.get("runtime_root", RUNTIME_DIR / project)).resolve()


def _repo_root(project: str) -> Path:
    config = _project_config(project)
    return Path(config["repo_root"]).resolve()


def _git_status(project: str) -> list[str]:
    repo = _repo_root(project)
    result = subprocess.run(["git", "status", "--short"], cwd=str(repo), capture_output=True, text=True, check=False)
    return [line for line in result.stdout.splitlines() if line.strip()]


def _git_worktrees(project: str) -> list[dict[str, str]]:
    repo = _repo_root(project)
    result = subprocess.run(["git", "worktree", "list", "--porcelain"], cwd=str(repo), capture_output=True, text=True, check=False)
    rows: list[dict[str, str]] = []
    current: dict[str, str] = {}
    for line in result.stdout.splitlines():
        if not line.strip():
            if current:
                rows.append(current)
                current = {}
            continue
        key, _, value = line.partition(" ")
        if key == "worktree":
            current["path"] = value
        elif key == "branch":
            current["branch"] = value.replace("refs/heads/", "")
        elif key == "HEAD":
            current["head"] = value
    if current:
        rows.append(current)
    return rows


def _status_counts(tasks: list[dict[str, Any]]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for task in tasks:
        status = task.get("status", "unknown")
        counts[status] = counts.get(status, 0) + 1
    return counts


def _parallelism(tasks: list[dict[str, Any]]) -> dict[str, int]:
    in_progress = [task for task in tasks if task.get("status") == "in_progress"]
    ready = [task for task in tasks if task.get("status") == "ready"]
    blocked = [task for task in tasks if task.get("status") == "blocked"]
    review = [task for task in tasks if task.get("status") == "review"]
    return {
        "in_progress": len(in_progress),
        "ready": len(ready),
        "blocked": len(blocked),
        "review": len(review),
        "mode_score": len(in_progress) + len(ready),
    }


def _pipeline_state(tasks: list[dict[str, Any]], coordinator: dict[str, Any] | None) -> str:
    counts = _status_counts(tasks)
    if counts.get("in_progress") or counts.get("review") or counts.get("ready"):
        return "active"
    if counts.get("todo"):
        return "queued"
    if coordinator and coordinator.get("status") == "blocked":
        return "graph_exhausted"
    return "idle"


def _goal_management(project: str) -> dict[str, Any]:
    meta = _project_meta(project)
    goal_management = meta.get("goal_management") or {}
    if goal_management:
        return goal_management
    return {
        "goal": {"title": "", "description": ""},
        "current_milestone_id": "",
        "current_phase_id": "",
        "milestones": [],
        "phases": [],
        "success_criteria": [],
    }
@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/projects")
async def projects() -> dict[str, Any]:
    items = []
    for path in sorted(PROJECTS_DIR.glob("*.yaml")):
        config = _read_yaml(path) or {}
        items.append({"slug": path.stem, "name": config.get("name", path.stem), "repo_root": config.get("repo_root", "")})
    return {"default_project": DEFAULT_PROJECT, "projects": items}


@app.post("/goal-management")
async def save_goal_management(payload: dict[str, Any]) -> dict[str, Any]:
    project = payload.get("project") or DEFAULT_PROJECT
    goal_management = payload.get("goal_management")
    if not isinstance(goal_management, dict):
        raise HTTPException(status_code=400, detail="goal_management must be an object")
    meta_path = _project_meta_path(project)
    if meta_path is None:
        raise HTTPException(status_code=400, detail="project has no project_meta_path")
    meta = _project_meta(project)
    meta["goal_management"] = goal_management
    if "goal_management_markdown" in meta:
        meta.pop("goal_management_markdown", None)
    _write_yaml(meta_path, meta)
    return {"ok": True, "project": project}


@app.get("/snapshot")
async def snapshot(project: str = Query(default=DEFAULT_PROJECT)) -> dict[str, Any]:
    runtime = _runtime_root(project)
    config = _project_config(project)
    meta = _project_meta(project)
    tasks_doc = _read_yaml(runtime / "tasks.yaml") or {"tasks": []}
    tasks = tasks_doc.get("tasks", [])
    task_map = {task.get("id"): task for task in tasks}

    runs = []
    for path in sorted((runtime / "runs").glob("*.json")):
        if path.name == "_coordinator.json":
            continue
        payload = _read_json(path)
        if not payload:
            continue
        task = task_map.get(payload.get("task_id"))
        task_status = task.get("status") if task else None
        run_status = payload.get("status")
        if task_status == "merged" and run_status != "in_progress":
            continue
        if task_status in {"blocked", "todo", "ready"} and run_status == "review":
            continue
        runs.append(payload)

    plans = []
    for path in sorted((runtime / "plans").glob("*.yaml")):
        plans.append({"name": path.name, "mtime": path.stat().st_mtime, "path": str(path)})

    dispatches = []
    for path in sorted((runtime / "dispatch").glob("*.md")):
        dispatches.append({"name": path.name, "mtime": path.stat().st_mtime, "path": str(path)})

    coordinator = _read_json(runtime / "runs" / "_coordinator.json")
    if coordinator and coordinator.get("status") == "in_progress" and not _pid_alive(coordinator.get("pid")):
        coordinator = {
            **coordinator,
            "status": "stale",
            "error": "Coordinator process is no longer running and no applied plan is visible.",
        }

    pipeline_state = _pipeline_state(tasks, coordinator)

    goal_management = _goal_management(project)
    current_milestone_id = goal_management.get("current_milestone_id", "")
    current_phase_id = goal_management.get("current_phase_id", "")
    milestones = goal_management.get("milestones", [])
    phases = goal_management.get("phases", [])
    current_milestone = next((item for item in milestones if item.get("id") == current_milestone_id), None)
    current_phase = next((item for item in phases if item.get("id") == current_phase_id), None)

    return {
        "project": {
            "slug": project,
            "name": config.get("name", project),
            "repo_root": config.get("repo_root", ""),
            "runtime_root": str(runtime),
            "big_goal": goal_management.get("goal", {}).get("title", ""),
            "small_goal": current_milestone.get("title", "") if current_milestone else "",
            "current_goal": current_phase.get("title", "") if current_phase else "",
            "current_phase": current_phase.get("title", "") if current_phase else "",
            "phase_outcome": current_phase.get("description", "") if current_phase else "",
            "current_gap": meta.get("current_gap", ""),
            "milestones": [item.get("title", "") for item in milestones],
            "success_criteria": goal_management.get("success_criteria", []),
        },
        "goal_management": goal_management,
        "tasks": tasks,
        "status_counts": _status_counts(tasks),
        "parallelism": _parallelism(tasks),
        "pipeline_state": pipeline_state,
        "runs": runs,
        "events": _read_jsonl(runtime / "runs" / "events.jsonl")[-200:],
        "dispatches": dispatches,
        "plans": plans,
        "coordinator": coordinator,
        "git_status": _git_status(project),
        "worktrees": _git_worktrees(project),
        "board_markdown": (runtime / "board.md").read_text(encoding="utf-8") if (runtime / "board.md").exists() else "",
        "reviews_markdown": (runtime / "reviews.md").read_text(encoding="utf-8") if (runtime / "reviews.md").exists() else "",
    }
