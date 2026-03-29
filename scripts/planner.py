#!/usr/bin/env python3
"""
ForgeFlow Planner V2 — Generates Objectives from project goals.

Replaces V1 run_coordinator.py. Instead of generating fine-grained tasks,
the Planner produces Objectives with acceptance criteria that agents can
work on autonomously in sessions.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from forgeflow.config import (
    FORGEFLOW_ROOT,
    TEMPLATES_DIR,
    build_agent_env,
    resolve_project_path,
)
from forgeflow.db import ForgeFlowDB


def _now() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


SCOPE_DESCRIPTIONS = {
    "small": "单一、聚焦的改动，预期 1-2 个 commit",
    "medium": "一个完整功能或模块，预期 3-5 个 commit（默认）",
    "large": "跨模块的架构性变更，预期 5-10 个 commit",
}

SCOPE_COMMITS = {
    "small": "1-2",
    "medium": "3-5",
    "large": "5-10",
}


def build_planner_prompt(db: ForgeFlowDB, project: dict) -> str:
    """Build the prompt for the planner agent."""
    goal = db.get_active_goal(project["id"])
    milestone = db.get_active_milestone(project["id"])
    phase = db.get_active_phase(project["id"])

    completed = db.list_objectives(project["id"], status=["done"])
    active = db.list_objectives(project["id"], status=["active"])
    failed = db.list_objectives(project["id"], status=["failed"])

    # Read scope config
    defaults = json.loads(project.get("session_defaults") or "{}")
    scope_level = defaults.get("scope_level", "medium")

    # Read project context files
    repo_root = resolve_project_path(project["repo_root"])
    context_files_content = _read_project_context(repo_root)

    # Try to load template
    template_path = TEMPLATES_DIR / "planner.md"
    if template_path.exists():
        template = template_path.read_text(encoding="utf-8")
        # Do variable substitution
        template = template.replace("{project.name}", project.get("name", project["id"]))
        template = template.replace("{goal.title}", goal["title"] if goal else "(未设定)")
        template = template.replace("{goal.description}", goal.get("description", "") if goal else "")
        template = template.replace("{milestone.title}", milestone["title"] if milestone else "(未设定)")
        template = template.replace("{milestone.description}", milestone.get("description", "") if milestone else "")
        template = template.replace("{phase.title}", phase["title"] if phase else "(未设定)")
        template = template.replace("{phase.description}", phase.get("description", "") if phase else "")
        template = template.replace("{completed_objectives_summary}", _format_objectives(completed))
        template = template.replace("{active_objectives_summary}", _format_objectives(active))
        template = template.replace("{project_files_content}", context_files_content)
        template = template.replace("{scope_level}", scope_level)
        template = template.replace("{expected_commits}", SCOPE_COMMITS.get(scope_level, "3-5"))
        template = template.replace("{scope_description}", SCOPE_DESCRIPTIONS.get(scope_level, SCOPE_DESCRIPTIONS["medium"]))
        return template

    # Inline fallback
    return _build_inline_prompt(
        project, goal, milestone, phase,
        completed, active, failed,
        context_files_content, scope_level,
    )


def _build_inline_prompt(project, goal, milestone, phase,
                          completed, active, failed,
                          context_files_content, scope_level):
    goal_title = goal["title"] if goal else "(未设定)"
    goal_desc = goal.get("description", "") if goal else ""
    ms_title = milestone["title"] if milestone else "(未设定)"
    ms_desc = milestone.get("description", "") if milestone else ""
    ph_title = phase["title"] if phase else "(未设定)"
    ph_desc = phase.get("description", "") if phase else ""

    return f"""# 角色

你是 ForgeFlow Planner，负责为项目规划下一批工作目标（Objective）。

# 当前项目状态

## 项目信息
- 项目：{project.get("name", project["id"])}
- 当前目标：{goal_title} — {goal_desc}
- 当前里程碑：{ms_title} — {ms_desc}
- 当前阶段：{ph_title} — {ph_desc}

## 已完成的 Objective
{_format_objectives(completed)}

## 当前活跃的 Objective
{_format_objectives(active)}

## 失败的 Objective（供参考）
{_format_objectives(failed)}

## 项目文件（用于理解上下文）
{context_files_content}

# 流控配置

- scope_level: {scope_level}
- 每个 Objective 预期产出: {SCOPE_COMMITS.get(scope_level, "3-5")} 个 commit
- 每个 Objective 描述的粒度应该是：{SCOPE_DESCRIPTIONS.get(scope_level, SCOPE_DESCRIPTIONS["medium"])}

# 你的任务

基于当前阶段（{ph_title}）的目标和已完成的工作，规划接下来 1-3 个 Objective。

## 要求

1. 每个 Objective 必须有明确的、可验证的验收标准（acceptance_criteria）
2. Objective 粒度应符合 scope_level = {scope_level} 的要求
3. 不要拆得过细（如"创建单个文件"），Agent 会自己决定实现细节
4. 描述应聚焦于"达成什么结果"，而非"执行什么步骤"
5. path_scope 要合理划分，避免不同 Objective 间的路径冲突
6. 如果当前 Phase 的目标已基本完成，输出空列表并说明原因

## 输出格式

严格输出以下 YAML（用 ```yaml 包裹），不要输出其他内容：

```yaml
reasoning: |
  简要说明你的规划思路
objectives:
  - id: objective-slug-name
    title: 简短标题
    description: |
      详细描述要达成的结果，包括关键要求和约束。
      Agent 需要根据这个描述自主决定实现方案。
    acceptance_criteria:
      - 验收标准 1：具体、可检验的条件
      - 验收标准 2：具体、可检验的条件
    path_scope:
      - "src/module/**"
    depends_on: []
    context_refs:
      - "docs/architecture.md"
    worker_id: "implementer"
    priority: 0
```
"""


def _format_objectives(objectives: list[dict]) -> str:
    if not objectives:
        return "(无)"
    lines = []
    for o in objectives[-10:]:  # Last 10 only
        criteria = json.loads(o.get("acceptance_criteria") or "[]")
        criteria_str = ", ".join(criteria[:3]) if criteria else ""
        lines.append(f"- **{o['id']}**: {o['title']} [{o['status']}]")
        if criteria_str:
            lines.append(f"  验收标准: {criteria_str}")
        if o.get("outcome_summary"):
            lines.append(f"  结果: {o['outcome_summary'][:100]}")
    return "\n".join(lines)


def _read_project_context(repo_root: Path) -> str:
    """Read key project files for planner context."""
    context_files = [
        "README.md",
        "AGENTS.md",
        "CHECKPOINTS.md",
        ".forgeflow/project.yaml",
    ]
    parts = []
    for filename in context_files:
        filepath = repo_root / filename
        if filepath.exists():
            content = filepath.read_text(encoding="utf-8", errors="replace")
            if len(content) > 3000:
                content = content[:3000] + "\n... (truncated)"
            parts.append(f"### {filename}\n```\n{content}\n```")
    return "\n\n".join(parts) if parts else "(no project files found)"


def main() -> None:
    parser = argparse.ArgumentParser(description="ForgeFlow Planner V2")
    parser.add_argument("--project", required=True, help="Project ID")
    parser.add_argument("--timeout-seconds", type=int, default=180)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    db = ForgeFlowDB()
    project = db.get_project(args.project)
    if not project:
        print(f"Error: project '{args.project}' not found", file=sys.stderr)
        sys.exit(1)

    prompt = build_planner_prompt(db, project)

    if args.dry_run:
        print(prompt)
        return

    # Select agent for planner (use first available)
    agents = db.list_agents(enabled_only=True)
    if not agents:
        print("Error: no enabled agents", file=sys.stderr)
        sys.exit(1)

    agent = agents[0]
    # Write prompt to temp file
    prompt_file = FORGEFLOW_ROOT / "runtime" / "projects" / args.project / "logs" / "planner-prompt.md"
    prompt_file.parent.mkdir(parents=True, exist_ok=True)
    prompt_file.write_text(prompt, encoding="utf-8")

    from forgeflow.utils import render_agent_command
    cmd = render_agent_command(agent["command_template"], str(prompt_file))

    repo_root = resolve_project_path(project["repo_root"])

    try:
        result = subprocess.run(
            cmd,
            cwd=str(repo_root),
            env=build_agent_env(),
            text=True,
            capture_output=True,
            timeout=args.timeout_seconds,
            check=False,
        )
    except subprocess.TimeoutExpired:
        print("[forgeflow] planner timed out", file=sys.stderr)
        sys.exit(1)

    # Output everything — supervisor will capture this via log file
    if result.stdout:
        print(result.stdout)
    if result.stderr:
        print(result.stderr, file=sys.stderr)

    sys.exit(result.returncode)


if __name__ == "__main__":
    main()
