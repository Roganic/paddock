# ForgeFlow

多 agent 协作研发控制平面。

## 目标

- 与具体项目仓库解耦
- 管理项目 workspace、worktree、任务状态、review、plan、dashboard
- 支持多个项目复用同一套调度框架

## 目录

- `projects/`：项目配置
- `runtime/projects/<slug>/`：项目运行态
- `scripts/`：Supervisor、Coordinator、Worker 调度脚本
- `templates/`：agent 提示词模板
- `admin/`：独立 dashboard 与只读 API
- `tests/`：ForgeFlow 自身测试

## 当前接入项目

- `huanjie-2`

## 基本原则

- 项目仓库只保留 `.forgeflow/project.yaml` 这类静态配置
- 运行时状态与日志只写入 ForgeFlow `runtime/`
- Supervisor 只修改 ForgeFlow runtime，不污染项目 Git 工作区

