# ForgeFlow V2 开发规格书

> 状态：待开发
> 基于：`main` 分支 (commit `0f5ef6b`)
> 创建时间：2026-03-29
> 目标读者：执行开发的 Agent

---

## 一、核心问题与设计目标

### 1.1 当前痛点

ForgeFlow V1 的执行模型是 **1 Task = 1 Agent 调用**。Coordinator 生成细粒度 task（如"创建文件 X"、"实现函数 Y"），每个 task 都要经历完整的调度周期：

```
Supervisor 轮询 → Coordinator 生成 task → 构建 prompt → 启动 Agent CLI
→ Agent 加载上下文 → 做少量工作 → 进程结束 → 自动审查 → 合并
→ 等待下一轮 Supervisor 轮询 → 重复
```

**问题**：当 task 粒度过小时，上下文加载和调度开销远大于实际生产性工作，造成大量 token 浪费。且每个 task 完成后需要人工确认方向，Agent 无法自驱动前进。

### 1.2 设计目标

> **让 Agent 在一次调用中完成有意义的、可验收的工作块，而非执行单条微指令。**

具体目标：

1. **Agent 自驱动**：Agent 在一个 Session 内自主迭代，无需人工逐步反馈
2. **合理粒度**：引入 Objective 层，替代过细的 Task 作为调度单元
3. **流控机制**：通过 Session Budget + Objective 范围 控制整体流速
4. **SQLite 统一数据源**：废弃 YAML/JSONL 散落文件
5. **Worker-Agent 动态映射**：Supervisor 不再硬编码 CLI 工具

### 1.3 核心架构变化

```
V1: Goal → Coordinator → [Task, Task, Task, ...] → 每个 Task 一次 Agent 调用
V2: Goal → Planner → [Objective, Objective] → 每个 Objective 一个 Session → Agent 自主迭代多次提交
```

**关键概念变化**：

| V1 概念 | V2 概念 | 变化说明 |
|---------|---------|---------|
| Task（微任务） | Objective（目标） | 从"做什么动作"变为"达成什么结果"，粒度更大 |
| Run（单次执行） | Session（工作会话） | Agent 可在一个 Session 内做多次提交 |
| Coordinator（协调器） | Planner（规划器） | 从"拆任务"变为"定目标"，输出更抽象 |
| 无 | Checkpoint（检查点） | Session 内的每个 commit，是审查的最小单元 |
| 无 | Session Budget | 控制单次会话的资源上限 |

---

## 二、工作层次模型

```
                    ┌──────────────────┐
                    │      Goal        │  人工设定，长期方向
                    │  "完成战斗系统"    │
                    └────────┬─────────┘
                             │
                    ┌────────▼─────────┐
                    │    Milestone     │  人工设定，可验收的阶段成果
                    │  "基础战斗原型"    │
                    └────────┬─────────┘
                             │
                    ┌────────▼─────────┐
                    │     Phase        │  人工设定，milestone 内的工作阶段
                    │  "核心机制实现"    │
                    └────────┬─────────┘
                             │
              ┌──────────────┼──────────────┐
              │                             │
     ┌────────▼─────────┐         ┌────────▼─────────┐
     │    Objective      │         │    Objective      │  Planner 生成
     │  "实现伤害计算"     │         │  "实现属性系统"     │  ForgeFlow 调度的单元
     └────────┬─────────┘         └────────┬─────────┘
              │                             │
     ┌────────▼─────────┐         ┌────────▼─────────┐
     │    Session        │         │    Session        │  Agent 执行的单元
     │  (多次 commit)     │         │  (多次 commit)     │
     └────────┬─────────┘         └────────┬─────────┘
              │                             │
        ┌─────┼─────┐                ┌─────┼─────┐
        │     │     │                │     │     │
       CP1   CP2   CP3             CP1   CP2   CP3     Checkpoint = commit
```

**ForgeFlow 只控制到 Objective 层级。Objective 以下由 Agent 自主管理。**

---

## 三、数据层设计（SQLite Schema）

### 3.1 完整 Schema

```sql
-- ============================================================
-- 基础配置表
-- ============================================================

-- 项目表
CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    repo_root TEXT NOT NULL,            -- 相对于 FORGEFLOW_ROOT
    worktrees_root TEXT NOT NULL,       -- 相对于 FORGEFLOW_ROOT
    integrator_only_patterns TEXT,      -- JSON 数组
    max_parallel_sessions INTEGER DEFAULT 2,
    session_defaults TEXT,              -- JSON: 默认 session budget
    enabled INTEGER DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Agent 表：实际 CLI 工具
CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cli_command TEXT NOT NULL,          -- 如 "claude"
    command_template TEXT NOT NULL,     -- 如 "claude --dangerously-skip-permissions -p {prompt}"
    supported_features TEXT,           -- JSON: ["code", "research", "review"]
    enabled INTEGER DEFAULT 1,
    env TEXT,                          -- JSON: 环境变量
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Worker 表：逻辑角色
CREATE TABLE workers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    role_type TEXT NOT NULL DEFAULT 'implementer',  -- implementer | researcher | integrator
    strategy_mode TEXT DEFAULT 'fixed',             -- fixed | auto
    strategy_fixed_agent TEXT REFERENCES agents(id),
    strategy_agent_priority TEXT,                   -- JSON: agent id 列表
    strategy_content_rules TEXT,                    -- JSON: 按内容选 agent 的规则
    prompt_template TEXT,                           -- 覆盖默认 prompt 模板的自定义模板
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- 目标管理表
-- ============================================================

-- 目标表：人工设定的高层方向
CREATE TABLE goals (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    title TEXT NOT NULL,
    description TEXT,
    status TEXT DEFAULT 'active',     -- active | completed | archived
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 里程碑表
CREATE TABLE milestones (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    goal_id TEXT NOT NULL REFERENCES goals(id),
    title TEXT NOT NULL,
    description TEXT,
    success_criteria TEXT,            -- JSON 数组
    status TEXT DEFAULT 'active',     -- active | completed | archived
    sort_order INTEGER DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 阶段表
CREATE TABLE phases (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    milestone_id TEXT NOT NULL REFERENCES milestones(id),
    title TEXT NOT NULL,
    description TEXT,
    status TEXT DEFAULT 'active',     -- active | completed | archived
    sort_order INTEGER DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- 核心调度表
-- ============================================================

-- Objective 表：Planner 生成的可调度目标（替代 V1 的 tasks）
CREATE TABLE objectives (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    phase_id TEXT REFERENCES phases(id),
    worker_id TEXT REFERENCES workers(id),

    -- 目标定义
    title TEXT NOT NULL,
    description TEXT NOT NULL,         -- 详细描述要达成什么
    acceptance_criteria TEXT NOT NULL,  -- JSON 数组：验收标准列表
    path_scope TEXT,                   -- JSON 数组：允许修改的路径 glob
    depends_on TEXT,                   -- JSON 数组：依赖的 objective id
    context_refs TEXT,                 -- JSON 数组：Agent 应该阅读的参考文件

    -- 状态
    status TEXT DEFAULT 'todo',        -- todo | ready | active | done | failed | paused
    priority INTEGER DEFAULT 0,        -- 越大越优先

    -- Session 配置覆盖（不设则用 project 默认值）
    session_budget TEXT,               -- JSON: {max_commits, max_minutes, scope_level}

    -- 结果
    outcome_summary TEXT,              -- Session 结束后 Agent 输出的总结
    branch TEXT,                       -- 工作分支
    worktree TEXT,                     -- worktree 路径

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Session 表：一次 Agent 工作会话（替代 V1 的 runs）
CREATE TABLE sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    objective_id TEXT NOT NULL REFERENCES objectives(id),
    project_id TEXT NOT NULL REFERENCES projects(id),
    agent_id TEXT REFERENCES agents(id),

    -- 执行状态
    status TEXT DEFAULT 'running',     -- running | completed | failed | timeout | cancelled
    pid INTEGER,

    -- Budget 与消耗
    budget TEXT NOT NULL,              -- JSON: {max_commits: 5, max_minutes: 30}

    -- 文件
    prompt TEXT,                       -- 发给 Agent 的完整 prompt
    log_file TEXT,

    -- 时间
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT,

    -- 结果
    outcome TEXT,                      -- Agent 输出的会话总结
    error_message TEXT,
    checkpoint_count INTEGER DEFAULT 0
);

-- Checkpoint 表：Session 内的每次 commit
CREATE TABLE checkpoints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES sessions(id),
    objective_id TEXT NOT NULL REFERENCES objectives(id),

    -- Git 信息
    commit_hash TEXT NOT NULL,
    commit_message TEXT,
    files_changed TEXT,               -- JSON 数组

    -- 审查
    review_status TEXT DEFAULT 'pending',  -- pending | approved | rejected
    review_note TEXT,

    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- 事件与日志
-- ============================================================

-- 事件表
CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT,
    type TEXT NOT NULL,
    payload TEXT,                       -- JSON
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Planner 运行记录
CREATE TABLE planner_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id),
    status TEXT DEFAULT 'running',     -- running | completed | failed
    pid INTEGER,
    objective TEXT,                    -- Planner 的输入目标
    plan_output TEXT,                  -- Planner 产出的原始输出
    log_file TEXT,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT,
    applied_at TEXT,
    error_message TEXT
);
```

### 3.2 数据库模块 `forgeflow/db.py`

```python
"""
职责：
- 连接管理（WAL 模式，连接池）
- Schema 初始化
- 所有表的 CRUD 操作
- 事务封装

关键设计：
- 使用 WAL 模式支持读写并发
- 所有写操作通过统一入口，自动更新 updated_at
- 提供 query builder 而非裸 SQL，减少注入风险
"""

# 必须实现的核心方法：

class ForgeFlowDB:
    def __init__(self, db_path: str): ...
    def initialize(self): ...  # 建表、启用 WAL

    # Projects
    def get_project(self, id: str) -> dict: ...
    def list_active_projects(self) -> list[dict]: ...
    def upsert_project(self, project: dict): ...

    # Objectives
    def get_objective(self, id: str) -> dict: ...
    def list_objectives(self, project_id: str, status: list[str] = None) -> list[dict]: ...
    def create_objective(self, obj: dict): ...
    def update_objective(self, id: str, fields: dict): ...
    def get_ready_objectives(self, project_id: str, max_count: int) -> list[dict]: ...

    # Sessions
    def create_session(self, session: dict) -> int: ...
    def update_session(self, id: int, fields: dict): ...
    def get_active_sessions(self, project_id: str) -> list[dict]: ...
    def get_session(self, id: int) -> dict: ...

    # Checkpoints
    def add_checkpoint(self, checkpoint: dict) -> int: ...
    def list_checkpoints(self, session_id: int) -> list[dict]: ...
    def update_checkpoint_review(self, id: int, status: str, note: str): ...

    # Events
    def emit_event(self, project_id: str, type: str, payload: dict): ...
    def list_events(self, project_id: str, since: str = None, type: str = None) -> list[dict]: ...

    # Planner
    def create_planner_run(self, run: dict) -> int: ...
    def update_planner_run(self, id: int, fields: dict): ...
    def get_latest_planner_run(self, project_id: str) -> dict: ...

    # Goals/Milestones/Phases
    def get_active_goal(self, project_id: str) -> dict: ...
    def get_active_milestone(self, project_id: str) -> dict: ...
    def get_active_phase(self, project_id: str) -> dict: ...
    def upsert_goal(self, goal: dict): ...
    def upsert_milestone(self, milestone: dict): ...
    def upsert_phase(self, phase: dict): ...

    # Agents/Workers
    def list_agents(self, enabled_only: bool = True) -> list[dict]: ...
    def get_agent(self, id: str) -> dict: ...
    def list_workers(self) -> list[dict]: ...
    def get_worker(self, id: str) -> dict: ...
```

---

## 四、流控机制设计

### 4.1 三层流控模型

```
┌─────────────────────────────────────────────────────────┐
│  Layer 1: Objective Scope（目标范围）                      │
│  控制 Planner 生成的 Objective 粒度                        │
│  ← 决定每个 Agent 调用要完成多大的事                         │
├─────────────────────────────────────────────────────────┤
│  Layer 2: Session Budget（会话预算）                       │
│  控制单次 Agent 调用的资源上限                               │
│  ← 防止失控，确保可预测的资源消耗                             │
├─────────────────────────────────────────────────────────┤
│  Layer 3: Parallelism（并发度）                            │
│  控制同时运行的 Session 数量                                │
│  ← 避免 Git 冲突和资源竞争                                  │
└─────────────────────────────────────────────────────────┘
```

### 4.2 Objective Scope 配置

在 `projects` 表的 `session_defaults` 字段中配置：

```json
{
    "scope_level": "medium",
    "max_commits_per_session": 5,
    "max_minutes_per_session": 30
}
```

| scope_level | 含义 | 预期产出 | 适用场景 |
|-------------|------|---------|---------|
| `small` | 单一、聚焦的改动 | 1-2 commits | 修 bug、小改动 |
| `medium` | 一个完整功能或模块 | 3-5 commits | 常规开发（默认值） |
| `large` | 跨模块的架构性变更 | 5-10 commits | 重构、新子系统 |

Planner 在生成 Objective 时会根据 `scope_level` 调整粒度。此配置写入 Planner 的 prompt 中：

```
当前流控配置：scope_level = medium
请生成粒度约为"一个完整功能或模块"的 Objective，预期产出 3-5 个 commit。
不要拆得过细（如"创建单个文件"），也不要过大（如"实现整个子系统"）。
```

### 4.3 Session Budget 执行

Session Budget 是硬性约束，由 Supervisor 强制执行：

```python
# Supervisor 检查逻辑
def check_session_budget(session):
    budget = json.loads(session["budget"])

    # 超时检查
    if budget.get("max_minutes"):
        elapsed = (now() - session["started_at"]).total_minutes()
        if elapsed > budget["max_minutes"]:
            terminate_session(session, reason="timeout")
            return

    # 提交数检查（通过 git log 在 worktree 中统计）
    if budget.get("max_commits"):
        commit_count = count_commits_since(session)
        if commit_count >= budget["max_commits"]:
            # 不强制终止，而是标记为应该结束
            # Agent prompt 中也包含了 budget 信息，Agent 自己也会遵守
            mark_session_should_end(session)
```

### 4.4 Parallelism 控制

```python
def can_start_new_session(project):
    active = db.get_active_sessions(project["id"])
    if len(active) >= project["max_parallel_sessions"]:
        return False

    # 检查 path_scope 冲突
    for session in active:
        obj = db.get_objective(session["objective_id"])
        if path_conflict(obj["path_scope"], candidate["path_scope"]):
            return False

    return True
```

### 4.5 流控调优指南

| 观察现象 | 调整方向 |
|---------|---------|
| Agent 经常在 1-2 个 commit 后就完成 Session | `scope_level` 调大，或检查 Planner 是否仍在生成过细的 Objective |
| Agent 经常超时或被截断 | `scope_level` 调小，或增大 `max_minutes` |
| Agent 产出质量下降（后期 commit 频繁出错） | 减小 `max_commits`，让 Session 更短 |
| 整体吞吐量太低 | 增加 `max_parallel_sessions`，确保 path_scope 不重叠 |
| 合并频繁冲突 | 减少并发，检查 path_scope 划分是否合理 |

---

## 五、核心模块设计

### 5.1 Supervisor V2 (`scripts/supervisor.py`)

Supervisor 是 ForgeFlow 的主进程，与 V1 保持相同的 CLI 接口：

```bash
# 基本用法
python scripts/supervisor.py

# 控制运行时长
python scripts/supervisor.py --duration-minutes 10   # 跑 10 分钟
python scripts/supervisor.py --duration-minutes 60   # 跑 1 小时（默认）

# 控制轮询间隔
python scripts/supervisor.py --poll-seconds 30       # 每 30 秒轮询一次（默认 20）

# 单次执行（调试用）
python scripts/supervisor.py --once

# 组合使用
python scripts/supervisor.py --duration-minutes 120 --poll-seconds 10 --max-parallel 3
```

**CLI 参数**：

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `--duration-minutes` | 60 | Supervisor 总运行时长，到时间后优雅退出（等待活跃 Session 结束） |
| `--poll-seconds` | 20 | 主循环轮询间隔 |
| `--max-parallel` | 2 | 覆盖项目配置的最大并发 Session 数 |
| `--once` | false | 只执行一轮主循环后退出 |
| `--project` | 全部 | 只处理指定项目（默认处理所有 enabled 项目） |
| `--planner-cooldown` | 300 | Planner 冷却时间（秒） |
| `--dry-run` | false | 不实际启动 Agent 进程，只打印将要执行的操作 |

**优雅退出**：当 `--duration-minutes` 到期时，Supervisor 不会立即杀死正在运行的 Session。它会：
1. 停止调度新的 Session
2. 等待当前活跃的 Session 自然结束（最多再等 `max_minutes` + 60 秒）
3. 如果仍有 Session 未结束，发送 SIGTERM

**核心循环**：

```python
def main_loop(db: ForgeFlowDB, poll_seconds: int = 20):
    while True:
        for project in db.list_active_projects():
            # Phase 1: 收割完成的 Session
            harvest_finished_sessions(db, project)

            # Phase 2: 审查 Checkpoint
            process_checkpoint_reviews(db, project)

            # Phase 3: 合并已完成的 Objective
            merge_completed_objectives(db, project)

            # Phase 4: 解锁 ready 状态的 Objective
            unlock_ready_objectives(db, project)

            # Phase 5: 检查是否需要 Planner
            if planner_needed(db, project):
                start_planner(db, project)

            # Phase 6: 应用 Planner 输出
            apply_planner_output(db, project)

            # Phase 7: 调度新 Session
            dispatch_ready_objectives(db, project)

        time.sleep(poll_seconds)
```

**各 Phase 详细逻辑**：

#### Phase 1: harvest_finished_sessions

```python
def harvest_finished_sessions(db, project):
    """检查正在运行的 session，收割已结束的。"""
    for session in db.get_active_sessions(project["id"]):
        # 检查进程是否还活着
        if not pid_alive(session["pid"]):
            # 进程已结束，读取结果
            outcome = read_session_outcome(session)

            # 扫描 worktree 中的新 commit，创建 checkpoint 记录
            new_commits = scan_new_commits(session)
            for commit in new_commits:
                db.add_checkpoint({
                    "session_id": session["id"],
                    "objective_id": session["objective_id"],
                    "commit_hash": commit["hash"],
                    "commit_message": commit["message"],
                    "files_changed": json.dumps(commit["files"]),
                })

            db.update_session(session["id"], {
                "status": "completed",
                "finished_at": now(),
                "outcome": outcome,
                "checkpoint_count": len(new_commits),
            })

            db.emit_event(project["id"], "session_completed", {
                "session_id": session["id"],
                "objective_id": session["objective_id"],
                "checkpoint_count": len(new_commits),
            })

        else:
            # 进程还活着，检查 budget
            check_session_budget(db, session)
```

#### Phase 2: process_checkpoint_reviews

```python
def process_checkpoint_reviews(db, project):
    """对已完成 Session 的 checkpoint 进行自动审查。"""
    for session in db.get_sessions_by_status(project["id"], "completed"):
        objective = db.get_objective(session["objective_id"])
        checkpoints = db.list_checkpoints(session["id"])

        all_approved = True
        for cp in checkpoints:
            if cp["review_status"] != "pending":
                continue

            result = auto_review_checkpoint(cp, objective, project)
            # result: approved | rejected | needs_human

            db.update_checkpoint_review(cp["id"], result["status"], result["note"])

            if result["status"] != "approved":
                all_approved = False

        if all_approved and len(checkpoints) > 0:
            # 所有 checkpoint 通过，标记 objective 为 done
            db.update_objective(objective["id"], {"status": "done"})
            db.emit_event(project["id"], "objective_done", {
                "objective_id": objective["id"],
            })
```

#### Phase 3: merge_completed_objectives

```python
def merge_completed_objectives(db, project):
    """将 done 状态的 objective 的分支合并到 main。"""
    for obj in db.list_objectives(project["id"], status=["done"]):
        if not obj["branch"]:
            continue

        repo_root = resolve_path(project["repo_root"])

        # 安全检查
        if not is_main_worktree_clean(repo_root):
            continue

        # 检查是否有 diff
        if not branch_has_diff(repo_root, obj["branch"]):
            db.update_objective(obj["id"], {"status": "failed"})
            continue

        # 检查文件是否在 path_scope 内
        changed_files = get_branch_changed_files(repo_root, obj["branch"])
        scope = json.loads(obj["path_scope"]) if obj["path_scope"] else None

        if scope and not all_files_in_scope(changed_files, scope):
            # 有超范围修改，标记需要人工审查
            db.emit_event(project["id"], "objective_needs_human_review", {
                "objective_id": obj["id"],
                "reason": "files_out_of_scope",
                "out_of_scope_files": [f for f in changed_files if not in_scope(f, scope)],
            })
            continue

        # 执行合并
        merge_result = git_merge_no_ff(repo_root, obj["branch"],
            message=f"Merge objective '{obj['title']}'")

        if merge_result["success"]:
            db.update_objective(obj["id"], {
                "status": "done",
                "branch": obj["branch"],  # 保留记录
            })
            db.emit_event(project["id"], "objective_merged", {
                "objective_id": obj["id"],
                "commit": merge_result["commit_hash"],
            })

            # 清理 worktree
            cleanup_worktree(obj["worktree"])
```

#### Phase 4: unlock_ready_objectives

```python
def unlock_ready_objectives(db, project):
    """将依赖已满足的 todo objective 转为 ready。"""
    for obj in db.list_objectives(project["id"], status=["todo"]):
        deps = json.loads(obj["depends_on"]) if obj["depends_on"] else []
        if not deps:
            db.update_objective(obj["id"], {"status": "ready"})
            continue

        all_done = all(
            db.get_objective(dep_id)["status"] == "done"
            for dep_id in deps
        )
        if all_done:
            db.update_objective(obj["id"], {"status": "ready"})
            db.emit_event(project["id"], "objective_ready", {
                "objective_id": obj["id"],
            })
```

#### Phase 5: planner_needed

```python
def planner_needed(db, project):
    """判断是否需要启动 Planner。"""
    # 已有 Planner 在运行
    latest = db.get_latest_planner_run(project["id"])
    if latest and latest["status"] == "running":
        return False

    # 冷却检查
    if latest and latest["finished_at"]:
        cooldown = 300  # 秒
        elapsed = (now() - parse_time(latest["finished_at"])).total_seconds()
        if elapsed < cooldown:
            return False

    # 核心判断：可调度的 objective 是否充足
    ready = db.list_objectives(project["id"], status=["ready"])
    active = db.get_active_sessions(project["id"])
    supply = len(ready) + len(active)

    return supply < project["max_parallel_sessions"]
```

#### Phase 6: apply_planner_output

```python
def apply_planner_output(db, project):
    """将 Planner 产出的 Objective 写入数据库。"""
    latest = db.get_latest_planner_run(project["id"])
    if not latest or latest["status"] != "completed" or latest["applied_at"]:
        return

    plan = parse_planner_output(latest["plan_output"])

    for obj_def in plan.get("objectives", []):
        # 校验必填字段
        assert obj_def.get("id"), "Objective must have id"
        assert obj_def.get("title"), "Objective must have title"
        assert obj_def.get("description"), "Objective must have description"
        assert obj_def.get("acceptance_criteria"), "Objective must have acceptance_criteria"

        # 检查不重复
        if db.get_objective(obj_def["id"]):
            continue

        db.create_objective({
            "id": obj_def["id"],
            "project_id": project["id"],
            "phase_id": obj_def.get("phase_id"),
            "worker_id": obj_def.get("worker_id"),
            "title": obj_def["title"],
            "description": obj_def["description"],
            "acceptance_criteria": json.dumps(obj_def["acceptance_criteria"]),
            "path_scope": json.dumps(obj_def.get("path_scope", [])),
            "depends_on": json.dumps(obj_def.get("depends_on", [])),
            "context_refs": json.dumps(obj_def.get("context_refs", [])),
            "status": "todo",
            "priority": obj_def.get("priority", 0),
            "session_budget": json.dumps(obj_def.get("session_budget")) if obj_def.get("session_budget") else None,
        })

    db.update_planner_run(latest["id"], {"applied_at": now()})
    db.emit_event(project["id"], "plan_applied", {
        "planner_run_id": latest["id"],
        "objectives_added": len(plan.get("objectives", [])),
    })
```

#### Phase 7: dispatch_ready_objectives

```python
def dispatch_ready_objectives(db, project):
    """为 ready 状态的 objective 启动 session。"""
    ready = db.get_ready_objectives(project["id"],
        max_count=project["max_parallel_sessions"])

    for obj in ready:
        if not can_start_new_session(db, project, obj):
            continue

        # 选择 Worker 和 Agent
        worker = db.get_worker(obj["worker_id"]) if obj["worker_id"] else get_default_worker(db)
        agent = select_agent(db, worker, obj)

        # 创建 worktree
        branch = f"wt/{obj['id']}"
        worktree = ensure_worktree(project, obj["id"], branch)

        # 计算 session budget
        budget = compute_session_budget(project, obj)

        # 生成 prompt
        prompt = build_session_prompt(db, project, obj, worker, budget)

        # 渲染 agent 命令
        cmd = render_agent_command(agent, prompt, worktree)

        # 启动进程
        log_file = f"runtime/projects/{project['id']}/logs/session-{obj['id']}.log"
        process = subprocess.Popen(
            cmd, cwd=worktree,
            stdout=open(log_file, "w"), stderr=subprocess.STDOUT
        )

        # 更新数据库
        session_id = db.create_session({
            "objective_id": obj["id"],
            "project_id": project["id"],
            "agent_id": agent["id"],
            "status": "running",
            "pid": process.pid,
            "budget": json.dumps(budget),
            "prompt": prompt,
            "log_file": log_file,
        })

        db.update_objective(obj["id"], {
            "status": "active",
            "branch": branch,
            "worktree": worktree,
        })

        db.emit_event(project["id"], "session_started", {
            "session_id": session_id,
            "objective_id": obj["id"],
            "agent_id": agent["id"],
            "pid": process.pid,
        })
```

### 5.2 Planner (`scripts/planner.py`)

替代原 `run_coordinator.py`。

**Planner Prompt 模板** (`templates/planner.md`)：

```markdown
# 角色

你是 ForgeFlow Planner，负责为项目规划下一批工作目标（Objective）。

# 当前项目状态

## 项目信息
- 项目：{project.name}
- 当前目标：{goal.title} — {goal.description}
- 当前里程碑：{milestone.title} — {milestone.description}
- 当前阶段：{phase.title} — {phase.description}

## 已完成的 Objective
{completed_objectives_summary}

## 当前活跃的 Objective
{active_objectives_summary}

## 项目文件（用于理解上下文）
{project_files_content}

# 流控配置

- scope_level: {scope_level}
- 每个 Objective 预期产出: {expected_commits} 个 commit
- 每个 Objective 描述的粒度应该是：{scope_description}

# 你的任务

基于当前阶段（{phase.title}）的目标和已完成的工作，规划接下来 1-3 个 Objective。

## 要求

1. 每个 Objective 必须有明确的、可验证的验收标准（acceptance_criteria）
2. Objective 粒度应符合 scope_level = {scope_level} 的要求
3. 不要拆得过细（如"创建单个文件"），Agent 会自己决定实现细节
4. 描述应聚焦于"达成什么结果"，而非"执行什么步骤"
5. path_scope 要合理划分，避免不同 Objective 间的路径冲突
6. 如果当前 Phase 的目标已基本完成，输出空列表并说明原因

## 输出格式

严格输出以下 YAML，不要输出其他内容：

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
      - "src/module/existing.py"
    worker_id: "implementer"
    priority: 0
    session_budget:  # 可选，覆盖项目默认值
      max_commits: 5
      max_minutes: 30
```
```

**Planner 执行逻辑**：

```python
def start_planner(db, project):
    """启动 Planner 进程。"""
    # 收集上下文
    goal = db.get_active_goal(project["id"])
    milestone = db.get_active_milestone(project["id"])
    phase = db.get_active_phase(project["id"])
    completed = db.list_objectives(project["id"], status=["done"])
    active = db.list_objectives(project["id"], status=["active"])

    # 读取项目文件
    project_files = read_project_context_files(project)

    # 渲染 prompt
    scope_config = json.loads(project["session_defaults"] or "{}")
    scope_level = scope_config.get("scope_level", "medium")

    prompt = render_planner_prompt(
        project=project,
        goal=goal,
        milestone=milestone,
        phase=phase,
        completed_objectives=completed,
        active_objectives=active,
        project_files=project_files,
        scope_level=scope_level,
    )

    # 选择 planner agent（使用固定配置或默认 agent）
    agent = db.get_agent("planner-agent") or db.list_agents()[0]
    cmd = render_agent_command(agent, prompt)

    log_file = f"runtime/projects/{project['id']}/logs/planner-{timestamp()}.log"
    process = subprocess.Popen(cmd, stdout=open(log_file, "w"), stderr=subprocess.STDOUT)

    db.create_planner_run({
        "project_id": project["id"],
        "status": "running",
        "pid": process.pid,
        "objective": prompt,
        "log_file": log_file,
    })
```

### 5.3 Session Prompt 构建 (`scripts/build_session_prompt.py`)

这是 Agent 收到的实际工作 prompt。**关键设计：告诉 Agent 它在一个 Session 中，可以自主迭代。**

```markdown
# 工作会话

你正在一个 ForgeFlow 工作会话中。你的任务是自主完成以下目标。

## 目标

**{objective.title}**

{objective.description}

## 验收标准

{acceptance_criteria_list}

## 工作范围

你只能修改以下路径内的文件：
{path_scope_list}

## 参考文件

在开始工作前，请先阅读以下文件以了解上下文：
{context_refs_list}

## 会话规则

1. **自主迭代**：你可以在本次会话中进行多次修改和提交。不需要等待外部反馈。
2. **每完成一个有意义的步骤就提交**：用 git commit 记录你的进展。每次提交应该是一个可编译/可运行的状态。
3. **提交信息要清晰**：说明这次提交完成了什么、为什么这么做。
4. **会话预算**：本次会话最多 {budget.max_commits} 个提交，{budget.max_minutes} 分钟。请合理规划工作。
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
```

### 5.4 Worker-Agent 选择 (`scripts/agent_selector.py`)

```python
def select_agent(db, worker, objective):
    """根据 Worker 策略选择执行 Agent。"""
    if worker["strategy_mode"] == "fixed":
        agent = db.get_agent(worker["strategy_fixed_agent"])
        if agent and agent["enabled"]:
            return agent
        raise RuntimeError(f"Fixed agent {worker['strategy_fixed_agent']} not available")

    if worker["strategy_mode"] == "auto":
        # 按优先级尝试
        priority_list = json.loads(worker["strategy_agent_priority"] or "[]")
        for agent_id in priority_list:
            agent = db.get_agent(agent_id)
            if agent and agent["enabled"]:
                return agent

        # 兜底：选择任意可用 agent
        agents = db.list_agents(enabled_only=True)
        if agents:
            return agents[0]

        raise RuntimeError("No available agents")


def render_agent_command(agent, prompt, worktree=None):
    """渲染 Agent 命令。"""
    template = agent["command_template"]

    # 将 prompt 写入临时文件
    prompt_file = write_temp_prompt(prompt)

    cmd = template.replace("{prompt_file}", prompt_file)
    cmd = cmd.replace("{prompt}", prompt)  # 内联模式
    if worktree:
        cmd = cmd.replace("{worktree}", worktree)

    # 解析为命令列表
    return shlex.split(cmd)
```

### 5.5 自动审查 (`scripts/auto_review.py`)

```python
def auto_review_checkpoint(checkpoint, objective, project):
    """自动审查单个 checkpoint。"""
    repo_root = resolve_path(project["repo_root"])
    files_changed = json.loads(checkpoint["files_changed"])
    scope = json.loads(objective["path_scope"]) if objective["path_scope"] else None
    integrator_only = json.loads(project["integrator_only_patterns"]) if project["integrator_only_patterns"] else []

    # 检查 1：文件在 path_scope 内
    if scope:
        out_of_scope = [f for f in files_changed if not in_scope(f, scope)]
        if out_of_scope:
            return {
                "status": "rejected",
                "note": f"Files out of scope: {out_of_scope}"
            }

    # 检查 2：未修改 integrator_only 文件
    for f in files_changed:
        if matches_any_pattern(f, integrator_only):
            return {
                "status": "needs_human",
                "note": f"Modified integrator-only file: {f}"
            }

    # 检查 3：commit 不为空
    if not files_changed:
        return {
            "status": "rejected",
            "note": "Empty commit"
        }

    return {"status": "approved", "note": "Auto-approved"}
```

---

## 六、Admin API 设计

### 6.1 统一入口 `admin/backend/src/main.py`

所有 API 直接操作 SQLite，废弃 YAML 文件读写。

### 6.2 API 端点

```
# 项目管理
GET    /api/projects                    → 项目列表
POST   /api/projects                    → 创建项目
PUT    /api/projects/{id}               → 更新项目
DELETE /api/projects/{id}               → 删除项目（不删仓库）

# 目标管理
GET    /api/projects/{id}/goals         → 目标层次（goal + milestones + phases）
PUT    /api/projects/{id}/goals         → 更新目标层次

# Objective
GET    /api/projects/{id}/objectives    → Objective 列表（支持 ?status=ready,active 过滤）
POST   /api/projects/{id}/objectives    → 手动创建 Objective
PUT    /api/objectives/{id}             → 更新 Objective
DELETE /api/objectives/{id}             → 删除 Objective

# Session
GET    /api/projects/{id}/sessions      → Session 列表
GET    /api/sessions/{id}               → Session 详情（含 checkpoints）
GET    /api/sessions/{id}/log           → Session 日志（流式）
POST   /api/sessions/{id}/cancel        → 取消 Session

# Agent & Worker
GET    /api/agents                      → Agent 列表
POST   /api/agents                      → 创建 Agent
PUT    /api/agents/{id}                 → 更新 Agent
GET    /api/workers                     → Worker 列表
POST   /api/workers                     → 创建 Worker
PUT    /api/workers/{id}                → 更新 Worker

# Dashboard
GET    /api/projects/{id}/snapshot      → 项目全景快照（聚合所有数据）
GET    /api/projects/{id}/board         → 看板 Markdown（动态生成）
GET    /api/projects/{id}/events        → 事件流（支持 ?since=&type= 过滤）

# 流控
GET    /api/projects/{id}/flow-config   → 当前流控配置
PUT    /api/projects/{id}/flow-config   → 更新流控配置

# Planner
GET    /api/projects/{id}/planner-runs  → Planner 运行历史
POST   /api/projects/{id}/planner/trigger → 手动触发 Planner
```

### 6.3 Snapshot 响应结构

```json
{
    "project": {
        "id": "huanjie-2",
        "name": "幻界 2.0",
        "goal": { "title": "...", "description": "..." },
        "milestone": { "title": "...", "status": "active" },
        "phase": { "title": "...", "status": "active" }
    },
    "flow_config": {
        "scope_level": "medium",
        "max_commits_per_session": 5,
        "max_minutes_per_session": 30,
        "max_parallel_sessions": 2
    },
    "objectives": {
        "summary": { "todo": 2, "ready": 1, "active": 1, "done": 5, "failed": 0 },
        "items": [...]
    },
    "sessions": {
        "active": [...],
        "recent": [...]
    },
    "pipeline_state": "active",
    "events": [...]
}
```

---

## 七、目录结构

重构后的目录结构：

```
ForgeFlow/
├── forgeflow/                    # 核心 Python 包
│   ├── __init__.py
│   ├── db.py                     # SQLite 数据层
│   ├── models.py                 # 数据模型定义
│   ├── config.py                 # 配置加载（环境变量、路径解析）
│   └── utils.py                  # 通用工具（路径、Git 操作）
│
├── scripts/                      # 可执行脚本
│   ├── supervisor.py             # V2 Supervisor 主循环
│   ├── planner.py                # Planner 调用逻辑
│   ├── dispatch.py               # Session 调度（worktree + prompt + agent）
│   ├── auto_review.py            # Checkpoint 自动审查
│   ├── agent_selector.py         # Worker → Agent 选择
│   ├── migrate_v1.py             # V1 → V2 数据迁移
│   └── init_db.py                # 数据库初始化 + 种子数据
│
├── templates/                    # Prompt 模板
│   ├── planner.md                # Planner prompt
│   ├── session-worker.md         # Worker session prompt
│   ├── session-integrator.md     # Integrator session prompt
│   └── session-researcher.md     # Researcher session prompt
│
├── admin/
│   ├── backend/
│   │   └── src/
│   │       ├── main.py           # FastAPI 统一入口
│   │       ├── routes/           # API 路由
│   │       │   ├── projects.py
│   │       │   ├── objectives.py
│   │       │   ├── sessions.py
│   │       │   ├── agents.py
│   │       │   ├── dashboard.py
│   │       │   └── flow_config.py
│   │       └── services/         # 业务逻辑
│   │           ├── snapshot.py
│   │           └── board.py
│   └── frontend/                 # React 前端（复用现有）
│
├── runtime/                      # 运行时数据（.gitignore）
│   ├── forgeflow.db              # SQLite 数据库
│   └── projects/
│       └── {project-id}/
│           └── logs/             # Session / Planner 日志
│
├── projects/                     # 项目配置（保留向后兼容，迁移后可删）
├── tests/
├── pyproject.toml
├── .gitignore
└── README.md
```

---

## 八、实施阶段

### Phase 1：数据层（预计 1 个 Session）

**Objective**: 实现 SQLite 数据层和数据库初始化

**交付物**：
- `forgeflow/db.py` — 完整的数据库操作模块
- `forgeflow/models.py` — 数据模型
- `forgeflow/config.py` — 配置管理
- `scripts/init_db.py` — 数据库初始化脚本
- `scripts/migrate_v1.py` — V1 数据迁移脚本
- 单元测试

**验收标准**：
- `python scripts/init_db.py` 可以创建完整的 schema
- 所有 CRUD 方法有对应的单元测试
- V1 迁移脚本可以将现有 YAML 数据导入 SQLite

### Phase 2：核心调度（预计 2 个 Session）

**Objective**: 实现 Supervisor V2 主循环

**交付物**：
- `scripts/supervisor.py` — V2 主循环（覆写现有文件）
- `scripts/dispatch.py` — Session 调度
- `scripts/auto_review.py` — Checkpoint 审查
- `scripts/agent_selector.py` — Agent 选择

**验收标准**：
- Supervisor 可以启动并轮询数据库
- 能够调度 ready 状态的 Objective 为 Session
- Session 完成后能够自动审查并合并
- path_scope 冲突检测正常工作

### Phase 3：Planner（预计 1 个 Session）

**Objective**: 实现 Planner 替代 Coordinator

**交付物**：
- `scripts/planner.py` — Planner 调用逻辑
- `templates/planner.md` — Planner prompt 模板
- Planner 输出解析和 Objective 创建逻辑

**验收标准**：
- Planner 可以根据当前项目状态生成 Objective
- 生成的 Objective 符合 scope_level 配置
- Objective 可以被 Supervisor 正常调度

### Phase 4：Session Prompt 与模板（预计 1 个 Session）

**Objective**: 实现 Session 级别的 Prompt 生成

**交付物**：
- `templates/session-worker.md` — Worker session prompt
- `templates/session-integrator.md` — Integrator prompt
- `templates/session-researcher.md` — Researcher prompt
- Prompt 构建逻辑（集成在 `scripts/dispatch.py` 中）

**验收标准**：
- 生成的 prompt 包含 Objective 描述、验收标准、path_scope、budget
- Agent 根据 prompt 可以自主迭代并输出 SESSION_SUMMARY
- SESSION_SUMMARY 可以被 Supervisor 正确解析

### Phase 5：Admin API 重构（预计 1 个 Session）

**Objective**: Admin API 全部切换到 SQLite

**交付物**：
- `admin/backend/src/main.py` 重写
- API 路由模块
- Snapshot 生成逻辑

**验收标准**：
- 所有端点正常工作
- Snapshot 包含完整的项目状态
- 流控配置可通过 API 读写

### Phase 6：前端适配（预计 1 个 Session）

**Objective**: 前端适配 V2 API

**交付物**：
- 项目切换、新建功能
- Objective 列表和详情视图
- Session 监控视图
- 流控配置界面

**验收标准**：
- 可以查看和管理多个项目
- 可以查看 Objective 状态和 Session 日志
- 可以调整流控参数

---

## 九、关键设计决策

### 决策 1：Objective 的 status 为什么没有 `review`？

V1 中 `review` 状态需要人工判断。V2 中：
- Checkpoint 级别的审查是自动的（path_scope、integrator_only 检查）
- Objective 级别的验收由 Agent 自己在 SESSION_SUMMARY 中判断
- 如果自动审查发现问题，通过 event 通知人工介入，而非阻塞流水线

这符合"Agent 自驱动"的设计目标。

### 决策 2：Agent 如何知道验收标准是否满足？

Agent 在 Session 内自主判断。这依赖于 **验收标准写得足够具体和可验证**。Planner 的 prompt 中强制要求验收标准必须是"可检验的条件"（如"文件 X 存在且包含 Y"），而非模糊描述（如"代码质量好"）。

### 决策 3：Session 超时后怎么办？

1. Supervisor 发送 SIGTERM 给 Agent 进程
2. 等待 30 秒 graceful shutdown
3. 如果仍未退出，发送 SIGKILL
4. 读取 worktree 中已有的 commit 作为 checkpoint
5. 标记 Session 为 `timeout`
6. 如果有部分 checkpoint 通过审查，Objective 标记为 `partial`（等价于 `todo`，下次会重新调度）

### 决策 4：一个 Objective 失败后是否自动重试？

不自动重试。原因：
- 失败通常意味着目标描述不清晰或超出 Agent 能力
- 自动重试大概率再次失败，浪费 token
- 标记为 `failed`，等待 Planner 下次运行时重新评估

可以通过 Admin UI 手动将 `failed` 改回 `todo` 触发重试。

### 决策 5：path_scope 冲突如何处理？

与 V1 相同的逻辑：两个 Objective 的 path_scope 有交集时，不能同时调度 Session。Planner 在生成 Objective 时应尽量避免 path_scope 重叠。Supervisor 在调度时做最终检查。

### 决策 6：如何保持向后兼容？

Phase 1 的迁移脚本会将 V1 的所有数据导入 SQLite。迁移完成后：
- 旧 `scripts/` 改名为 `scripts_v1/` 保留一周作为回退方案
- 旧 `runtime/projects/*/tasks.yaml` 等文件保留但不再读写
- 确认稳定后删除旧文件

---

## 十、.gitignore 规则

```gitignore
# Runtime data
runtime/forgeflow.db
runtime/forgeflow.db-wal
runtime/forgeflow.db-shm
runtime/projects/*/logs/

# Python
__pycache__/
*.pyc
.venv/

# Node
node_modules/
dist/

# IDE
.idea/
.vscode/

# OS
.DS_Store

# Keep directory structure
!runtime/.gitkeep
!runtime/projects/.gitkeep
```

---

## 十一、配置与环境变量

```bash
# 必需
FORGEFLOW_ROOT=/path/to/ForgeFlow          # ForgeFlow 根目录

# 可选
FORGEFLOW_DB=runtime/forgeflow.db          # 数据库路径（相对于 FORGEFLOW_ROOT）
FORGEFLOW_LOG_LEVEL=INFO                   # 日志级别
FORGEFLOW_POLL_SECONDS=20                  # Supervisor 轮询间隔
FORGEFLOW_PLANNER_COOLDOWN=300             # Planner 冷却时间（秒）
```

---

## 十二、测试策略

```
tests/
├── test_db.py                # DB CRUD 操作测试
├── test_supervisor.py        # Supervisor 各 Phase 逻辑测试
├── test_planner.py           # Planner 输出解析测试
├── test_auto_review.py       # 自动审查规则测试
├── test_agent_selector.py    # Agent 选择逻辑测试
├── test_dispatch.py          # Session 调度测试
├── test_flow_control.py      # 流控逻辑测试
└── fixtures/
    ├── sample.db             # 预填充的测试数据库
    └── planner_outputs/      # Planner 输出样本
```

每个模块的测试应覆盖：
- 正常路径（happy path）
- 边界条件（空列表、全部完成、全部失败）
- 并发安全（多个 Session 同时完成）
- 数据一致性（事务回滚）

---

*本文档供执行开发的 Agent 直接参考。如有疑问，参照本文档中的设计决策章节；如有冲突，以本文档为准。*
