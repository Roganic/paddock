# Paddock Harness Specification

> 本文档基于 [Natural-Language Agent Harnesses](https://arxiv.org/abs/2603.25723) 论文的框架，显式定义 Paddock 的控制逻辑、契约和策略。
> 
> **目的**：让 Paddock 的 Harness 成为可阅读、可讨论、可实验、可改进的第一类对象。

---

## 1. Overview

Paddock 是一个面向工程交付的 Agent Harness，核心目标是让 AI agent 能够**可靠地、无人值守地**参与真实软件开发。

### 1.1 Design Philosophy

- **边界约束优于自由发挥**：Agent 必须在明确的 path_scope 内工作
- **预算控制优于无限重试**：Session 有明确的 commit 数和时间限制
- **渐进交付优于大爆炸**：每个 Objective 产生可合并的代码增量
- **人机协作优于全自动**：复杂决策点保留人工介入机制

### 1.2 Architecture at a Glance

```
┌─────────────────────────────────────────────────────────────────┐
│                         Paddock Harness                          │
├─────────────────────────────────────────────────────────────────┤
│  Control Policy (Supervisor 七阶段循环)                          │
│  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌────────────┐ │
│  │ Harvest │→│ Review  │→│  Merge  │→│ Unlock  │→│Plan Trigger│ │
│  └─────────┘ └─────────┘ └─────────┘ └─────────┘ └────────────┘ │
│       ↑                                              ↓           │
│       └──────────────────────────────────────────────┘           │
│                              ┌─────────┐   ┌─────────┐          │
│                              │  Apply  │←──│ Dispatch│          │
│                              └─────────┘   └─────────┘          │
├─────────────────────────────────────────────────────────────────┤
│  Role Definitions                                                │
│  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐                │
│  │ Planner │ │ Worker  │ │Reviewer │ │Integrator│               │
│  │ (规划者) │ │ (执行者) │ │ (审核者) │ │ (合并者)  │               │
│  └─────────┘ └─────────┘ └─────────┘ └─────────┘                │
├─────────────────────────────────────────────────────────────────┤
│  Contracts & State                                               │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐            │
│  │Objective │ │  Session │ │Checkpoint│ │  Event   │            │
│  └──────────┘ └──────────┘ └──────────┘ └──────────┘            │
└─────────────────────────────────────────────────────────────────┘
```

---

## 2. Contracts (显式契约)

### 2.1 Objective Contract

每个 Objective 必须包含以下字段：

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | 唯一标识符，kebab-case |
| `title` | string | 简短标题，≤ 50 字符 |
| `description` | string | 详细描述，说明要达成的结果而非步骤 |
| `acceptance_criteria` | string[] | 可验证的验收条件列表 |
| `path_scope` | string[] | glob 模式，限定可修改的文件路径 |
| `depends_on` | string[] | 前置 Objective ID 列表 |
| `context_refs` | string[] | 参考文件路径列表 |
| `worker_id` | string | 执行此任务的 Worker 角色 |
| `session_budget` | object | `{max_commits, max_minutes}` |

**示例**：
```yaml
id: implement-user-auth
title: 实现用户认证接口
description: |
  实现基于手机号+验证码的用户登录系统，包括：
  - 发送验证码接口
  - 验证登录接口
  - 错误处理和限流
acceptance_criteria:
  - "POST /api/auth/send-code 返回 200 并发送短信"
  - "POST /api/auth/verify-code 验证成功返回 token"
  - "单元测试覆盖所有分支"
path_scope:
  - "src/auth/**"
  - "tests/auth/**"
depends_on: ["setup-auth-db"]
context_refs:
  - "docs/api/auth.md"
  - "docs/architecture.md"
worker_id: implementer
session_budget:
  max_commits: 5
  max_minutes: 60
```

### 2.2 Session Summary Protocol

Agent 完成工作后必须输出以下格式的总结：

```yaml
---SESSION_SUMMARY---
status: completed | partial | blocked | failed
commits_made: <int>
acceptance_criteria_met:
  - criteria_1: true | false
  - criteria_2: true | false
summary: |
  简要总结完成的工作、遇到的问题。
needs_follow_up: true | false
follow_up_notes: |
  如果需要后续工作，说明具体需求。
out_of_scope_changes_needed: |
  如果需要修改 path_scope 外的文件，在此说明。
---END_SESSION_SUMMARY---
```

**解析规则**：
- Supervisor 通过正则提取 YAML 块
- `status` 决定 Objective 的下一步状态
- `commits_made` 必须 ≤ `session_budget.max_commits`
- 任意 `acceptance_criteria_met` 为 `false` 时，`status` 不能为 `completed`

### 2.3 Checkpoint Contract

每个 git commit 产生一个 Checkpoint：

| Field | Description |
|-------|-------------|
| `commit_hash` | git commit SHA |
| `parent_checkpoint` | 父 checkpoint ID（用于追踪 session 内的迭代）|
| `files_changed` | 变更文件列表 |
| `review_status` | `pending` / `passed` / `failed` |
| `review_notes` | 审核说明 |

---

## 3. Stage Structure (阶段结构)

Supervisor 采用**七阶段循环**，每轮默认间隔 20 秒。

### 3.1 Stage Transitions

```
                    ┌─────────────┐
         ┌──────────│   Harvest   │◄──────────────┐
         │          │  (收割结果)  │               │
         │          └──────┬──────┘               │
         │                 ↓                      │
         │          ┌─────────────┐               │
         │          │    Review   │               │
         │          │  (审核检查)  │               │
         │          └──────┬──────┘               │
         │                 ↓                      │
         │          ┌─────────────┐    passed    │
         │          │    Merge    │──────────────┘
         │          │  (合并代码)  │
         │          └──────┬──────┘
         │                 ↓
         │          ┌─────────────┐
         │          │   Unlock    │
         │          │ (解锁依赖)   │
         │          └──────┬──────┘
         │                 ↓
         │          ┌─────────────┐  ready < threshold
         │          │Plan Trigger │────────────────┐
         │          │ (触发规划)   │                │
         │          └──────┬──────┘                │
         │                 ↓                       │
         │          ┌─────────────┐                │
         │          │    Apply    │                │
         │          │ (应用计划)   │                │
         │          └──────┬──────┘                │
         │                 ↓                       │
         │          ┌─────────────┐                │
         └──────────│   Dispatch  │◄───────────────┘
                    │  (派发任务)  │
                    └─────────────┘
```

### 3.2 Stage Details

#### Stage 1: Harvest (收割)

**触发条件**：每轮循环开始

**职责**：
1. 扫描所有 `in_progress` 状态的 Session
2. 检查进程是否结束（通过 PID 检测）
3. 解析 `SESSION_SUMMARY`，更新 Objective 状态
4. 扫描 git log，创建新的 Checkpoint 记录

**输出**：更新后的 Objective 状态，新 Checkpoint

#### Stage 2: Review (审核)

**触发条件**：Objective 状态变为 `review`

**审核项**：
1. **Path Scope 检查**：所有变更文件必须在 `path_scope` 内
2. **Integrator-Only 检查**：不能修改受保护的文件（如架构文档、CI 配置）
3. **Verification 检查**：运行配置的验证命令，必须返回 0

**状态转换**：
- 全部通过 → `ready_to_merge`
- Path Scope 违规 → `blocked`
- 验证失败 → `blocked`
- 修改了 integrator-only 文件 → `needs_integrator_review`

#### Stage 3: Merge (合并)

**触发条件**：Objective 状态为 `ready_to_merge`

**操作**：
1. `git merge --no-ff {branch} -m "Auto-merge task '{id}'"`
2. 清理 worktree：`git worktree remove {worktree_path}`
3. 删除临时分支
4. Objective 状态设为 `merged`

**失败处理**：
- 合并冲突 → 标记为 `needs_integrator_review`

#### Stage 4: Unlock (解锁)

**触发条件**：每次循环

**逻辑**：
```python
for objective in todo_objectives:
    if all(dep.status == "merged" for dep in objective.depends_on):
        objective.status = "ready"
```

#### Stage 5: Plan Trigger (触发规划)

**触发条件**：`ready_objectives_count + active_objectives_count < min_ready_threshold`

**防抖动**：Cool down 时间（默认 300 秒）避免频繁触发

**操作**：
1. 启动 Planner Agent
2. 传入当前项目上下文（Goal / Milestone / Phase / 已完成 Objectives）
3. Planner 输出新的 Objectives YAML

#### Stage 6: Apply (应用计划)

**触发条件**：Planner 完成并输出有效 YAML

**操作**：
1. 解析 Planner 输出的 YAML
2. 验证 Objective ID 不重复
3. 写入数据库，`status = ready`
4. 发送 `objective_ready` 事件

#### Stage 7: Dispatch (派发)

**触发条件**：存在 `ready` 状态的 Objective，且有可用执行槽

**调度策略**：
1. 检查当前 `active_sessions` 数量 < `max_parallel`
2. 按 `priority` 排序 ready Objectives
3. 检查 `path_scope` 冲突：
   - 正在运行的 Session 的 path_scope 不能与新任务重叠
4. 为选中的 Objective：
   - 创建 git worktree
   - 渲染 prompt 文件
   - 启动 Agent 进程

---

## 4. Roles (角色定义)

### 4.1 Planner (规划者)

**职责**：理解高层目标，拆解为可执行的 Objectives

**输入**：
- Goal / Milestone / Phase 描述
- 已完成的 Objectives
- 项目上下文文件（README.md, AGENTS.md 等）

**输出**：1-3 个新的 Objectives YAML

**策略配置** (`session_defaults.scope_level`)：
| Level | 描述 | 预期 Commits |
|-------|------|-------------|
| `small` | 单一、聚焦的改动 | 1-2 |
| `medium` | 完整功能或模块 | 3-5 |
| `large` | 跨模块的架构性变更 | 5-10 |

**Prompt 模板**：`templates/planner.md`

### 4.2 Worker (执行者)

**职责**：在 Session 中自主完成 Objective

**约束**：
- 只能修改 `path_scope` 内的文件
- 必须在 `session_budget` 内完成
- 必须输出 `SESSION_SUMMARY`

**自主权限**：
- 可以执行多次 git commit
- 可以自主决定实现方案
- 可以调用测试命令验证

**Prompt 模板**：`templates/session-worker.md`

### 4.3 Reviewer (审核者)

**实现**：`supervisor.py` 中的 `auto_review_merge()` 函数

**职责**：自动检查 Checkpoint 是否符合合并标准

### 4.4 Integrator (合并者)

**人工角色**，处理以下情况：
- 合并冲突
- 修改了 integrator-only 文件
- 验证命令失败但判断为可接受

---

## 5. Failure Taxonomy (失败分类)

### 5.1 Failure Categories

| Category | Description | Recovery Strategy |
|----------|-------------|-------------------|
| `timeout` | Session 超过 `max_minutes` | 强制终止，标记 `failed` |
| `budget_exhausted` | Commits 超过 `max_commits` | 标记 `partial`，进入 review |
| `path_scope_violation` | 修改了范围外的文件 | 标记 `blocked`，可人工扩展 scope 后重试 |
| `integrator_only_violation` | 修改了受保护文件 | 标记 `needs_integrator_review` |
| `verification_failed` | 验证命令返回非 0 | 标记 `blocked`，可重试 |
| `blocked_by_dependency` | 前置 Objective 未完成 | 等待，状态保持 `todo` |
| `agent_error` | Agent 进程异常退出 | 标记 `failed`，可重试（最多 2 次）|
| `merge_conflict` | 自动合并失败 | 标记 `needs_integrator_review` |

### 5.2 Retry Strategy

**三层重试机制**：

1. **Automatic Retry** (最多 2 次)
   - 将失败原因注入 correction prompt
   - 重新创建 Session
   - 适用：`agent_error`, `verification_failed`

2. **Scope Extension Retry** (不消耗重试次数)
   - 如果失败原因是修改了安全路径外的文件（如 tests/, docs/）
   - 自动扩展 `path_scope` 后重试

3. **Human Escalation**
   - 超过重试次数 → `needs_integrator_review`
   - Integrator 在 Admin Dashboard 处理

---

## 6. State Semantics (状态语义)

### 6.1 Objective Lifecycle

```
┌─────────┐    ┌─────────┐    ┌─────────┐    ┌─────────┐
│   todo  │───→│  ready  │───→│  active │───→│ review  │
└─────────┘    └─────────┘    └─────────┘    └────┬────┘
     ↑              │              │               │
     │              │              │               ↓
     │              │              │          ┌─────────┐
     │              │              │          │ blocked │
     │              │              │          └────┬────┘
     │              │              │               │
     │              │              │               ↓ (integrator)
     │              │              │          ┌─────────┐
     │              │              └─────────→│ merged  │
     │              │                         └─────────┘
     │              │                               │
     └──────────────┴───────────────────────────────┘ (failed → retry)
```

### 6.2 State Definitions

| State | Description | Next States |
|-------|-------------|-------------|
| `todo` | 已创建，等待依赖完成 | `ready` |
| `ready` | 依赖已满足，等待调度 | `active` |
| `active` | 正在执行中 | `review`, `failed` |
| `review` | 执行完成，等待审核 | `merged`, `blocked`, `needs_integrator_review` |
| `merged` | 已合并到主分支 | - (终态) |
| `blocked` | 审核未通过，可重试 | `ready` (重试后) |
| `failed` | 执行失败，重试次数耗尽 | `needs_integrator_review` |
| `needs_integrator_review` | 需要人工介入 | `ready`, `merged` |

### 6.3 Durable State Artifacts

所有状态持久化存储在以下位置：

| Artifact | Location | Purpose |
|----------|----------|---------|
| Database | `runtime/paddock.db` | 核心状态，SQLite |
| Event Log | `events` 表 | 审计追踪 |
| Session Log | `runtime/projects/{id}/logs/*.log` | Agent 完整输出 |
| Prompt File | `runtime/projects/{id}/logs/*-prompt.md` | 渲染后的 prompt |
| Git Worktree | `{project}-wt/{objective-id}/` | 执行时工作空间 |

---

## 7. Tunables (可调参数)

### 7.1 Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PADDOCK_POLL_SECONDS` | 20 | Supervisor 循环间隔 |
| `PADDOCK_PLANNER_COOLDOWN` | 300 | Planner 触发冷却时间 |
| `PADDOCK_DURATION_MINUTES` | 60 | Supervisor 单次运行时长 |
| `PADDOCK_MAX_PARALLEL` | 2 | 最大并发 Session 数 |
| `PADDOCK_MIN_READY_THRESHOLD` | 1 | 触发 Planner 的 ready 任务阈值 |

### 7.2 Project Configuration

```yaml
# projects/{id}.yaml
max_parallel_sessions: 2
session_defaults:
  scope_level: "medium"  # small | medium | large
  max_commits_per_session: 5
  max_minutes_per_session: 60
integrator_only_patterns:
  - "docs/architecture.md"
  - ".github/workflows/**"
```

---

## 8. Comparison with NLAH Paper

| NLAH Component | Paddock Implementation | Status |
|----------------|------------------------|--------|
| **Contracts** | Objective schema, Session Summary protocol | ✅ 完整实现 |
| **Roles** | Planner, Worker, Reviewer, Integrator | ✅ 完整实现 |
| **Stage Structure** | 七阶段 Supervisor 循环 | ✅ 完整实现 |
| **Adapters** | Agent CLI abstraction | ✅ 支持多 Agent |
| **State Semantics** | SQLite + Git worktree | ✅ 文件支持状态 |
| **Failure Taxonomy** | 8 类失败 + 三层重试 | ⚠️ 可进一步细化 |

### Future Work (基于 NLAH 的改进方向)

1. **Extract Harness as YAML**: 将七阶段循环策略外置为可编辑配置
2. **Fine-grained Failure Taxonomy**: 在 SESSION_SUMMARY 中增加更详细的失败分类
3. **Harness Versioning**: 支持不同项目使用不同的 Harness 策略版本
4. **IHR Compatibility**: 探索与通用 Intelligent Harness Runtime 的兼容

---

## 9. References

- [Natural-Language Agent Harnesses](https://arxiv.org/abs/2603.25723) - NLAH 论文
- [PADDOCK_OVERVIEW.md](./PADDOCK_OVERVIEW.md) - 架构深度解析
- [README.md](../README.md) - 快速开始

---

**Version**: 1.0  
**Last Updated**: 2026-04-05
