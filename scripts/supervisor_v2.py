#!/usr/bin/env python3
"""
ForgeFlow Supervisor V2 — Objective/Session-based orchestration.

Main control loop that drives the entire ForgeFlow pipeline:
1. Harvest finished sessions
2. Review checkpoints
3. Merge completed objectives
4. Unlock ready objectives
5. Trigger planner if needed
6. Apply planner output
7. Dispatch new sessions
"""
from __future__ import annotations

import argparse
import json
import logging
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from forgeflow.config import (
    DEFAULT_DURATION_MINUTES,
    DEFAULT_MAX_PARALLEL,
    DEFAULT_PLANNER_COOLDOWN,
    DEFAULT_POLL_SECONDS,
    FORGEFLOW_ROOT,
    LOG_LEVEL,
    build_agent_env,
    ensure_runtime_dirs,
    resolve_project_path,
)
from forgeflow.db import ForgeFlowDB
from forgeflow.utils import (
    all_files_in_scope,
    branch_has_diff,
    cleanup_worktree,
    ensure_worktree,
    get_branch_changed_files,
    get_commits_since_main,
    git_merge_no_ff,
    is_worktree_clean,
    matches_any_pattern,
    parse_session_summary,
    path_conflict,
    pid_alive,
    render_agent_command,
    terminate_process,
)

logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("supervisor")


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _parse_iso(value: str | None) -> float | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def _json_loads(s: str | None) -> list | dict | None:
    if not s:
        return None
    return json.loads(s)


# ============================================================
# Phase 1: Harvest finished sessions
# ============================================================

def harvest_finished_sessions(db: ForgeFlowDB, project: dict) -> list[int]:
    """Check running sessions, harvest those whose process has ended."""
    harvested: list[int] = []
    for session in db.get_active_sessions(project["id"]):
        pid = session.get("pid")
        if not pid:
            continue

        if pid_alive(int(pid)):
            # Still running — check budget timeout
            _check_session_timeout(db, session)
            continue

        # Process ended — harvest
        objective = db.get_objective(session["objective_id"])
        if not objective:
            continue

        worktree_path = Path(objective["worktree"]) if objective.get("worktree") else None

        # Scan new commits
        checkpoint_count = 0
        if worktree_path and worktree_path.exists():
            commits = get_commits_since_main(worktree_path)
            for commit in commits:
                # Check if checkpoint already recorded
                existing = db.list_checkpoints(session["id"])
                if any(cp["commit_hash"] == commit["hash"] for cp in existing):
                    continue
                db.add_checkpoint({
                    "session_id": session["id"],
                    "objective_id": session["objective_id"],
                    "commit_hash": commit["hash"],
                    "commit_message": commit["message"],
                    "files_changed": commit.get("files", []),
                })
                checkpoint_count += 1

        # Parse session summary from log
        outcome = None
        if session.get("log_file"):
            summary = parse_session_summary(session["log_file"])
            if summary:
                outcome = json.dumps(summary, ensure_ascii=False)

        total_checkpoints = len(db.list_checkpoints(session["id"]))
        db.update_session(session["id"], {
            "status": "completed",
            "finished_at": _now(),
            "outcome": outcome,
            "checkpoint_count": total_checkpoints,
        })

        db.emit_event(project["id"], "session_completed", {
            "session_id": session["id"],
            "objective_id": session["objective_id"],
            "checkpoint_count": total_checkpoints,
        })

        log.info("Session %d completed (objective=%s, checkpoints=%d)",
                 session["id"], session["objective_id"], total_checkpoints)
        harvested.append(session["id"])

    return harvested


def _check_session_timeout(db: ForgeFlowDB, session: dict) -> None:
    """Terminate session if it exceeds budget max_minutes."""
    budget = _json_loads(session.get("budget"))
    if not budget or not budget.get("max_minutes"):
        return

    started = _parse_iso(session.get("started_at"))
    if not started:
        return

    elapsed_minutes = (time.time() - started) / 60
    if elapsed_minutes > budget["max_minutes"]:
        pid = session.get("pid")
        if pid and pid_alive(int(pid)):
            log.warning("Session %d exceeded budget (%d min), terminating PID %d",
                        session["id"], budget["max_minutes"], pid)
            terminate_process(int(pid), timeout=30)
            db.update_session(session["id"], {
                "status": "timeout",
                "finished_at": _now(),
                "error_message": f"Exceeded budget of {budget['max_minutes']} minutes",
            })
            db.emit_event(session["project_id"], "session_timeout", {
                "session_id": session["id"],
                "objective_id": session["objective_id"],
            })


# ============================================================
# Phase 2: Review checkpoints
# ============================================================

def process_checkpoint_reviews(db: ForgeFlowDB, project: dict) -> None:
    """Auto-review checkpoints of completed sessions."""
    integrator_only = _json_loads(project.get("integrator_only_patterns")) or []

    for session in db.get_sessions_by_status(project["id"], "completed"):
        objective = db.get_objective(session["objective_id"])
        if not objective or objective["status"] not in ("active", "done"):
            continue

        checkpoints = db.list_checkpoints(session["id"])
        if not checkpoints:
            # No commits — mark objective as failed
            if objective["status"] == "active":
                db.update_objective(objective["id"], {"status": "failed"})
                db.emit_event(project["id"], "objective_failed", {
                    "objective_id": objective["id"],
                    "reason": "no_checkpoints",
                })
                log.warning("Objective %s failed: no checkpoints", objective["id"])
            continue

        scope = _json_loads(objective.get("path_scope"))
        all_approved = True

        for cp in checkpoints:
            if cp["review_status"] != "pending":
                if cp["review_status"] != "approved":
                    all_approved = False
                continue

            files = _json_loads(cp.get("files_changed")) or []
            status, note = _auto_review_checkpoint(files, scope, integrator_only)
            db.update_checkpoint_review(cp["id"], status, note)

            if status != "approved":
                all_approved = False
                log.info("Checkpoint %s review: %s — %s", cp["commit_hash"][:8], status, note)

        if all_approved and objective["status"] == "active":
            db.update_objective(objective["id"], {"status": "done"})
            db.emit_event(project["id"], "objective_done", {
                "objective_id": objective["id"],
                "session_id": session["id"],
            })
            log.info("Objective %s marked done", objective["id"])


def _auto_review_checkpoint(files: list[str], scope: list | None,
                            integrator_only: list[str]) -> tuple[str, str]:
    """Review a single checkpoint. Returns (status, note)."""
    if not files:
        return "rejected", "Empty commit — no files changed"

    if scope:
        out_of_scope = [f for f in files if not any(__import__("fnmatch").fnmatch(f, p) for p in scope)]
        if out_of_scope:
            return "rejected", f"Files out of scope: {out_of_scope}"

    for f in files:
        if matches_any_pattern(f, integrator_only):
            return "rejected", f"Modified integrator-only file: {f}"

    return "approved", "Auto-approved"


# ============================================================
# Phase 3: Merge completed objectives
# ============================================================

def merge_completed_objectives(db: ForgeFlowDB, project: dict) -> list[str]:
    """Merge done objectives into main."""
    merged: list[str] = []
    repo_root = resolve_project_path(project["repo_root"])

    for obj in db.list_objectives(project["id"], status=["done"]):
        branch = obj.get("branch")
        if not branch:
            continue

        # Already merged check: no diff means already merged
        if not branch_has_diff(repo_root, branch):
            # Clean up worktree
            if obj.get("worktree"):
                cleanup_worktree(repo_root, obj["worktree"])
            continue

        # Safety: main worktree must be clean
        if not is_worktree_clean(repo_root):
            log.warning("Main worktree dirty, skipping merge for %s", obj["id"])
            continue

        result = git_merge_no_ff(
            repo_root, branch,
            message=f"Merge objective '{obj['title']}' [{obj['id']}]"
        )

        if result["success"]:
            db.emit_event(project["id"], "objective_merged", {
                "objective_id": obj["id"],
                "commit": result["commit_hash"],
            })
            log.info("Merged objective %s at %s", obj["id"], result["commit_hash"][:8])
            merged.append(obj["id"])

            # Clean up worktree
            if obj.get("worktree"):
                cleanup_worktree(repo_root, obj["worktree"])
        else:
            log.error("Merge failed for %s: %s", obj["id"], result.get("error", ""))
            db.emit_event(project["id"], "objective_merge_failed", {
                "objective_id": obj["id"],
                "error": result.get("error", ""),
            })

    return merged


# ============================================================
# Phase 4: Unlock ready objectives
# ============================================================

def unlock_ready_objectives(db: ForgeFlowDB, project: dict) -> list[str]:
    """Transition todo → ready when dependencies are met."""
    unlocked: list[str] = []
    for obj in db.list_objectives(project["id"], status=["todo"]):
        deps = _json_loads(obj.get("depends_on")) or []
        if not deps:
            db.update_objective(obj["id"], {"status": "ready"})
            db.emit_event(project["id"], "objective_ready", {"objective_id": obj["id"]})
            unlocked.append(obj["id"])
            continue

        all_done = True
        for dep_id in deps:
            dep = db.get_objective(dep_id)
            if not dep or dep["status"] != "done":
                all_done = False
                break

        if all_done:
            db.update_objective(obj["id"], {"status": "ready"})
            db.emit_event(project["id"], "objective_ready", {"objective_id": obj["id"]})
            unlocked.append(obj["id"])

    if unlocked:
        log.info("Unlocked objectives: %s", ", ".join(unlocked))
    return unlocked


# ============================================================
# Phase 5: Planner trigger
# ============================================================

def planner_needed(db: ForgeFlowDB, project: dict, cooldown_seconds: int) -> bool:
    """Determine if we should start the planner."""
    latest = db.get_latest_planner_run(project["id"])

    # Already running
    if latest and latest["status"] == "running":
        pid = latest.get("pid")
        if pid and pid_alive(int(pid)):
            return False
        # PID died — mark as failed
        db.update_planner_run(latest["id"], {
            "status": "failed",
            "finished_at": _now(),
            "error_message": "Process died unexpectedly",
        })

    # Cooldown
    if latest and latest.get("finished_at"):
        elapsed = time.time() - (_parse_iso(latest["finished_at"]) or 0)
        if elapsed < cooldown_seconds:
            return False

    # Supply check
    max_parallel = project.get("max_parallel_sessions", DEFAULT_MAX_PARALLEL)
    ready = db.list_objectives(project["id"], status=["ready"])
    active = db.get_active_sessions(project["id"])
    supply = len(ready) + len(active)

    return supply < max_parallel


def start_planner(db: ForgeFlowDB, project: dict) -> None:
    """Start a planner subprocess."""
    scripts_dir = Path(__file__).resolve().parent
    planner_script = scripts_dir / "planner.py"

    if not planner_script.exists():
        log.warning("Planner script not found: %s", planner_script)
        return

    log_file = str(FORGEFLOW_ROOT / "runtime" / "projects" / project["id"] / "logs" / f"planner-{int(time.time())}.log")
    Path(log_file).parent.mkdir(parents=True, exist_ok=True)

    cmd = [sys.executable, str(planner_script), "--project", project["id"]]

    with open(log_file, "w") as lf:
        process = subprocess.Popen(
            cmd, cwd=str(FORGEFLOW_ROOT),
            stdout=lf, stderr=subprocess.STDOUT,
        )

    run_id = db.create_planner_run({
        "project_id": project["id"],
        "status": "running",
        "pid": process.pid,
        "log_file": log_file,
    })

    db.emit_event(project["id"], "planner_started", {
        "planner_run_id": run_id,
        "pid": process.pid,
    })
    log.info("Planner started (pid=%d, run=%d)", process.pid, run_id)


# ============================================================
# Phase 6: Apply planner output
# ============================================================

def apply_planner_output(db: ForgeFlowDB, project: dict) -> int:
    """Apply completed planner output: create new objectives."""
    latest = db.get_latest_planner_run(project["id"])
    if not latest:
        return 0

    # Check if running planner has finished
    if latest["status"] == "running":
        pid = latest.get("pid")
        if pid and pid_alive(int(pid)):
            return 0
        # Process finished — read output
        plan_output = None
        if latest.get("log_file") and Path(latest["log_file"]).exists():
            plan_output = Path(latest["log_file"]).read_text(encoding="utf-8", errors="replace")
        db.update_planner_run(latest["id"], {
            "status": "completed",
            "finished_at": _now(),
            "plan_output": plan_output,
        })
        latest = db.get_latest_planner_run(project["id"])
        if not latest:
            return 0

    if latest["status"] != "completed" or latest.get("applied_at"):
        return 0

    plan_output = latest.get("plan_output", "")
    if not plan_output:
        db.update_planner_run(latest["id"], {"applied_at": _now()})
        return 0

    objectives = _parse_planner_objectives(plan_output)
    added = 0

    for obj_def in objectives:
        obj_id = obj_def.get("id")
        if not obj_id:
            continue
        if db.get_objective(obj_id):
            log.info("Objective %s already exists, skipping", obj_id)
            continue

        db.create_objective({
            "id": obj_id,
            "project_id": project["id"],
            "phase_id": obj_def.get("phase_id"),
            "worker_id": obj_def.get("worker_id"),
            "title": obj_def.get("title", obj_id),
            "description": obj_def.get("description", ""),
            "acceptance_criteria": obj_def.get("acceptance_criteria", []),
            "path_scope": obj_def.get("path_scope", []),
            "depends_on": obj_def.get("depends_on", []),
            "context_refs": obj_def.get("context_refs", []),
            "status": "todo",
            "priority": obj_def.get("priority", 0),
            "session_budget": obj_def.get("session_budget"),
        })
        added += 1
        log.info("Created objective: %s — %s", obj_id, obj_def.get("title", ""))

    db.update_planner_run(latest["id"], {"applied_at": _now()})
    if added:
        db.emit_event(project["id"], "plan_applied", {
            "planner_run_id": latest["id"],
            "objectives_added": added,
        })
    return added


def _parse_planner_objectives(raw_output: str) -> list[dict]:
    """Parse planner output to extract objective definitions."""
    import yaml as _yaml

    # Find YAML block in output
    # Try to find ```yaml ... ``` block first
    import re
    yaml_match = re.search(r'```ya?ml\s*\n(.*?)```', raw_output, re.DOTALL)
    if yaml_match:
        yaml_text = yaml_match.group(1)
    else:
        # Try to parse the whole output as YAML
        yaml_text = raw_output

    try:
        data = _yaml.safe_load(yaml_text)
    except Exception:
        log.error("Failed to parse planner output as YAML")
        return []

    if isinstance(data, dict):
        return data.get("objectives", [])
    return []


# ============================================================
# Phase 7: Dispatch ready objectives
# ============================================================

def dispatch_ready_objectives(db: ForgeFlowDB, project: dict, dry_run: bool = False) -> list[str]:
    """Start sessions for ready objectives."""
    max_parallel = project.get("max_parallel_sessions", DEFAULT_MAX_PARALLEL)
    active_sessions = db.get_active_sessions(project["id"])
    available_slots = max_parallel - len(active_sessions)

    if available_slots <= 0:
        return []

    ready = db.get_ready_objectives(project["id"], max_count=available_slots + 5)
    dispatched: list[str] = []

    # Collect active path scopes for conflict detection
    active_scopes: list[list[str]] = []
    for s in active_sessions:
        obj = db.get_objective(s["objective_id"])
        if obj:
            active_scopes.append(_json_loads(obj.get("path_scope")) or [])

    for obj in ready:
        if len(dispatched) >= available_slots:
            break

        obj_scope = _json_loads(obj.get("path_scope")) or []

        # Check path conflicts with active sessions and already-dispatched
        conflict = False
        for scope in active_scopes:
            if path_conflict(obj_scope, scope):
                conflict = True
                break
        if conflict:
            continue

        if dry_run:
            log.info("[DRY RUN] Would dispatch objective: %s", obj["id"])
            dispatched.append(obj["id"])
            active_scopes.append(obj_scope)
            continue

        session_id = _dispatch_one(db, project, obj)
        if session_id:
            dispatched.append(obj["id"])
            active_scopes.append(obj_scope)

    if dispatched:
        log.info("Dispatched: %s", ", ".join(dispatched))
    return dispatched


def _dispatch_one(db: ForgeFlowDB, project: dict, objective: dict) -> int | None:
    """Dispatch a single objective as a new session."""
    # Resolve paths
    repo_root = resolve_project_path(project["repo_root"])
    worktrees_root = resolve_project_path(project["worktrees_root"])

    # Select worker and agent
    worker = None
    if objective.get("worker_id"):
        worker = db.get_worker(objective["worker_id"])
    if not worker:
        workers = db.list_workers()
        worker = workers[0] if workers else None

    agent = _select_agent(db, worker)
    if not agent:
        log.error("No available agent for objective %s", objective["id"])
        return None

    # Ensure worktree
    branch, worktree_path = ensure_worktree(repo_root, worktrees_root, objective["id"])

    # Compute session budget
    budget = _compute_budget(project, objective)

    # Build prompt
    prompt = _build_session_prompt(db, project, objective, worker, budget)

    # Write prompt to temp file
    ensure_runtime_dirs(project["id"])
    prompt_file = FORGEFLOW_ROOT / "runtime" / "projects" / project["id"] / "logs" / f"prompt-{objective['id']}.md"
    prompt_file.write_text(prompt, encoding="utf-8")

    # Render command
    cmd = render_agent_command(
        agent["command_template"],
        str(prompt_file),
        str(worktree_path),
    )

    # Start process
    log_file = str(FORGEFLOW_ROOT / "runtime" / "projects" / project["id"] / "logs" / f"session-{objective['id']}.log")

    with open(log_file, "w") as lf:
        process = subprocess.Popen(
            cmd, cwd=str(worktree_path),
            stdout=lf, stderr=subprocess.STDOUT,
            env=build_agent_env(),
        )

    # Update DB
    session_id = db.create_session({
        "objective_id": objective["id"],
        "project_id": project["id"],
        "agent_id": agent["id"],
        "status": "running",
        "pid": process.pid,
        "budget": budget,
        "prompt": prompt,
        "log_file": log_file,
    })

    db.update_objective(objective["id"], {
        "status": "active",
        "branch": branch,
        "worktree": str(worktree_path),
    })

    db.emit_event(project["id"], "session_started", {
        "session_id": session_id,
        "objective_id": objective["id"],
        "agent_id": agent["id"],
        "pid": process.pid,
    })

    log.info("Started session %d for %s (agent=%s, pid=%d)",
             session_id, objective["id"], agent["id"], process.pid)
    return session_id


def _select_agent(db: ForgeFlowDB, worker: dict | None) -> dict | None:
    """Select an agent based on worker strategy."""
    if worker:
        mode = worker.get("strategy_mode", "fixed")
        if mode == "fixed" and worker.get("strategy_fixed_agent"):
            agent = db.get_agent(worker["strategy_fixed_agent"])
            if agent and agent.get("enabled"):
                return agent

        priority = _json_loads(worker.get("strategy_agent_priority")) or []
        for agent_id in priority:
            agent = db.get_agent(agent_id)
            if agent and agent.get("enabled"):
                return agent

    # Fallback: first enabled agent
    agents = db.list_agents(enabled_only=True)
    return agents[0] if agents else None


def _compute_budget(project: dict, objective: dict) -> dict:
    """Compute session budget from objective override or project defaults."""
    obj_budget = _json_loads(objective.get("session_budget"))
    if obj_budget:
        return obj_budget

    defaults = _json_loads(project.get("session_defaults")) or {}
    return {
        "max_commits": defaults.get("max_commits_per_session", 5),
        "max_minutes": defaults.get("max_minutes_per_session", 30),
    }


def _build_session_prompt(db: ForgeFlowDB, project: dict, objective: dict,
                          worker: dict | None, budget: dict) -> str:
    """Build the prompt sent to the agent for a session."""
    acceptance_criteria = _json_loads(objective.get("acceptance_criteria")) or []
    path_scope = _json_loads(objective.get("path_scope")) or []
    context_refs = _json_loads(objective.get("context_refs")) or []

    criteria_lines = "\n".join(f"- {c}" for c in acceptance_criteria) or "- (none specified)"
    scope_lines = "\n".join(f"- `{p}`" for p in path_scope) or "- (unrestricted)"
    refs_lines = "\n".join(f"- `{r}`" for r in context_refs) or "- (none)"

    # Load custom template if worker specifies one
    template_name = None
    if worker:
        role_type = worker.get("role_type", "implementer")
        template_name = f"session-{role_type}.md"

    template_path = FORGEFLOW_ROOT / "templates" / (template_name or "session-worker.md")
    if template_path.exists():
        template = template_path.read_text(encoding="utf-8")
        # Variable substitution
        template = template.replace("{objective.title}", objective["title"])
        template = template.replace("{objective.description}", objective.get("description", ""))
        template = template.replace("{acceptance_criteria_list}", criteria_lines)
        template = template.replace("{path_scope_list}", scope_lines)
        template = template.replace("{context_refs_list}", refs_lines)
        template = template.replace("{budget.max_commits}", str(budget.get("max_commits", 5)))
        template = template.replace("{budget.max_minutes}", str(budget.get("max_minutes", 30)))
        return template

    # Inline fallback prompt
    return f"""# 工作会话

你正在一个 ForgeFlow 工作会话中。你的任务是自主完成以下目标。

## 目标

**{objective["title"]}**

{objective.get("description", "")}

## 验收标准

{criteria_lines}

## 工作范围

你只能修改以下路径内的文件：
{scope_lines}

## 参考文件

在开始工作前，请先阅读以下文件以了解上下文：
{refs_lines}

## 会话规则

1. **自主迭代**：你可以在本次会话中进行多次修改和提交。不需要等待外部反馈。
2. **每完成一个有意义的步骤就提交**：用 git commit 记录你的进展。每次提交应该是一个可编译/可运行的状态。
3. **提交信息要清晰**：说明这次提交完成了什么、为什么这么做。
4. **会话预算**：本次会话最多 {budget.get("max_commits", 5)} 个提交，{budget.get("max_minutes", 30)} 分钟。请合理规划工作。
5. **路径限制**：不要修改 path_scope 之外的文件。如果发现需要修改范围外的文件，在会话总结中说明。
6. **完成判断**：当所有验收标准都满足时，结束工作。

## 工作流程

1. 阅读参考文件，理解上下文
2. 制定实现计划
3. 逐步实现，每个有意义的步骤做一次 commit
4. 验证所有验收标准是否满足
5. 输出会话总结

## 会话总结格式

在完成所有工作后（或预算耗尽时），请输出以下格式的总结：

---SESSION_SUMMARY---
status: completed | partial | blocked
commits_made: <数量>
acceptance_criteria_met:
  - criteria_1: true | false
  - criteria_2: true | false
summary: |
  简要总结完成了什么工作、遇到了什么问题。
  如果有未完成的部分，说明原因和建议的后续步骤。
needs_follow_up: true | false
follow_up_notes: |
  如果 needs_follow_up=true，说明需要什么后续工作。
out_of_scope_changes_needed: |
  如果发现需要修改 path_scope 之外的文件，在这里说明。
---END_SESSION_SUMMARY---
"""


# ============================================================
# Main loop
# ============================================================

def main() -> None:
    parser = argparse.ArgumentParser(description="ForgeFlow Supervisor V2")
    parser.add_argument("--duration-minutes", type=int, default=DEFAULT_DURATION_MINUTES)
    parser.add_argument("--poll-seconds", type=int, default=DEFAULT_POLL_SECONDS)
    parser.add_argument("--max-parallel", type=int, default=None,
                        help="Override project max_parallel_sessions")
    parser.add_argument("--planner-cooldown", type=int, default=DEFAULT_PLANNER_COOLDOWN)
    parser.add_argument("--project", type=str, default=None,
                        help="Only process this project (default: all enabled)")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--once", action="store_true", help="Run one iteration then exit")
    args = parser.parse_args()

    db = ForgeFlowDB()
    db.initialize()

    deadline = time.time() + args.duration_minutes * 60
    iteration = 0

    log.info("Supervisor V2 started (duration=%dm, poll=%ds, dry_run=%s)",
             args.duration_minutes, args.poll_seconds, args.dry_run)

    while True:
        iteration += 1

        if args.project:
            project = db.get_project(args.project)
            projects = [project] if project else []
        else:
            projects = db.list_active_projects()

        if not projects:
            log.warning("No active projects found")

        for project in projects:
            # Override max_parallel if specified
            if args.max_parallel is not None:
                project["max_parallel_sessions"] = args.max_parallel

            ensure_runtime_dirs(project["id"])

            # Phase 1: Harvest
            harvested = harvest_finished_sessions(db, project)

            # Phase 2: Review
            process_checkpoint_reviews(db, project)

            # Phase 3: Merge
            merged = merge_completed_objectives(db, project)

            # Phase 4: Unlock
            unlocked = unlock_ready_objectives(db, project)

            # Phase 5: Planner
            if planner_needed(db, project, args.planner_cooldown):
                log.info("Starting planner for project %s", project["id"])
                if not args.dry_run:
                    start_planner(db, project)
                else:
                    log.info("[DRY RUN] Would start planner")

            # Phase 6: Apply planner output
            added = apply_planner_output(db, project)

            # Phase 7: Dispatch
            dispatched = dispatch_ready_objectives(db, project, dry_run=args.dry_run)

            # Summary for this project
            if any([harvested, merged, unlocked, added, dispatched]):
                log.info("Project %s: harvested=%d merged=%d unlocked=%d planned=%d dispatched=%d",
                         project["id"], len(harvested), len(merged), len(unlocked), added, len(dispatched))

        if args.once:
            log.info("Single iteration complete, exiting.")
            break

        if time.time() >= deadline:
            log.info("Duration reached (%dm). Waiting for active sessions...", args.duration_minutes)
            # Graceful shutdown: wait for active sessions
            _graceful_shutdown(db, args.project, timeout=120)
            break

        time.sleep(args.poll_seconds)


def _graceful_shutdown(db: ForgeFlowDB, project_filter: str | None, timeout: int = 120) -> None:
    """Wait for active sessions to finish before exiting."""
    deadline = time.time() + timeout

    while time.time() < deadline:
        if project_filter:
            project = db.get_project(project_filter)
            projects = [project] if project else []
        else:
            projects = db.list_active_projects()

        total_active = 0
        for project in projects:
            active = db.get_active_sessions(project["id"])
            # Check which are still alive
            alive = [s for s in active if s.get("pid") and pid_alive(int(s["pid"]))]
            total_active += len(alive)

            # Harvest any that have finished
            harvest_finished_sessions(db, project)
            process_checkpoint_reviews(db, project)
            merge_completed_objectives(db, project)

        if total_active == 0:
            log.info("All sessions completed. Exiting.")
            return

        log.info("Waiting for %d active session(s)...", total_active)
        time.sleep(10)

    log.warning("Graceful shutdown timeout reached. %d session(s) still running.", total_active)


if __name__ == "__main__":
    main()
