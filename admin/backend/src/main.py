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

from agents import (
    AgentConfig,
    AgentType,
    add_agent_config,
    check_all_agents_health,
    delete_agent_config,
    get_agent_config,
    get_agent_interface,
    load_agents_config,
    save_agents_config,
    update_agent_config,
)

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
    if not repo.exists():
        return []
    result = subprocess.run(["git", "status", "--short"], cwd=str(repo), capture_output=True, text=True, check=False)
    return [line for line in result.stdout.splitlines() if line.strip()]


def _git_worktrees(project: str) -> list[dict[str, str]]:
    repo = _repo_root(project)
    if not repo.exists():
        return []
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


# ==================== Goal Management (三层结构) ====================

def _goal_management(project: str) -> dict[str, Any]:
    """获取目标管理系统数据（目标-里程碑-关键动作三层结构）"""
    meta = _project_meta(project)
    
    # 优先读取 v2 结构
    goal_management_v2 = meta.get("goal_management_v2")
    if goal_management_v2:
        # 如果 v2 已有数据，直接返回
        if goal_management_v2.get("actions"):
            return goal_management_v2
        # v2 存在但 actions 为空，检查是否有旧数据需要迁移
        goal_management_old = meta.get("goal_management")
        if goal_management_old and goal_management_old.get("phases"):
            migrated = _migrate_goal_management(goal_management_old)
            # 自动保存迁移后的数据
            _save_goal_management_v2(project, migrated)
            return migrated
        return goal_management_v2
    
    # 没有 v2，尝试迁移旧数据
    goal_management_old = meta.get("goal_management")
    if goal_management_old:
        migrated = _migrate_goal_management(goal_management_old)
        # 自动保存迁移后的数据
        _save_goal_management_v2(project, migrated)
        return migrated
    
    return {
        "goals": [],
        "milestones": [],
        "actions": [],
        "current_goal_id": "",
        "current_milestone_id": "",
    }


def _save_goal_management_v2(project: str, data: dict[str, Any]) -> None:
    """保存目标管理 v2 数据"""
    meta_path = _project_meta_path(project)
    if meta_path is None:
        return
    meta = _project_meta(project)
    meta["goal_management_v2"] = data
    if "goal_management" in meta:
        meta.pop("goal_management", None)
    _write_yaml(meta_path, meta)


def _migrate_goal_management(old_data: dict[str, Any]) -> dict[str, Any]:
    """将旧的两层结构迁移为三层结构"""
    old_goal = old_data.get("goal", {})
    old_milestones = old_data.get("milestones", [])
    old_phases = old_data.get("phases", [])
    
    # 创建目标
    goal_id = "goal-1"
    goals = [{
        "id": goal_id,
        "title": old_goal.get("title", ""),
        "description": old_goal.get("description", ""),
        "status": "active",
    }]
    
    # 迁移里程碑
    milestones = []
    actions = []
    for m in old_milestones:
        m_id = m.get("id", f"m-{len(milestones)}")
        milestones.append({
            "id": m_id,
            "goal_id": goal_id,
            "title": m.get("title", ""),
            "description": m.get("description", ""),
            "status": m.get("status", "todo"),
            "order": len(milestones),
        })
        # 将旧的 phase 迁移为关键动作
        linked_phases = [p for p in old_phases if p.get("milestone_id") == m_id]
        for p in linked_phases:
            actions.append({
                "id": p.get("id", f"a-{len(actions)}"),
                "milestone_id": m_id,
                "title": p.get("title", ""),
                "description": p.get("description", ""),
                "acceptance_criteria": [],  # 新字段
                "status": p.get("status", "todo"),
                "task_ids": p.get("task_ids", []),
            })
    
    return {
        "goals": goals,
        "milestones": milestones,
        "actions": actions,
        "current_goal_id": goal_id,
        "current_milestone_id": old_data.get("current_milestone_id", ""),
    }


# ==================== Agent APIs ====================

@app.get("/agents")
async def list_agents() -> dict[str, Any]:
    """获取所有 agent 配置"""
    agents = load_agents_config()
    return {"agents": [a.to_dict() for a in agents]}


@app.get("/agents/health")
async def agents_health() -> dict[str, Any]:
    """检查所有 agent 健康状态"""
    results = check_all_agents_health()
    return {"agents": results}


@app.post("/agents/{agent_id}/health")
async def check_agent_health(agent_id: str) -> dict[str, Any]:
    """检查指定 agent 健康状态"""
    config = get_agent_config(agent_id)
    if not config:
        raise HTTPException(status_code=404, detail="Agent not found")
    
    interface = get_agent_interface(config)
    health = interface.health_check()
    return {
        "agent_id": agent_id,
        "status": health.status.value,
        "message": health.message,
        "latency_ms": health.latency_ms,
        "version": health.version,
    }


@app.post("/agents")
async def create_agent(payload: dict[str, Any]) -> dict[str, Any]:
    """创建新 agent 配置"""
    config = AgentConfig.from_dict(payload)
    add_agent_config(config)
    return {"ok": True, "agent": config.to_dict()}


@app.put("/agents/{agent_id}")
async def update_agent(agent_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """更新 agent 配置"""
    updated = update_agent_config(agent_id, payload)
    if not updated:
        raise HTTPException(status_code=404, detail="Agent not found")
    return {"ok": True, "agent": updated.to_dict()}


@app.delete("/agents/{agent_id}")
async def delete_agent(agent_id: str) -> dict[str, Any]:
    """删除 agent 配置"""
    success = delete_agent_config(agent_id)
    if not success:
        raise HTTPException(status_code=404, detail="Agent not found")
    return {"ok": True}


@app.get("/agents/types")
async def agent_types() -> dict[str, Any]:
    """获取支持的 agent 类型"""
    return {
        "types": [
            {"id": "claude", "name": "Claude Code", "description": "Anthropic Claude Code CLI"},
            {"id": "codex", "name": "OpenAI Codex", "description": "OpenAI Codex CLI"},
            {"id": "kimi", "name": "Kimi CLI", "description": "Kimi 智能助手 CLI"},
        ]
    }


# ==================== Agent Health Check Logs ====================

@app.get("/agents/health-logs")
async def get_agent_health_logs(
    agent_id: str = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200)
) -> dict[str, Any]:
    """获取健康检查日志"""
    from dispatch_strategy import get_health_check_logs
    logs = get_health_check_logs(agent_id=agent_id, limit=limit)
    return {"logs": logs}


@app.delete("/agents/health-logs")
async def clear_agent_health_logs() -> dict[str, Any]:
    """清空健康检查日志"""
    from dispatch_strategy import clear_health_check_logs
    clear_health_check_logs()
    return {"ok": True}


# ==================== Dispatch Strategy ====================

@app.get("/dispatch-strategy")
async def get_dispatch_strategy() -> dict[str, Any]:
    """获取当前派发策略"""
    from dispatch_strategy import load_dispatch_strategy
    strategy = load_dispatch_strategy()
    return {"strategy": strategy.to_dict()}


@app.put("/dispatch-strategy")
async def update_dispatch_strategy_endpoint(payload: dict[str, Any]) -> dict[str, Any]:
    """更新派发策略"""
    from dispatch_strategy import update_dispatch_strategy
    strategy = update_dispatch_strategy(payload)
    return {"ok": True, "strategy": strategy.to_dict()}


@app.post("/dispatch-strategy/preview")
async def preview_dispatch(payload: dict[str, Any]) -> dict[str, Any]:
    """预览任务会派发给哪个 agent（Worker 角色与 Agent 解耦）"""
    from dispatch_strategy import select_agent_for_task, load_dispatch_strategy
    
    task_role = payload.get("task_role", "")
    task_title = payload.get("task_title", "")
    task_id = payload.get("task_id", "")
    task_files = payload.get("task_files", [])
    
    # 获取可用 agents
    agents = load_agents_config()
    available_agents = [a.id for a in agents if a.enabled]
    
    result = select_agent_for_task(
        task_role=task_role,
        task_title=task_title,
        task_id=task_id,
        task_files=task_files,
        available_agents=available_agents,
    )
    
    strategy = load_dispatch_strategy()
    
    # 获取 agent 名称
    agent_name = next((a.name for a in agents if a.id == result["agent_id"]), result["agent_id"])
    
    return {
        "task_role": task_role,
        "task_title": task_title,
        "selected_agent": result["agent_id"],
        "agent_name": agent_name,
        "strategy_type": result["strategy"],
        "reason": result["reason"],
        "decision_log": result["decision_log"],
        "available_agents": available_agents,
        "role_mappings": strategy.force_config,
    }


# ==================== Legacy APIs ====================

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


# 保留旧接口兼容性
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
    meta["goal_management_v2"] = goal_management
    if "goal_management" in meta:
        meta.pop("goal_management", None)
    _write_yaml(meta_path, meta)
    return {"ok": True, "project": project}


# 新的三层结构目标管理 API
@app.get("/goal-management-v2")
async def get_goal_management_v2(project: str = Query(default=DEFAULT_PROJECT)) -> dict[str, Any]:
    """获取三层结构目标管理数据"""
    return _goal_management(project)


@app.post("/goal-management-v2")
async def save_goal_management_v2(payload: dict[str, Any]) -> dict[str, Any]:
    """保存三层结构目标管理数据"""
    project = payload.get("project") or DEFAULT_PROJECT
    goal_data = payload.get("data")
    if not isinstance(goal_data, dict):
        raise HTTPException(status_code=400, detail="data must be an object")
    meta_path = _project_meta_path(project)
    if meta_path is None:
        raise HTTPException(status_code=400, detail="project has no project_meta_path")
    meta = _project_meta(project)
    meta["goal_management_v2"] = goal_data
    if "goal_management" in meta:
        meta.pop("goal_management", None)
    _write_yaml(meta_path, meta)
    return {"ok": True, "project": project}


@app.post("/goal-management-v2/parse-markdown")
async def parse_goal_markdown(payload: dict[str, Any]) -> dict[str, Any]:
    """解析目标管理的 Markdown 格式"""
    markdown = payload.get("markdown", "")
    
    goals = []
    milestones = []
    actions = []
    
    current_goal = None
    current_milestone = None
    current_action = None
    
    # 用于累积描述的缓冲
    goal_desc_buffer = []
    milestone_desc_buffer = []
    action_desc_buffer = []
    
    lines = markdown.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        
        # 目标: # 标题
        if stripped.startswith("# ") and not stripped.startswith("## "):
            # 保存之前的描述
            if current_goal and goal_desc_buffer:
                current_goal["description"] = "\n".join(goal_desc_buffer).strip()
                goal_desc_buffer = []
            if current_milestone and milestone_desc_buffer:
                current_milestone["description"] = "\n".join(milestone_desc_buffer).strip()
                milestone_desc_buffer = []
            
            current_goal = {
                "id": f"goal-{len(goals)}",
                "title": stripped[2:].strip(),
                "description": "",
                "status": "active",
            }
            goals.append(current_goal)
            current_milestone = None
            current_action = None
            i += 1
            # 读取目标描述（直到遇到下一个 # 或 ## 或 -）
            while i < len(lines):
                next_line = lines[i]
                next_stripped = next_line.strip()
                if not next_stripped:
                    i += 1
                    continue
                if next_stripped.startswith("#") or next_stripped.startswith("-"):
                    break
                goal_desc_buffer.append(next_line.rstrip())
                i += 1
            if goal_desc_buffer:
                current_goal["description"] = "\n".join(goal_desc_buffer).strip()
                goal_desc_buffer = []
            continue
        
        # 里程碑: ## 标题
        elif stripped.startswith("## "):
            # 保存之前的描述
            if current_milestone and milestone_desc_buffer:
                current_milestone["description"] = "\n".join(milestone_desc_buffer).strip()
                milestone_desc_buffer = []
            
            if current_goal:
                current_milestone = {
                    "id": f"m-{len(milestones)}",
                    "goal_id": current_goal["id"],
                    "title": stripped[3:].strip(),
                    "description": "",
                    "status": "todo",
                    "order": len(milestones),
                }
                milestones.append(current_milestone)
            current_action = None
            i += 1
            # 读取里程碑描述（直到遇到下一个 # 或 ## 或 -）
            while i < len(lines):
                next_line = lines[i]
                next_stripped = next_line.strip()
                if not next_stripped:
                    i += 1
                    continue
                if next_stripped.startswith("#") or next_stripped.startswith("-"):
                    break
                milestone_desc_buffer.append(next_line.rstrip())
                i += 1
            if milestone_desc_buffer:
                current_milestone["description"] = "\n".join(milestone_desc_buffer).strip()
                milestone_desc_buffer = []
            continue
        
        # 关键动作: - 标题
        elif stripped.startswith("- ") and current_milestone and not stripped.startswith("- [ ]"):
            # 保存之前的动作描述
            if current_action and action_desc_buffer:
                current_action["description"] = "\n".join(action_desc_buffer).strip()
                action_desc_buffer = []
            
            current_action = {
                "id": f"a-{len(actions)}",
                "milestone_id": current_milestone["id"],
                "title": stripped[2:].strip(),
                "description": "",
                "acceptance_criteria": [],
                "status": "todo",
            }
            actions.append(current_action)
            i += 1
            # 读取动作描述和验收标准
            while i < len(lines):
                next_line = lines[i]
                next_stripped = next_line.strip()
                if not next_stripped:
                    i += 1
                    continue
                # 验收标准: - [ ]
                if next_stripped.startswith("- [ ] "):
                    criterion = next_stripped[6:].strip()
                    current_action["acceptance_criteria"].append(criterion)
                    i += 1
                # 缩进的描述文本
                elif next_line.startswith("    "):
                    action_desc_buffer.append(next_line[4:].rstrip())
                    i += 1
                # 遇到下一个动作或里程碑或目标
                elif next_stripped.startswith("-") or next_stripped.startswith("#"):
                    break
                else:
                    break
            if action_desc_buffer:
                current_action["description"] = "\n".join(action_desc_buffer).strip()
                action_desc_buffer = []
            continue
        
        i += 1
    
    # 保存最后的描述
    if current_action and action_desc_buffer:
        current_action["description"] = "\n".join(action_desc_buffer).strip()
    
    return {
        "goals": goals,
        "milestones": milestones,
        "actions": actions,
    }


@app.post("/goal-management-v2/to-markdown")
async def goal_to_markdown(payload: dict[str, Any]) -> dict[str, Any]:
    """将目标数据转换为 Markdown"""
    data = payload.get("data", {})
    goals = data.get("goals", [])
    milestones = data.get("milestones", [])
    actions = data.get("actions", [])
    
    lines = []
    
    for goal in goals:
        lines.append(f"# {goal.get('title', '')}")
        if goal.get("description"):
            # 保留多行描述格式
            for desc_line in goal["description"].splitlines():
                lines.append(desc_line)
            lines.append("")
        
        # 找到该目标下的里程碑
        goal_milestones = [m for m in milestones if m.get("goal_id") == goal.get("id")]
        goal_milestones.sort(key=lambda x: x.get("order", 0))
        
        for milestone in goal_milestones:
            lines.append(f"## {milestone.get('title', '')}")
            if milestone.get("description"):
                # 保留多行描述格式
                for desc_line in milestone["description"].splitlines():
                    lines.append(desc_line)
                lines.append("")
            
            # 找到该里程碑下的关键动作
            ms_actions = [a for a in actions if a.get("milestone_id") == milestone.get("id")]
            for action in ms_actions:
                lines.append(f"- {action.get('title', '')}")
                if action.get("description"):
                    # 缩进保留多行描述
                    for desc_line in action["description"].splitlines():
                        lines.append(f"    {desc_line}")
                for criterion in action.get("acceptance_criteria", []):
                    lines.append(f"    - [ ] {criterion}")
                lines.append("")
        
        lines.append("")
    
    return {"markdown": "\n".join(lines)}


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
    
    # 兼容旧字段
    goals = goal_management.get("goals", [])
    milestones = goal_management.get("milestones", [])
    actions = goal_management.get("actions", [])
    
    current_goal_id = goal_management.get("current_goal_id", "")
    current_milestone_id = goal_management.get("current_milestone_id", "")
    
    current_goal = next((g for g in goals if g.get("id") == current_goal_id), goals[0] if goals else None)
    current_milestone = next((m for m in milestones if m.get("id") == current_milestone_id), None)

    return {
        "project": {
            "slug": project,
            "name": config.get("name", project),
            "repo_root": config.get("repo_root", ""),
            "runtime_root": str(runtime),
            "big_goal": current_goal.get("title", "") if current_goal else "",
            "small_goal": current_milestone.get("title", "") if current_milestone else "",
            "current_goal": current_goal.get("title", "") if current_goal else "",
            "current_phase": current_milestone.get("title", "") if current_milestone else "",
            "phase_outcome": current_milestone.get("description", "") if current_milestone else "",
            "current_gap": meta.get("current_gap", ""),
            "milestones": [m.get("title", "") for m in milestones],
            "success_criteria": [],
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
        "agents": [a.to_dict() for a in load_agents_config()],
    }


# ==================== V2 API: 简化架构（Agent + Worker + Loop） ====================

# 初始化数据库
from db import init_db
init_db()

from agent_models import (
    Agent,
    DispatchMode,
    Worker,
    WorkerStrategy,
    check_agent_health,
    dispatch_task,
    get_health_logs as get_v2_health_logs,
    load_agents as load_v2_agents,
    load_workers,
    save_agent as save_v2_agent,
    save_worker as save_v2_worker,
    update_worker_strategy,
)
from loop_config import (
    LoopStage,
    add_loop_stage,
    load_loop_config,
    remove_loop_stage,
    reorder_loop_stages,
    save_loop_config,
    toggle_loop_stage,
    update_loop_stage,
)


@app.get("/api/v2/agents")
async def v2_list_agents() -> dict[str, Any]:
    """V2: 获取所有 Agent（实际 CLI 工具）"""
    agents = load_v2_agents()
    return {"agents": [a.to_dict() for a in agents]}


@app.post("/api/v2/agents")
async def v2_create_agent(payload: dict[str, Any]) -> dict[str, Any]:
    """V2: 创建新 Agent"""
    agents = load_v2_agents()
    agent_id = payload.get("id")
    if not agent_id:
        raise HTTPException(status_code=400, detail="Agent ID required")
    if any(a.id == agent_id for a in agents):
        raise HTTPException(status_code=400, detail=f"Agent {agent_id} already exists")
    
    agent = AgentV2(
        id=agent_id,
        name=payload.get("name", agent_id),
        agent_type=payload.get("type", "kimi"),
        enabled=payload.get("enabled", True),
        cli_command=payload.get("cli_command", "kimi"),
        command_template=payload.get("command_template", "{repo_root}"),
        env=payload.get("env", {}),
        extra_args=payload.get("extra_args", {}),
        description=payload.get("description", ""),
        icon=payload.get("icon", "🤖"),
        color=payload.get("color", "#3b82f6"),
    )
    agents.append(agent)
    save_v2_agents(agents)
    return {"ok": True, "agent": agent.to_dict()}


# 注意：具体路由必须在带参数路由之前定义
@app.post("/api/v2/agents/health")
async def v2_check_all_agents() -> dict[str, Any]:
    """V2: 检查所有 Agent 健康状态（批量）"""
    agents = load_v2_agents()
    results = []
    
    for agent in agents:
        if not agent.enabled:
            results.append({
                "config": agent.to_dict(),
                "health": {
                    "status": "unknown",
                    "message": "Agent disabled",
                    "latency_ms": 0,
                    "version": "",
                },
            })
            continue
        
        result = check_agent_health(agent)
        results.append({
            "config": agent.to_dict(),
            "health": {
                "status": result.status,
                "message": result.error or "OK",
                "latency_ms": result.latency_ms,
                "version": result.stdout.strip()[:100] if result.stdout else "",
            },
        })
    
    return {"agents": results}


@app.get("/api/v2/agents/health-logs")
async def v2_list_health_logs(
    agent_id: str = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200)
) -> dict[str, Any]:
    """V2: 获取健康检查日志"""
    logs = get_v2_health_logs(agent_id=agent_id, limit=limit)
    return {"logs": logs}


# 带参数的路由放在最后
@app.delete("/api/v2/agents/{agent_id}")
async def v2_delete_agent(agent_id: str) -> dict[str, Any]:
    """V2: 删除 Agent"""
    agents = load_v2_agents()
    for i, a in enumerate(agents):
        if a.id == agent_id:
            del agents[i]
            save_v2_agents(agents)
            return {"ok": True, "message": f"Agent {agent_id} deleted"}
    raise HTTPException(status_code=404, detail="Agent not found")


@app.put("/api/v2/agents/{agent_id}")
async def v2_update_agent(agent_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """V2: 更新 Agent"""
    agents = load_v2_agents()
    for i, a in enumerate(agents):
        if a.id == agent_id:
            # 更新字段
            for key, value in payload.items():
                if hasattr(agents[i], key):
                    setattr(agents[i], key, value)
            save_v2_agents(agents)
            return {"ok": True, "agent": agents[i].to_dict()}
    raise HTTPException(status_code=404, detail="Agent not found")


@app.post("/api/v2/agents/{agent_id}/check")
async def v2_check_agent(agent_id: str) -> dict[str, Any]:
    """V2: 检查单个 Agent 健康状态"""
    agents = load_v2_agents()
    agent = next((a for a in agents if a.id == agent_id), None)
    if not agent:
        raise HTTPException(status_code=404, detail="Agent not found")
    
    result = check_agent_health(agent)
    return {
        "ok": True,
        "result": {
            "agent_id": result.agent_id,
            "agent_name": result.agent_name,
            "status": result.status,
            "latency_ms": result.latency_ms,
            "version": result.stdout.strip()[:100] if result.stdout else "",
            "error": result.error,
        },
    }


@app.get("/api/v2/workers")
async def v2_list_workers() -> dict[str, Any]:
    """V2: 获取所有 Worker（逻辑角色）"""
    workers = load_workers()
    return {"workers": [w.to_dict() for w in workers]}


@app.put("/api/v2/workers")
async def v2_update_workers(payload: dict[str, Any]) -> dict[str, Any]:
    """V2: 批量更新 Workers 配置"""
    workers_data = payload.get("workers", [])
    if not workers_data:
        raise HTTPException(status_code=400, detail="Workers data required")
    
    existing_workers = {w.id: w for w in load_workers()}
    updated_workers = []
    
    for w_data in workers_data:
        worker_id = w_data.get("id")
        if worker_id and worker_id in existing_workers:
            # 更新现有 worker
            worker = existing_workers[worker_id]
            if "strategy" in w_data:
                strategy_data = w_data["strategy"]
                worker.strategy = WorkerStrategy(
                    mode=DispatchMode(strategy_data.get("mode", "fixed")),
                    fixed_agent=strategy_data.get("fixed_agent", ""),
                    agent_priority=strategy_data.get("agent_priority", []),
                    content_rules=strategy_data.get("content_rules", []),
                )
            updated_workers.append(worker)
    
    save_workers(updated_workers)
    return {"ok": True, "workers": [w.to_dict() for w in load_workers()]}


@app.put("/api/v2/workers/{worker_id}/strategy")
async def v2_update_worker_strategy(worker_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """V2: 更新 Worker 的派发策略"""
    strategy = WorkerStrategy(
        mode=DispatchMode(payload.get("mode", "fixed")),
        fixed_agent=payload.get("fixed_agent", ""),
        agent_priority=payload.get("agent_priority", []),
        content_rules=payload.get("content_rules", []),
    )
    worker = update_worker_strategy(worker_id, strategy)
    if not worker:
        raise HTTPException(status_code=404, detail="Worker not found")
    return {"ok": True, "worker": worker.to_dict()}


@app.post("/api/v2/workers/{worker_id}/dispatch")
async def v2_dispatch_to_worker(worker_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """V2: 模拟派发任务到 Worker"""
    try:
        result = dispatch_task(worker_id, payload)
        return {"ok": True, "result": result}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/v2/loop")
async def v2_get_loop_config() -> dict[str, Any]:
    """V2: 获取研发 Loop 配置"""
    config = load_loop_config()
    return {
        "name": config.name,
        "description": config.description,
        "stages": [
            {
                "id": s.id,
                "name": s.name,
                "description": s.description,
                "worker_id": s.worker_id,
                "enabled": s.enabled,
                "auto_trigger": s.auto_trigger,
                "config": s.config,
            }
            for s in config.stages
        ],
        "settings": config.settings,
    }


@app.put("/api/v2/loop/stages/{stage_id}")
async def v2_update_stage(stage_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """V2: 更新 Loop 环节"""
    stage = update_loop_stage(stage_id, payload)
    if not stage:
        raise HTTPException(status_code=404, detail="Stage not found")
    return {"ok": True, "stage": {
        "id": stage.id,
        "name": stage.name,
        "worker_id": stage.worker_id,
        "enabled": stage.enabled,
    }}


@app.post("/api/v2/loop/stages")
async def v2_add_stage(payload: dict[str, Any]) -> dict[str, Any]:
    """V2: 添加新 Loop 环节"""
    stage = LoopStage(
        id=payload["id"],
        name=payload.get("name", payload["id"]),
        description=payload.get("description", ""),
        worker_id=payload.get("worker_id", ""),
        enabled=payload.get("enabled", True),
        auto_trigger=payload.get("auto_trigger", False),
        config=payload.get("config", {}),
    )
    config = add_loop_stage(stage)
    return {"ok": True, "stages": [
        {"id": s.id, "name": s.name, "worker_id": s.worker_id, "enabled": s.enabled}
        for s in config.stages
    ]}


@app.delete("/api/v2/loop/stages/{stage_id}")
async def v2_delete_stage(stage_id: str) -> dict[str, Any]:
    """V2: 删除 Loop 环节（如删除'文档'环节）"""
    config = remove_loop_stage(stage_id)
    return {"ok": True, "stages": [
        {"id": s.id, "name": s.name, "worker_id": s.worker_id, "enabled": s.enabled}
        for s in config.stages
    ]}


@app.post("/api/v2/loop/stages/reorder")
async def v2_reorder_stages(payload: dict[str, Any]) -> dict[str, Any]:
    """V2: 重新排序 Loop 环节"""
    stage_ids = payload.get("stage_ids", [])
    config = reorder_loop_stages(stage_ids)
    return {"ok": True, "stages": [
        {"id": s.id, "name": s.name, "worker_id": s.worker_id, "enabled": s.enabled, "sort_order": s.sort_order}
        for s in config.stages
    ]}


@app.post("/api/v2/loop/stages/{stage_id}/toggle")
async def v2_toggle_stage(stage_id: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    """V2: 启用/禁用 Loop 环节"""
    enabled = payload.get("enabled") if payload else None
    stage = toggle_loop_stage(stage_id, enabled)
    if not stage:
        raise HTTPException(status_code=404, detail="Stage not found")
    return {"ok": True, "stage": {
        "id": stage.id,
        "name": stage.name,
        "enabled": stage.enabled,
    }}
