# ForgeFlow Admin

ForgeFlow 的独立 dashboard 与只读控制面。

## 目标

- 提供多项目任务 dashboard
- 观测 Supervisor / Coordinator / Worker / Integrator 状态
- 不与任何具体项目的 `app/frontend`、`app/backend` 耦合

## 服务组成

- `backend/`
  - 只读暴露 ForgeFlow runtime、git worktree、运行状态、时间线
  - 默认端口：`8100`
- `frontend/`
  - dashboard 静态前端
  - 默认端口：`4174`

## 后台运行

使用 `admin/scripts/` 管理：

- `start.sh`
- `stop.sh`
- `status.sh`

运行时文件写入：

- `admin/run/`
  - `backend.pid`
  - `frontend.pid`
  - `backend.log`
  - `frontend.log`

## 启动

```bash
cd /Users/roganic/Documents/ObsidianVault/20-Projects/Incubating/ForgeFlow
./admin/scripts/start.sh
```

## 查看状态

```bash
./admin/scripts/status.sh
```

## 停止

```bash
./admin/scripts/stop.sh
```

## URL

- dashboard: `http://127.0.0.1:4174`
- admin api: `http://127.0.0.1:8100`

## 交接说明

后续 agent 若要使用 admin 服务，先读：

1. `admin/README.md`
2. `admin/backend/README.md`
3. `admin/frontend/README.md`
4. `projects/<slug>.yaml`

如果服务未运行，优先用 `admin/scripts/start.sh` 启动，而不是手工开多个终端。
