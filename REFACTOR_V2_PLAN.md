# ForgeFlow V2 激进重构计划

> 状态：设计阶段  
> 基于分支：`feature/v2-sqlite-architecture` (commit `0b66d22`)  
> 当前 `main` 与 `feature/v2-sqlite-architecture` 的对比分析已完成

---

## 一、现状诊断

### 1.1 核心问题："两层皮"架构

`feature/v2-sqlite-architecture` 分支在 admin 控制平面做了很重的 V2 设计（SQLite + Worker-Agent + Loop Stage），但**核心调度层 `scripts/` 完全未动**：

- `supervisor.py` 仍然只读 `tasks.yaml`，不认识 `Worker` 和 `Agent`
- `run_agent.py` 仍然硬编码调用 `claude` 和 `codex` CLI
- `dispatch_task.py` 仍然按旧角色（`claude_worker`/`codex_worker`）生成 prompt

**结果**：dashboard 里配置的 Agent、Worker 策略、Loop Stage 对 Supervisor 完全不可见。V2 成了 admin 层的"演示功能"。

### 1.2 路径硬编码：换机器即失效

`projects/huanjie-2.yaml` 中写死了绝对路径：

```yaml
repo_root: /Users/roganic/Desktop/project/agent-workspace/magic/huanjie-2
worktrees_root: /Users/roganic/Desktop/project/agent-workspace/magic/huanjie-2-worktrees
```

这导致该分支在当前机器（`Documents/ObsidianVault/...`）上无法直接使用，也违背了"换台电脑从 GitHub 拉下来就能工作"的目标。

### 1.3 `.gitignore` 规则丢失关键保护

V2 分支重写了 `.gitignore`，但**删除了对 `runtime/projects/*` 的精细规则**：

```gitignore
# 原规则（已丢失）
runtime/projects/*/dispatch/*
!runtime/projects/*/dispatch/.gitkeep
runtime/projects/*/runs/*
!runtime/projects/*/runs/.gitkeep
...
```

这会导致运行时生成的日志、lock、plan 文件被意外提交到 Git，仓库体积膨胀。

### 1.4 前端缺乏项目生命周期管理

V2 前端头部写死"幻界 2.0"，没有：
- 切换项目
- 新建项目
- 载入已有项目
- 清除运行时缓存

但 `projects/` 目录的设计天然支持多项目，前端能力没有跟上。

---

## 二、重构目标

### 2.1 总体目标

将 ForgeFlow 从"YAML 文件驱动 + 硬编码 CLI 调用"升级为：

> **SQLite 单一事实来源 + Worker-Agent 动态映射 + 原生多项目 + 完全去耦合路径**

### 2.2 四项核心原则

1. **SQLite 是唯一事实来源**
   - 废弃 `tasks.yaml`、`board.md`、`reviews.md`、散落在 `runs/` 的 JSON 文件
   - 所有运行态数据（任务、执行记录、审查日志、事件流）统一进 SQLite

2. **Worker-Agent 架构端到端落地**
   - Supervisor 不再硬编码 `claude`/`codex`
   - 根据 Worker 的 `dispatch_strategy` 动态选择 Agent，渲染命令模板后执行

3. **原生多项目支持**
   - 废弃 `FORGEFLOW_PROJECT=huanjie-2` 环境变量切换模式
   - Supervisor 同时轮询多个项目，各自独立调度

4. **路径完全去耦合**
   - `projects/*.yaml` 中只写相对路径（相对于 `FORGEFLOW_ROOT`）
   - 换机器后只要保持目录相对位置不变，直接可用

---

## 三、新架构设计

### 3.1 数据层：SQLite Schema

```sql
-- 项目表：替代 projects/*.yaml
CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    repo_root TEXT NOT NULL,        -- 相对路径，如 "../幻界2.0"
    worktrees_root TEXT NOT NULL,   -- 相对路径，如 "../幻界2.0-worktrees"
    integrator_only_patterns TEXT,  -- JSON 数组
    max_parallel INTEGER DEFAULT 2,
    enabled INTEGER DEFAULT 1,
    created_at TEXT,
    updated_at TEXT
);

-- Agent 表：实际 CLI 工具
CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cli_command TEXT NOT NULL,
    command_template TEXT NOT NULL, -- 如 "claude -p {prompt}"
    enabled INTEGER DEFAULT 1,
    env TEXT, -- JSON
    health_status TEXT,
    last_health_check TEXT
);

-- Worker 表：逻辑角色
CREATE TABLE workers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    strategy_mode TEXT DEFAULT 'fixed', -- 'fixed' | 'auto'
    strategy_fixed_agent TEXT,
    strategy_agent_priority TEXT, -- JSON list
    strategy_content_rules TEXT   -- JSON
);

-- Loop Stage 表：研发流程环节
CREATE TABLE loop_stages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    sort_order INTEGER DEFAULT 0,
    enabled INTEGER DEFAULT 1,
    config TEXT -- JSON: path_scope, notes, depends_on 等
);

-- Task 表：替代 tasks.yaml
CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    stage_id TEXT,
    title TEXT NOT NULL,
    status TEXT DEFAULT 'todo', -- todo | ready | in_progress | review | blocked | merged
    worker_id TEXT,
    path_scope TEXT, -- JSON
    depends_on TEXT, -- JSON
    notes TEXT,      -- JSON
    branch TEXT,
    worktree TEXT,
    review_decision TEXT,
    merged_commit TEXT,
    created_at TEXT,
    updated_at TEXT
);

-- Run 表：替代 runs/*.json
CREATE TABLE runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    agent_id TEXT,
    status TEXT,
    pid INTEGER,
    log_file TEXT,
    prompt TEXT,
    started_at TEXT,
    finished_at TEXT,
    merged_at TEXT,
    merged_commit TEXT,
    error_message TEXT
);

-- Event 表：替代 events.jsonl
CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT,
    type TEXT NOT NULL,
    timestamp TEXT,
    payload TEXT -- JSON
);

-- Review 表：替代 reviews.md
CREATE TABLE reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    status TEXT,
    note TEXT,
    created_at TEXT
);
```

### 3.2 调度层：Supervisor V2

重写 `scripts/supervisor_v2.py`，核心循环：

```python
while True:
    for project in db.list_active_projects():
        refresh_finished_runs(project.id)
        process_review_queue(project.id)
        unlock_ready_tasks(project.id)
        
        if coordinator_needed(project.id):
            start_coordinator(project.id)
            apply_coordinator_plan(project.id)
        
        ready = next_ready_tasks(project.id, max_parallel=project.max_parallel)
        for task in ready:
            dispatch(task)
    
    time.sleep(poll_seconds)
```

**dispatch 关键变化**：

```python
def dispatch(task):
    worker = db.get_worker(task.worker_id)
    agent_id = select_agent(worker, task)  -- 按 strategy 选 Agent
    agent = db.get_agent(agent_id)
    
    cmd = render_command(agent.command_template, task)
    build_prompt(task)
    
    process = subprocess.Popen(cmd, cwd=task.worktree, ...)
    db.insert_run(task_id=task.id, agent_id=agent_id, pid=process.pid, ...)
```

### 3.3 Admin 层整合

将 `feature/v2-sqlite-architecture` 中 admin backend 的代码统一为**直接操作上述 SQLite 数据库**：

- `GET /api/v2/projects` → 读 `projects` 表
- `POST /api/v2/projects` → 创建项目，同时生成业务仓库的 `.forgeflow/project.yaml`
- `PUT /api/v2/projects/{id}` → 更新项目配置
- `DELETE /api/v2/projects/{id}` → 删除项目配置（不删仓库）
- `GET /api/v2/agents` / `workers` / `loop/stages` → 对应表 CRUD
- `GET /snapshot?project={id}` → 从 SQLite 聚合动态生成
- `GET /board?project={id}` → 从 `tasks` 表实时生成 Markdown

### 3.4 前端项目生命周期管理

头部组件设计：

```
┌─────────────────────────────────────────────────────────┐
│  ForgeFlow  ▼  [幻界 2.0]  +  [⚙️]  [🔄 刷新]  [🗑️ 清除缓存] │
└─────────────────────────────────────────────────────────┘
```

下拉菜单功能：
- **项目列表**：从 `/api/v2/projects` 获取，点击切换当前激活项目
- `---`
- **➕ 新建项目**：弹窗输入 slug、名称、相对路径，后端生成配置
- **📂 载入本地项目**：输入已有 `projects/{slug}.yaml` 的 slug，校验后激活
- **🗑️ 清除缓存**：调用 `DELETE /api/v2/projects/{id}/runtime-cache`，清空该项目的 `tasks`、`runs`、`events`、`reviews`（不影响 Git 仓库）

---

## 四、兼容性：已完成的 Task 怎么办？

### 4.1 100% 安全的部分

- **Git 合并历史**：全部在业务项目仓库（`幻界2.0`）中，ForgeFlow 重构不影响
- **代码文件**：旧 `scripts/` 逻辑可作为参考备份

### 4.2 需要迁移的部分

通过一次性脚本 `scripts/migrate_v1_to_v2.py` 完成：

| V1 数据 | V2 去向 | 迁移方式 |
|--------|--------|---------|
| `projects/huanjie-2.yaml` | `projects` 表 | 解析插入，绝对路径转为相对路径 |
| `runtime/projects/*/tasks.yaml` | `tasks` 表 | 逐条插入，状态保留 |
| `runtime/projects/*/runs/*.json` | `runs` 表 | 逐条插入 |
| `runtime/projects/*/runs/events.jsonl` | `events` 表 | 逐行解析插入 |
| `runtime/projects/*/reviews.md` | `reviews` 表 | Markdown 解析后按条插入 |
| `runtime/agents.yaml` / `agents_v2.yaml` | `agents` 表 | 解析插入 |
| `runtime/workers.yaml` | `workers` 表 | 解析插入 |
| `runtime/loop_config.yaml` | `loop_stages` 表 | 解析插入 |

### 4.3 可以废弃的部分

- `runtime/projects/*/board.md` → 由后端从 `tasks` 表动态生成
- `runtime/projects/*/dispatch/*.md` → 历史 prompt 无需保留，新的 prompt 临时生成并存入 `runs.prompt`
- `runtime/projects/*/plans/*.yaml` → 存入 `events` 表或 `tasks` 的 plan 字段

### 4.4 平滑迁移步骤

1. **冻结运行**：停止 Supervisor，确保没有 `in_progress` 任务
2. **执行迁移**：`python scripts/migrate_v1_to_v2.py`
3. **验证数据**：对比 task 数量、merged 状态、review 记录
4. **启动 V2**：`python scripts/supervisor_v2.py`
5. **稳定后清理**：删除 V1 的 YAML/JSONL 文件

---

## 五、实施阶段

### Phase 1：Schema 与迁移脚本
- [ ] 设计并固化 SQLite Schema
- [ ] 实现 `forgeflow/db.py`（连接、初始化、基础 CRUD）
- [ ] 实现 `scripts/migrate_v1_to_v2.py`
- [ ] 在当前环境跑通迁移，验证数据完整性

### Phase 2：核心调度层重写
- [ ] 实现 `scripts/supervisor_v2.py`
- [ ] 实现 `scripts/dispatch_v2.py`（Worker → Agent 映射、命令模板渲染）
- [ ] 实现 `scripts/run_agent_v2.py`
- [ ] 保留旧 `scripts/` 作为 `scripts_v1/` 备份

### Phase 3：Admin Backend 整合
- [ ] 将现有 `admin/backend/src/main.py` 和 `main_v2.py` 统一为单一入口
- [ ] 所有 API 直接操作 SQLite
- [ ] 实现 `/api/v2/projects` 的完整 CRUD
- [ ] 实现 `/snapshot`、`/board` 的动态生成

### Phase 4：前端项目生命周期 UI
- [ ] 头部组件：项目切换、新建、载入、清除缓存
- [ ] 项目配置页面
- [ ] Agent / Worker / Loop Stage 配置页面
- [ ] Board / Task / Run 监控页面

### Phase 5：收尾与清理
- [ ] 修复 `.gitignore`
- [ ] 删除 `scripts_v1/`
- [ ] 更新 `README.md` 和 `AGENTS.md`
- [ ] 合并 `feature/v2-sqlite-architecture` 到 `main`

---

## 六、关键决策记录

### 决策 1：是否保留 `tasks.yaml` 作为 SQLite 的镜像？
**结论：不保留。**  
理由：双写会带来一致性问题。前端和 Supervisor 都直接读写 SQLite，board/reviews 由后端实时生成。

### 决策 2：多项目是"同时轮询"还是"单项目激活"？
**结论：同时轮询。**  
Supervisor V2 的循环会遍历所有 `enabled=1` 的项目，各自独立调度。前端可以"激活"某个项目用于展示，但不影响 Supervisor 的后台行为。

### 决策 3：Agent 命令模板如何设计？
**结论：字符串模板 + 变量替换。**  
示例：
```yaml
command_template: "claude --dangerously-skip-permissions -p {prompt}"
```
运行时替换 `{prompt}`、`{worktree}`、`{task_id}` 等变量。这样新增 Agent（如未来的 GPT-5 CLI）无需改代码，只需在 dashboard 里新增一条配置。

### 决策 4：Loop Stage 和 Task 的关系？
**结论：Loop Stage 是"模板"，Task 是"实例"。**  
- `loop_stages` 定义项目的标准研发流程（如：需求分析 → 代码实现 → 审查 → 合并）
- 当需要执行时，由 Coordinator 或用户手动"实例化"为 `tasks` 表中的具体任务
- 一个 Stage 可以实例化出多个 Task（如多个并行的"代码实现"任务）

---

## 七、风险与应对

| 风险 | 应对 |
|------|------|
| 迁移脚本有 bug，导致历史任务状态丢失 | 迁移前备份整个 `runtime/` 目录；迁移后做数据校验 |
| Supervisor V2 初期不稳定 | 保留 V1 脚本作为快速回退方案 |
| SQLite 并发写入冲突 | 所有 DB 操作通过统一模块，使用连接级锁或 WAL 模式 |
| 前端改动量过大 | 复用 `feature/v2-sqlite-architecture` 中已有的 1800+ 行前端代码 |

---

*文档创建时间：2026-03-29*  
*下一步：确认本计划后，开始实施 Phase 1*
