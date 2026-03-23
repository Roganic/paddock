# Admin Backend

ForgeFlow 的只读控制面 API。

## 目标

- 只读暴露 ForgeFlow runtime、git worktree、运行状态、时间线
- 不污染项目 `app/backend`
- 为 admin dashboard 提供统一数据入口

## 快速启动

```bash
cd admin/backend
python -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
uvicorn src.main:app --reload --port 8100
```

## 主要接口

- `GET /health`
- `GET /projects`
- `GET /snapshot?project=<slug>`
