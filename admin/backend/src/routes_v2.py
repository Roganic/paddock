"""
ForgeFlow V2 API Routes — Objectives, Sessions, Flow Control.

These routes use the shared forgeflow.db module and add new V2 concepts
while keeping existing V1/V2 agent/worker/loop APIs intact.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query

# Add forgeflow package to path
sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from forgeflow.db import ForgeFlowDB
from forgeflow.config import DB_PATH

router = APIRouter(prefix="/api/v2", tags=["v2"])

# Shared DB instance
from typing import Optional
_db: Optional[ForgeFlowDB] = None


def get_db() -> ForgeFlowDB:
    global _db
    if _db is None:
        _db = ForgeFlowDB(DB_PATH)
        _db.initialize()
    return _db


# ==================== Projects ====================

@router.get("/projects")
async def list_projects() -> dict[str, Any]:
    db = get_db()
    return {"projects": db.list_all_projects()}


@router.post("/projects")
async def create_project(payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    required = ["id", "name", "repo_root", "worktrees_root"]
    for field in required:
        if not payload.get(field):
            raise HTTPException(status_code=400, detail=f"{field} is required")
    db.upsert_project(payload)
    return {"ok": True, "project": db.get_project(payload["id"])}


@router.put("/projects/{project_id}")
async def update_project(project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    payload["id"] = project_id
    db.upsert_project(payload)
    return {"ok": True, "project": db.get_project(project_id)}


@router.delete("/projects/{project_id}")
async def delete_project(project_id: str) -> dict[str, Any]:
    db = get_db()
    if not db.delete_project(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    return {"ok": True}


# ==================== Goals / Milestones / Phases ====================

@router.get("/projects/{project_id}/goals")
async def get_goals(project_id: str) -> dict[str, Any]:
    db = get_db()
    goal = db.get_active_goal(project_id)
    milestone = db.get_active_milestone(project_id)
    phase = db.get_active_phase(project_id)
    return {
        "goal": goal,
        "milestone": milestone,
        "phase": phase,
        "all_goals": db.list_goals(project_id),
        "all_milestones": db.list_milestones(project_id),
        "all_phases": db.list_phases(project_id),
    }


@router.put("/projects/{project_id}/goals")
async def update_goals(project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    if payload.get("goal"):
        g = payload["goal"]
        g["project_id"] = project_id
        db.upsert_goal(g)
    if payload.get("milestone"):
        m = payload["milestone"]
        m["project_id"] = project_id
        db.upsert_milestone(m)
    if payload.get("phase"):
        p = payload["phase"]
        p["project_id"] = project_id
        db.upsert_phase(p)
    return {"ok": True}


# ==================== Objectives ====================

JSON_OBJECTIVE_FIELDS = ("acceptance_criteria", "path_scope", "depends_on", "context_refs", "session_budget")

def _parse_objective_json_fields(obj: dict[str, Any]) -> None:
    for field in JSON_OBJECTIVE_FIELDS:
        if obj.get(field) and isinstance(obj[field], str):
            try:
                obj[field] = json.loads(obj[field])
            except (json.JSONDecodeError, TypeError):
                pass

@router.get("/projects/{project_id}/objectives")
async def list_objectives(
    project_id: str,
    status: str = Query(default=None, description="Comma-separated status filter"),
) -> dict[str, Any]:
    db = get_db()
    status_list = status.split(",") if status else None
    objectives = db.list_objectives(project_id, status=status_list)

    # Parse JSON fields for API response
    for obj in objectives:
        _parse_objective_json_fields(obj)

    # Compute summary counts
    all_objs = db.list_objectives(project_id)
    summary = {}
    for o in all_objs:
        s = o.get("status", "unknown")
        summary[s] = summary.get(s, 0) + 1

    return {"objectives": objectives, "summary": summary}


@router.post("/projects/{project_id}/objectives")
async def create_objective(project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    if not payload.get("id"):
        raise HTTPException(status_code=400, detail="id is required")
    if not payload.get("title"):
        raise HTTPException(status_code=400, detail="title is required")

    payload["project_id"] = project_id
    payload.setdefault("description", "")
    payload.setdefault("acceptance_criteria", [])

    if db.get_objective(payload["id"]):
        raise HTTPException(status_code=409, detail=f"Objective {payload['id']} already exists")

    db.create_objective(payload)
    return {"ok": True, "objective": db.get_objective(payload["id"])}


@router.put("/objectives/{objective_id}")
async def update_objective(objective_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    if not db.get_objective(objective_id):
        raise HTTPException(status_code=404, detail="Objective not found")
    db.update_objective(objective_id, payload)
    return {"ok": True, "objective": db.get_objective(objective_id)}


@router.delete("/objectives/{objective_id}")
async def delete_objective(objective_id: str) -> dict[str, Any]:
    db = get_db()
    if not db.delete_objective(objective_id):
        raise HTTPException(status_code=404, detail="Objective not found")
    return {"ok": True}


# ==================== Sessions ====================

@router.get("/projects/{project_id}/sessions")
async def list_sessions(
    project_id: str,
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    db = get_db()
    sessions = db.list_sessions(project_id, limit=limit)
    active = db.get_active_sessions(project_id)

    for s in sessions:
        if s.get("budget") and isinstance(s["budget"], str):
            try:
                s["budget"] = json.loads(s["budget"])
            except (json.JSONDecodeError, TypeError):
                pass

    return {
        "sessions": sessions,
        "active_count": len(active),
    }


@router.get("/sessions/{session_id}")
async def get_session(session_id: int) -> dict[str, Any]:
    db = get_db()
    session = db.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    checkpoints = db.list_checkpoints(session_id)
    for cp in checkpoints:
        if cp.get("files_changed") and isinstance(cp["files_changed"], str):
            try:
                cp["files_changed"] = json.loads(cp["files_changed"])
            except (json.JSONDecodeError, TypeError):
                pass

    if session.get("budget") and isinstance(session["budget"], str):
        try:
            session["budget"] = json.loads(session["budget"])
        except (json.JSONDecodeError, TypeError):
            pass

    return {"session": session, "checkpoints": checkpoints}


@router.get("/sessions/{session_id}/log")
async def get_session_log(
    session_id: int,
    tail: int = Query(default=200, description="Number of lines from end"),
) -> dict[str, Any]:
    db = get_db()
    session = db.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    log_file = session.get("log_file")
    if not log_file or not Path(log_file).exists():
        return {"log": "", "lines": 0}

    lines = Path(log_file).read_text(encoding="utf-8", errors="replace").splitlines()
    tail_lines = lines[-tail:] if len(lines) > tail else lines
    return {"log": "\n".join(tail_lines), "lines": len(lines)}


@router.post("/sessions/{session_id}/cancel")
async def cancel_session(session_id: int) -> dict[str, Any]:
    db = get_db()
    session = db.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if session["status"] != "running":
        raise HTTPException(status_code=400, detail="Session is not running")

    import os
    pid = session.get("pid")
    if pid:
        try:
            os.kill(int(pid), 15)  # SIGTERM
        except (ProcessLookupError, PermissionError):
            pass

    from datetime import datetime, timezone
    db.update_session(session_id, {
        "status": "cancelled",
        "finished_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
    })
    return {"ok": True}


# ==================== Flow Config ====================

@router.get("/projects/{project_id}/flow-config")
async def get_flow_config(project_id: str) -> dict[str, Any]:
    db = get_db()
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    defaults = json.loads(project.get("session_defaults") or "{}")
    return {
        "scope_level": defaults.get("scope_level", "medium"),
        "max_commits_per_session": defaults.get("max_commits_per_session", 5),
        "max_minutes_per_session": defaults.get("max_minutes_per_session", 30),
        "max_parallel_sessions": project.get("max_parallel_sessions", 2),
    }


@router.put("/projects/{project_id}/flow-config")
async def update_flow_config(project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    session_defaults = {
        "scope_level": payload.get("scope_level", "medium"),
        "max_commits_per_session": payload.get("max_commits_per_session", 5),
        "max_minutes_per_session": payload.get("max_minutes_per_session", 30),
    }

    update = {"id": project_id, "name": project["name"],
              "repo_root": project["repo_root"], "worktrees_root": project["worktrees_root"],
              "session_defaults": session_defaults}

    if "max_parallel_sessions" in payload:
        update["max_parallel_sessions"] = payload["max_parallel_sessions"]

    db.upsert_project(update)
    return {"ok": True}


# ==================== Events ====================

@router.get("/projects/{project_id}/events")
async def list_events(
    project_id: str,
    since: str = Query(default=None),
    type: str = Query(default=None),
    limit: int = Query(default=200, ge=1, le=1000),
) -> dict[str, Any]:
    db = get_db()
    events = db.list_events(project_id, since=since, event_type=type, limit=limit)
    for e in events:
        if e.get("payload") and isinstance(e["payload"], str):
            try:
                e["payload"] = json.loads(e["payload"])
            except (json.JSONDecodeError, TypeError):
                pass
    return {"events": events}


# ==================== Planner ====================

@router.get("/projects/{project_id}/planner-runs")
async def list_planner_runs(
    project_id: str,
    limit: int = Query(default=20, ge=1, le=100),
) -> dict[str, Any]:
    db = get_db()
    return {"runs": db.list_planner_runs(project_id, limit=limit)}


@router.post("/projects/{project_id}/planner/trigger")
async def trigger_planner(project_id: str) -> dict[str, Any]:
    """Manually trigger the planner for a project."""
    import subprocess
    db = get_db()
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    scripts_dir = Path(__file__).resolve().parents[3] / "scripts"
    planner_script = scripts_dir / "planner.py"
    if not planner_script.exists():
        raise HTTPException(status_code=500, detail="Planner script not found")

    process = subprocess.Popen(
        [sys.executable, str(planner_script), "--project", project_id],
        cwd=str(scripts_dir.parent),
    )

    from datetime import datetime, timezone
    run_id = db.create_planner_run({
        "project_id": project_id,
        "status": "running",
        "pid": process.pid,
    })

    return {"ok": True, "planner_run_id": run_id, "pid": process.pid}


# ==================== Dashboard Snapshot (V2) ====================

@router.get("/projects/{project_id}/snapshot")
async def project_snapshot(project_id: str) -> dict[str, Any]:
    """Full project state snapshot for the dashboard."""
    db = get_db()
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    goal = db.get_active_goal(project_id)
    milestone = db.get_active_milestone(project_id)
    phase = db.get_active_phase(project_id)

    all_objectives = db.list_objectives(project_id)
    for obj in all_objectives:
        _parse_objective_json_fields(obj)
    obj_summary = {}
    for o in all_objectives:
        s = o.get("status", "unknown")
        obj_summary[s] = obj_summary.get(s, 0) + 1

    active_sessions = db.get_active_sessions(project_id)
    recent_sessions = db.list_sessions(project_id, limit=10)

    defaults = json.loads(project.get("session_defaults") or "{}")

    # Pipeline state
    if active_sessions or obj_summary.get("active"):
        pipeline_state = "active"
    elif obj_summary.get("ready"):
        pipeline_state = "queued"
    elif obj_summary.get("todo"):
        pipeline_state = "waiting"
    else:
        pipeline_state = "idle"

    events = db.list_events(project_id, limit=50)
    for e in events:
        if e.get("payload") and isinstance(e["payload"], str):
            try:
                e["payload"] = json.loads(e["payload"])
            except (json.JSONDecodeError, TypeError):
                pass

    return {
        "project": {
            "id": project_id,
            "name": project.get("name", project_id),
            "repo_root": project.get("repo_root", ""),
            "worktrees_root": project.get("worktrees_root", ""),
        },
        "goal": goal,
        "milestone": milestone,
        "phase": phase,
        "flow_config": {
            "scope_level": defaults.get("scope_level", "medium"),
            "max_commits_per_session": defaults.get("max_commits_per_session", 5),
            "max_minutes_per_session": defaults.get("max_minutes_per_session", 30),
            "max_parallel_sessions": project.get("max_parallel_sessions", 2),
        },
        "objectives": {
            "summary": obj_summary,
            "items": all_objectives,
        },
        "sessions": {
            "active": active_sessions,
            "recent": recent_sessions,
        },
        "pipeline_state": pipeline_state,
        "events": events,
    }


# ==================== Agents ====================

@router.get("/agents")
async def v2_list_agents(enabled_only: bool = False) -> dict[str, Any]:
    db = get_db()
    return {"agents": db.list_agents(enabled_only=enabled_only)}


@router.post("/agents")
async def v2_create_agent(payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    agent_id = payload.get("id")
    if not agent_id:
        raise HTTPException(status_code=400, detail="Agent ID required")
    if db.get_agent(agent_id):
        raise HTTPException(status_code=400, detail=f"Agent {agent_id} already exists")
    db.upsert_agent(payload)
    return {"ok": True, "agent": db.get_agent(agent_id)}


@router.get("/agents/{agent_id}")
async def v2_get_agent(agent_id: str) -> dict[str, Any]:
    db = get_db()
    agent = db.get_agent(agent_id)
    if not agent:
        raise HTTPException(status_code=404, detail="Agent not found")
    return {"agent": agent}


@router.put("/agents/{agent_id}")
async def v2_update_agent(agent_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    existing = db.get_agent(agent_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Agent not found")
    payload["id"] = agent_id
    db.upsert_agent({**existing, **payload})
    return {"ok": True, "agent": db.get_agent(agent_id)}


@router.delete("/agents/{agent_id}")
async def v2_delete_agent(agent_id: str) -> dict[str, Any]:
    db = get_db()
    if not db.delete_agent(agent_id):
        raise HTTPException(status_code=404, detail="Agent not found")
    return {"ok": True}


@router.post("/agents/health")
async def v2_check_all_agents() -> dict[str, Any]:
    """Simple health check: verify agent CLI is callable."""
    import subprocess
    db = get_db()
    agents = db.list_agents(enabled_only=True)
    results = []
    for agent in agents:
        start = __import__("time").time()
        try:
            result = subprocess.run(
                [agent["cli_command"], "--version"],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            latency = (__import__("time").time() - start) * 1000
            status = "ok" if result.returncode == 0 else "error"
            message = result.stdout.strip()[:200] if result.stdout else result.stderr.strip()[:200]
        except Exception as e:
            latency = (__import__("time").time() - start) * 1000
            status = "error"
            message = str(e)

        db.add_health_log({
            "agent_id": agent["id"],
            "agent_name": agent["name"],
            "command": f"{agent['cli_command']} --version",
            "stdout": message if status == "ok" else "",
            "stderr": message if status != "ok" else "",
            "exit_code": 0 if status == "ok" else 1,
            "latency_ms": latency,
            "status": status,
            "error": "" if status == "ok" else message,
        })

        results.append({
            "config": agent,
            "health": {
                "status": status,
                "message": message,
                "latency_ms": latency,
                "version": message,
            },
        })
    return {"agents": results}


@router.post("/agents/{agent_id}/check")
async def v2_check_agent(agent_id: str) -> dict[str, Any]:
    import subprocess
    db = get_db()
    agent = db.get_agent(agent_id)
    if not agent:
        raise HTTPException(status_code=404, detail="Agent not found")

    try:
        result = subprocess.run(
            [agent["cli_command"], "--version"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        status = "ok" if result.returncode == 0 else "error"
        message = result.stdout.strip()[:200] if result.stdout else result.stderr.strip()[:200]
    except Exception as e:
        status = "error"
        message = str(e)

    return {
        "ok": True,
        "result": {
            "agent_id": agent_id,
            "agent_name": agent["name"],
            "status": status,
            "message": message,
        },
    }


@router.get("/agents/health-logs")
async def v2_list_health_logs(
    agent_id: str = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    db = get_db()
    return {"logs": db.get_health_logs(agent_id=agent_id, limit=limit)}


@router.delete("/agents/health-logs")
async def v2_clear_health_logs() -> dict[str, Any]:
    db = get_db()
    db.clear_health_logs()
    return {"ok": True}


# ==================== Workers ====================

@router.get("/workers")
async def v2_list_workers() -> dict[str, Any]:
    db = get_db()
    return {"workers": db.list_workers()}


@router.post("/workers")
async def v2_create_worker(payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    worker_id = payload.get("id")
    if not worker_id:
        raise HTTPException(status_code=400, detail="Worker ID required")
    if db.get_worker(worker_id):
        raise HTTPException(status_code=400, detail=f"Worker {worker_id} already exists")
    db.upsert_worker(payload)
    return {"ok": True, "worker": db.get_worker(worker_id)}


@router.put("/workers/{worker_id}")
async def v2_update_worker(worker_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    existing = db.get_worker(worker_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Worker not found")
    payload["id"] = worker_id
    db.upsert_worker({**existing, **payload})
    return {"ok": True, "worker": db.get_worker(worker_id)}


@router.delete("/workers/{worker_id}")
async def v2_delete_worker(worker_id: str) -> dict[str, Any]:
    db = get_db()
    if not db.delete_worker(worker_id):
        raise HTTPException(status_code=404, detail="Worker not found")
    return {"ok": True}


@router.put("/workers/{worker_id}/strategy")
async def v2_update_worker_strategy(worker_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    worker = db.get_worker(worker_id)
    if not worker:
        raise HTTPException(status_code=404, detail="Worker not found")

    strategy = {
        "mode": payload.get("mode", "fixed"),
        "fixed_agent": payload.get("fixed_agent", ""),
        "agent_priority": payload.get("agent_priority", []),
        "content_rules": payload.get("content_rules", []),
    }
    worker["strategy"] = strategy
    db.upsert_worker(worker)
    return {"ok": True, "worker": db.get_worker(worker_id)}


# ==================== Loop Stages ====================

@router.get("/loop")
async def v2_list_loop_stages() -> dict[str, Any]:
    db = get_db()
    return {"stages": db.load_loop_stages()}


@router.put("/loop/stages/{stage_id}")
async def v2_update_loop_stage(stage_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    stage = {
        "id": stage_id,
        "name": payload.get("name", ""),
        "description": payload.get("description", ""),
        "worker_id": payload.get("worker_id", ""),
        "enabled": payload.get("enabled", True),
        "sort_order": payload.get("sort_order", 0),
        "config": payload.get("config", {}),
    }
    db.save_loop_stage(stage)
    return {"ok": True, "stage": stage}


@router.post("/loop/stages")
async def v2_add_loop_stage(payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    import uuid
    stage = {
        "id": payload.get("id", str(uuid.uuid4())),
        "name": payload.get("name", ""),
        "description": payload.get("description", ""),
        "worker_id": payload.get("worker_id", ""),
        "enabled": payload.get("enabled", True),
        "sort_order": payload.get("sort_order", 999),
        "config": payload.get("config", {}),
    }
    db.save_loop_stage(stage)
    return {"ok": True, "stage": stage}


@router.delete("/loop/stages/{stage_id}")
async def v2_delete_loop_stage(stage_id: str) -> dict[str, Any]:
    db = get_db()
    if not db.delete_loop_stage(stage_id):
        raise HTTPException(status_code=404, detail="Stage not found")
    return {"ok": True}


@router.post("/loop/stages/reorder")
async def v2_reorder_loop_stages(payload: dict[str, Any]) -> dict[str, Any]:
    db = get_db()
    db.reorder_loop_stages(payload.get("stage_ids", []))
    return {"ok": True, "stages": db.load_loop_stages()}


@router.post("/loop/stages/{stage_id}/toggle")
async def v2_toggle_loop_stage(stage_id: str, payload: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    db = get_db()
    stages = db.load_loop_stages()
    stage = next((s for s in stages if s["id"] == stage_id), None)
    if not stage:
        raise HTTPException(status_code=404, detail="Stage not found")
    enabled = payload.get("enabled") if payload else None
    if enabled is None:
        enabled = not stage.get("enabled", True)
    stage["enabled"] = enabled
    db.save_loop_stage(stage)
    return {"ok": True, "stage": stage}
