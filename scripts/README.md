# ForgeFlow Scripts

这里放 ForgeFlow 自动化与调度脚本。

## 当前脚本

- `supervisor.py`
  - 最小轮询器
  - 读取 `runtime/projects/<slug>/tasks.yaml`
  - 找出 `ready` 任务
  - 自动生成派工单并尝试拉起对应 agent
- `dispatch_task.py`
  - 为指定任务生成派工单
  - 确保 worktree / branch 存在
- `run_agent.py`
  - 根据任务角色调用本机 `claude` 或 `codex` CLI
  - 把运行状态写入 `runtime/projects/<slug>/runs/`
- `finalize_task.py`
  - 将已结束任务推进为 `review` 或 `blocked`
- `common.py`
  - 共享工具函数

## 第一版边界

当前是 Supervisor 骨架，不是完全自治系统。

已经自动化：

- 读取任务状态
- 识别 `ready` 任务
- 路径冲突的基础过滤
- 自动创建 worktree
- 自动生成派工单
- 自动拉起 `claude` / `codex` CLI
- 自动记录 `runs/` 运行状态
- 对安全任务执行规则型 `review -> merge`
- 在供给不足时拉起 Coordinator 生成 plan
- 自动应用 Coordinator plan 到项目 runtime `tasks.yaml`

还没有完全自动化：

- integrator 对复杂任务的语义级审查与部分吸收
- 共享总纲类文档的自动安全回写
- 对 agent 退出结果的深度语义判断
- 长时间无人值守的失败恢复

## 推荐起步方式

先用 dry-run 验证：

```bash
cd /Users/roganic/Documents/ObsidianVault/20-Projects/Incubating/ForgeFlow
FORGEFLOW_PROJECT=huanjie-2 python3 scripts/supervisor.py --once --dry-run
```

再用短时间真实运行验证：

```bash
cd /Users/roganic/Documents/ObsidianVault/20-Projects/Incubating/ForgeFlow
FORGEFLOW_PROJECT=huanjie-2 python3 scripts/supervisor.py --duration-minutes 5 --max-parallel 1
```

等这一步稳定，再继续把 integrator 自动收口接上。
