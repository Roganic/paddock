# Changelog

## [0.3.0] - 2026-04-04

### 新增
- `paddock admin start/stop` — 一条命令启动 Admin dashboard
- Admin 前后端打包进 Python 包，无需 Node.js 和独立 venv
- `pip install 'paddock-agent[admin]'` 即可使用完整功能

### 变更
- README 重写，反映 CLI 用法和 pip install 安装方式

## [0.2.0] - 2026-04-04

### 新增
- V2 架构：Goal → Milestone → Phase → Objective → Session 状态机
- SQLite 单一事实来源，替代 V1 的 YAML 文件
- Worker-Agent 分离：逻辑角色（Worker）与 AI 工具（Agent）解耦
- Supervisor V2：多项目并发调度（ThreadPoolExecutor）
- Planner：自动将 Goal 拆解为 Objective
- Phase checks：机器可执行的验收标准，自动推进阶段
- Admin Dashboard：React 前端 + FastAPI 后端
- 多 Agent 支持：Claude Code、OpenAI Codex、Kimi、MC Code

### 变更
- 项目配置移至 `projects/*.yaml`，不再侵入被管理项目
- `templates/` 打包进 Python 包，支持 `pip install`
- `PADDOCK_ROOT` 指向工作目录而非安装目录

## [0.1.0] - 2026-03-01

- 初始版本，基于 YAML 文件的 V1 架构
