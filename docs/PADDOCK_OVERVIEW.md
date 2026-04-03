# Paddock：多 Agent 工程研发编排框架

> 版本：V2 | 更新日期：2026-04-02

---

## 一、背景与动机

AI 编码助手（Claude Code、Codex、Kimi 等）已经能够独立完成相当复杂的编程任务。但在真实工程项目中，单纯"调用一次 agent"远远不够——你需要面对的是：

- **任务太多**：一个功能迭代可能涉及十几个相互依赖的子任务
- **并发风险**：多个 agent 同时修改同一个仓库，冲突如何处理？
- **质量控制**：agent 完成的工作如何验收？谁来 review？谁来 merge？
- **失控风险**：agent 跑偏了怎么办？修改了不该改的文件怎么办？
- **持续性**：任务需要跑几个小时甚至过夜，如何保证稳定运转？

这些问题的本质是：**我们缺少一个能"驾驭"AI agent 的工程控制平面**。

Paddock 就是为此而生的。

---

## 二、设计理念

### 2.1 Harness Engineering：把 Agent 套进工程约束

Paddock 的核心理念是 **Harness Engineering**——像给烈马套上缰绳一样，把强大但不可控的 AI agent 套进一个有边界、有预算、有反馈的执行框架里。

这不是限制 agent 的能力，而是让它的能力可以被工程化地使用：

- **边界**：每个 agent 只能修改指定路径内的文件（path_scope），越界自动拒绝
- **预算**：每次会话最多 N 个 commit、M 分钟，超时强制终止
- **反馈**：agent 必须输出结构化的会话总结，supervisor 据此判断成功/失败
- **隔离**：每个任务在独立的 git worktree + 分支上执行，互不干扰

### 2.2 Objective-Session 模型：从"一问一答"到"一目标一会话"

传统 agent 使用方式是 **1 任务 = 1 次调用**，每次调用都要重新加载上下文，效率极低。

Paddock V2 引入了 **Objective-Session 模型**：

```
1 Objective（目标）= 1 Session（会话）= N 个 Commit（提交）
```

Agent 在一次会话中可以自主迭代多次——读代码、写代码、测试、修复、再提交——直到所有验收标准满足或预算耗尽。这把 agent 从"工具"升级为"能自主完成一段工作的协作者"。

### 2.3 编排与执行分离

Paddock 严格区分两个角色：

- **Planner（策划者）**：理解项目目标，将 Goal → Milestone → Phase → Objective，负责"做什么"
- **Supervisor（执行者）**：调度 agent 执行 Objective，管理 worktree、review、merge，负责"怎么做"

这种分离让系统可以灵活扩展：Planner 可以是 LLM，也可以是人工写 YAML，甚至可以对接 Jira/Linear；Supervisor 只关心执行层面的可靠性。

### 2.4 与项目仓库完全解耦

Paddock 是一个独立的控制平面，**不侵入被管理的项目仓库**。项目仓库里只需要一个 `.paddock/project.yaml` 配置文件，其余所有运行时状态（数据库、日志、prompt 文件、worktree）都在 Paddock 自己的目录下。

这意味着：一套 Paddock 可以同时管理多个完全不同的项目，彼此独立，互不干扰。

---

## 三、核心设计点

### 3.1 工作层次结构

Paddock 用六层结构组织工程任务，从宏观到微观：

```
┌─────────────────────────────────────┐
│  Goal          人类设定的长期目标     │  "完成幻界 2.0 战斗系统"
├─────────────────────────────────────┤
│  Milestone     可验证的阶段成果       │  "基础战斗流程可运行"
├─────────────────────────────────────┤
│  Phase         里程碑内的工作阶段     │  "后端 API 实现"
├─────────────────────────────────────┤
│  Objective     分配给 agent 的任务    │  有验收标准 + 路径范围
├─────────────────────────────────────┤
│  Session       单次 agent 执行过程    │  包含多个 commit，有预算限制
├─────────────────────────────────────┤
│  Checkpoint    单次 git commit        │  最细粒度的 review 单元
└─────────────────────────────────────┘
```

上面三层（Goal / Milestone / Phase）由人类定义，Planner 负责理解并拆解。下面三层（Objective / Session / Checkpoint）由 Supervisor 调度和管理，agent 在这个空间里自主工作。

### 3.2 七阶段 Supervisor 循环

Supervisor 以固定间隔（默认 20 秒）运行一次完整循环，每次循环执行七个阶段：

1. **Harvest（收割）**：检查所有运行中的 agent 进程，收集已结束的 session，扫描新产生的 commit，创建 checkpoint 记录
2. **Review（审查）**：自动审查每个 checkpoint——检查是否修改了 integrator-only 文件，是否在 path_scope 范围内
3. **Merge（合并）**：将通过审查的 objective 合并到主分支（`--no-ff`），清理 worktree
4. **Unlock（解锁）**：检查依赖关系，将所有前置 objective 已完成的任务标记为 ready
5. **Trigger Planner（触发规划）**：如果当前 ready 队列不足，触发 Planner 生成新的 objective
6. **Apply Plan（应用计划）**：将 Planner 输出的 objective 写入数据库，推进 Goal 状态机
7. **Dispatch（派发）**：为 ready 状态的 objective 分配 agent，创建 worktree，渲染 prompt，启动进程

整个循环无需人工干预，可持续运转数小时。

### 3.3 Git Worktree 隔离

这是 Paddock 并发安全的基础。每个 objective 执行时，系统自动创建一个独立的 git worktree：

```
项目仓库/           → 主分支，只有 merge 时才变动
../项目-wt/
  objective-abc/   → agent A 的工作空间（分支 wt/objective-abc）
  objective-def/   → agent B 的工作空间（分支 wt/objective-def）
```

两个 agent 可以同时工作，互不可见，互不干扰。冲突只在 merge 阶段出现，且有自动解决策略（优先保留 agent 的改动）。

### 3.4 三层重试与人工升级

agent 失败时，系统不是简单地放弃或无限重试，而是按层级处理：

- **第一层：自动重试**（最多 2 次）：将失败原因注入新的 correction prompt，让 agent 自行修正
- **第二层：自动扩展 scope**：如果失败原因是"修改了范围外的安全路径"（tests/、docs/ 等），自动扩大 path_scope 后重试，不消耗重试次数
- **第三层：人工升级**：超过重试次数后，objective 进入 `needs_review` 状态，在 Admin dashboard 等待人工介入

这套机制保证了系统的韧性：绝大多数小问题自动处理，真正复杂的情况才需要人工判断。

### 3.5 Agent 抽象层

Paddock 通过声明式配置支持多种 AI agent：

```yaml
agents:
  - id: claudecode
    cli_command: claude
    command_template: claude --prompt-file {prompt_file} --working-dir {worktree}
  
  - id: codex
    cli_command: npx
    command_template: npx @openai/codex -a full-auto -q $(cat {prompt_file}) --cwd {worktree}
  
  - id: kimicode
    cli_command: kimi
    command_template: kimi task --file {prompt_file} --cwd {worktree}
```

Worker 角色（developer、researcher、integrator）通过策略（fixed / priority）映射到具体 agent，支持 fallback。新增 agent 只需添加配置，无需修改核心代码。

### 3.6 结构化 Agent 协议

Paddock 与 agent 之间有一个轻量级的输出协议。agent 在完成工作后需要输出：

```
---SESSION_SUMMARY---
status: completed | partial | blocked
commits_made: 3
acceptance_criteria_met:
  - 用户登录接口实现: true
  - 单元测试覆盖: true
summary: |
  实现了手机号+验证码登录接口，包含发送验证码和验证两个端点，
  通过了所有 8 个单元测试。
needs_follow_up: false
---END_SESSION_SUMMARY---
```

Supervisor 解析这个结构，用于判断 objective 状态、生成事件、决定是否重试。这个协议足够简单，任何 LLM 都能遵守。

### 3.7 完整可观测性

所有状态变化都记录在 `events` 表中，包括：session 启动/完成/超时、checkpoint 审查结果、objective 状态流转、milestone/goal 完成事件。每个 session 都有对应的 prompt 文件和完整日志文件，可随时回溯。Admin dashboard 提供只读 API，前端可视化项目状态和时间线。

---

## 四、竞品对标与差异点

### 4.1 横向对比

说明：OpenClaw 生态包含核心平台（openclaw/openclaw）和社区协调层（Clawe、OpenCrew），能力差异较大，下表分开标注。

| 能力维度 | Paddock | autoresearch | Slock.ai | OpenClaw 核心 | OpenClaw + Clawe | OpenHands |
|---------|-----------|-------------|----------|--------------|-----------------|-----------|
| 多 agent 并发 | ✓ 有依赖调度 | ✗ 单 agent | ✓ 频道路由 | ✓ 最多 8 个子 agent | ✓ 4 角色并发 | ✗ 顺序委派 |
| 任务调度 / cron | ✓ supervisor 循环 | ✗ | ✗ | ✓ 原生 cron | ✓ 含 routines | ✗ |
| 任务依赖图 | ✓ | ✗ | ✗ | ✗ | ✗ 仅 Kanban | ✗ |
| Git worktree 隔离 | ✓ 自动管理 | ✗ | ✗ | ✗ | ✗ | ✗ |
| 自动 merge | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Git / PR 集成 | ✓ 深度 | ✗ | ✗ | 通过 exec shell | 通过 exec shell | ✓ GitHub/GitLab |
| 工作层次结构 | ✓ 六层 | ✗ | ✗ | ✗ | ✓ Kanban 看板 | ✗ |
| Session budget 控制 | ✓ commit+时间双限 | ✓ 固定 5 分钟 | ✗ | ✗ 仅监控 | ✗ | ✗ |
| 失败自动重试 | ✓ 三层 + 人工升级 | ✓ git revert | ✗ | ✓ 投递层重试 | ✓ | ✗ |
| 量化验收 metric | ✗（待实现） | ✓ 核心特性 | ✗ | ✗ | ✗ | ✗ |
| 人机实时交互 | ✗ 批处理 | ✗ | ✓ 核心特性 | ✓ 20+ 平台 | ✓ | ✓ 部分 |
| 多项目支持 | ✓ | ✗ | ✗ | ✓ 多 agent 隔离 | ✓ | ✗ |
| 无人值守过夜运行 | ✓ | ✓ | ✗ | ✓ daemon 常驻 | ✓ | ✗ |

### 4.2 定位差异

**autoresearch（Karpathy）**：极简单 agent 优化循环，630 行 Python，核心是量化 metric 驱动的自动实验——改一个文件、跑 5 分钟、指标变好就保留、变差就 revert。适合"一个目标反复优化"的场景（ML 训练、性能调优）。Paddock 适合"多个目标结构化推进"的工程交付场景。两者思路互补，autoresearch 的 metric gate 机制值得借鉴。

**Slock.ai**：人机协作聊天平台，agent 作为团队成员存在于频道中，需要人类在线参与推进。Paddock 是无人值守批处理，两者可以组合——用 Slock 监控和干预 Paddock 正在跑的任务。

**OpenClaw**：定位是个人 AI 助手网关，核心价值是把 LLM 接入 20+ 通讯平台。原生支持 cron 调度和多 agent 路由，但没有 git 工作流管理和任务依赖图。社区基于它构建了 Clawe（Kanban 协调层）和 OpenCrew（角色框架），能力有所延伸，但仍然是"聊天驱动"的协作模式，而非"工程交付"导向。

**OpenHands**：目前最接近 Paddock 的开源项目，有完整的 GitHub/GitLab 集成，能自动开分支、提 PR、处理 review 意见。但 agent 是顺序委派而非并发调度，没有 worktree 隔离，没有工作层次结构，也没有多项目支持。适合单任务、需要 GitHub PR 流程的场景。

### 4.3 Paddock 做了什么不同的选择

对比下来，Paddock 和其他框架的根本区别不在于某个单点功能，而在于它的设计目标本身就不同：其他框架解决的是"怎么让 agent 动起来"，Paddock 解决的是"agent 动起来之后，怎么保证它的工作能可靠地进入代码库"。

这个目标决定了它必须深度整合 git 工作流，必须有任务依赖调度，必须有预算控制和失败恢复——这些在聊天驱动的框架里根本不是问题，但在无人值守的工程交付场景里，每一个都是绕不开的坎。

---

## 五、迭代方向

当前 Paddock 已经能跑，但还是一个"自己用"的框架，距离"别人也能用"还有一段路。迭代方向围绕三个层次展开：

**让框架更可靠**

目前 agent 是否真正完成了任务，主要靠它自己在 SESSION_SUMMARY 里声明。下一步要引入机器可验证的验收机制——让测试命令的通过与否成为 merge 的前提条件，而不是 agent 的一面之词。这是提升可靠性最直接的路径，autoresearch 已经证明这个模式有效。

**让框架更易用**

现在接入一个新项目需要手写 YAML、直接操作数据库，门槛偏高。需要一套完整的 CLI 工具和更好的文档，让工程师能在 30 分钟内把自己的项目跑起来。同时要去掉框架里的内网配置和中文模板，让它对外部用户开箱即用。

**让框架更开放**

目前框架强依赖 CLI subprocess 模式，只能接入 Claude Code、Codex 这类命令行工具。要把 agent 接入协议标准化，支持 HTTP API 调用模式，让任何 LLM 或自定义 agent 都能接入。Planner 也需要开放——支持用户用 Jira、Linear、或者手写 YAML 来定义任务，而不是只能依赖 LLM 自动规划。

更长远的方向是让产品和运营也能参与进来：用自然语言描述需求、看到进度报告、在关键节点做验收。这需要在工程接口之上再加一层协作接口，让 Paddock 不只是工程师的工具。

---

## 六、示例项目：幻界 2.0

### 项目背景

幻界 2.0（huanjie-2）是一个 AI 驱动的 TRPG（桌游 RPG）游戏主持系统——让 AI 担任 GM（游戏主持人），玩家可以体验完整的角色创建、场景探索、技能检定、战斗流程和状态演进。这不是一个简单的聊天应用，而是一个需要 AI 创意叙事与规则引擎精确执行严格分离的复杂系统。

### 为什么这个项目必须用编排框架

幻界 2.0 的规模和复杂度决定了它不适合用"一次一个 agent 调用"的方式开发：

**代码规模**：~36,500 行代码，134 个源文件，264 个测试（单元测试 + 集成测试 + 端到端测试 + 统计测试）。

**架构复杂度**：6 层架构（HTTP API → AI 协调层 → 规则解析引擎 → 游戏状态层 → 持久化层 → React 前端），13 个后端子系统（战斗、施法、NPC、场景、道具、记忆、角色……），每个子系统都有独立的状态和 API 契约。

**多线并行开发**：在开发过程中同时存在 12 个活跃的 git worktree，分别对应不同功能方向——后端核心、前端 shell、战斗系统、状态变更循环、DnD 规则研究、前后端接线、前端状态刷新……这些工作不能串行等待，必须并发推进。

**跨系统联动**：一个规则变更（比如调整伤害公式）会同时影响规则引擎、AI 提示词约束、API 契约、前端展示和测试用例——五个方向需要协调修改。如果靠人工逐一调度，成本极高。

**AI 与规则的边界维护**：AI 负责叙事，规则引擎负责数值——这条边界必须严格守住，否则 AI 会绕过掷骰直接"创造"结果。Paddock 的 `integrator_only_patterns` 机制保护了规则核心文档（`docs/rules-core.md`、`docs/ai-architecture.md`），agent 无法修改这些文件，确保架构决策不会被悄悄改掉。

### 典型工作流示例

以"实现战斗系统"为例，在没有 Paddock 的情况下，开发者需要手动协调：先写状态机框架，等它完成后再写伤害计算，再等伤害计算完成后才能写 API 端点，每一步都要人工判断前一步是否完成、是否可以 merge、是否有冲突。

有了 Paddock，这个流程变成：

1. 在数据库中定义 Goal 和 Milestone，Planner 自动拆解出三个有依赖关系的 Objective
2. Supervisor 识别到"状态机框架"和"伤害计算"没有相互依赖，并发启动两个 agent，各自在独立 worktree 上工作
3. 两个 agent 完成后，Supervisor 自动 review checkpoint、merge 到主分支、清理 worktree
4. "战斗 API 端点"的前置依赖满足，自动解锁，第三个 agent 开始工作
5. 全程无需人工干预，开发者只需在 Admin dashboard 查看进度

整个里程碑（M-1：基础战斗流程可运行）最终以 264 个测试全部通过作为验收标准，这是 Paddock 在真实项目中的第一次完整验证。

### 验证结论

幻界 2.0 证明了 Paddock 的核心设计在真实复杂项目中是可行的：

- **并发安全**：12 个 worktree 并行工作期间，没有出现代码冲突导致的工作丢失
- **自动修正有效**：大多数 agent 失误（路径越界、遗漏文件）在自动重试后得到修正，无需人工介入
- **架构保护有效**：integrator-only 文件在整个开发过程中从未被 agent 意外修改
- **预算控制有效**：没有出现 agent 无限循环或长时间卡死的情况

---

## 七、总结

Paddock 不是另一个"让 AI 帮你写代码"的工具。它是一个**让 AI agent 能够可靠地参与真实工程项目**的控制平面。

它的价值主张可以用一句话概括：

> **你睡觉的时候，Paddock 在帮你 merge PR。**

当前阶段，Paddock 是一个经过真实项目验证的内部框架，具备开源的技术基础。下一步的重点是：补全量化验收能力、完善文档和 CLI 工具、开放 Agent Contract 规范——让更多团队能够用它把 AI agent 从"偶尔用用的助手"变成"可以信赖的工程协作者"。

---

*Paddock 由 zhaoyang79 开发，基于幻界 2.0 项目实战验证。*
