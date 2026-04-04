# Contributing to Paddock

## 开发环境

```bash
git clone https://github.com/Roganic/paddock.git
cd paddock
pip install -e ".[dev]"
```

## 运行测试

```bash
pytest tests/
```

## 提交规范

- `feat:` 新功能
- `fix:` Bug 修复
- `refactor:` 重构
- `docs:` 文档
- `chore:` 构建/工具

## Pull Request

1. Fork 仓库，创建功能分支
2. 确保 `pytest tests/` 全部通过
3. 提交 PR，描述改动原因
