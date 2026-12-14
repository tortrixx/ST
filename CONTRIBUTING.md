# 参与贡献

欢迎提 Issue 和 PR。完整流程、检查清单、i18n 规范与测试要求见
[docs/contributing.md](docs/contributing.md)。

快速版：

1. `npm install`，然后按 [docs/development.md](docs/development.md) 启动本地 Worker 与 Vite。
2. 分支开发，提交前确保 `npm run typecheck`、`npm test`、`npm run audit:prod`、`npm run build` 通过；改到 UI 时再跑 `npm run e2e`。
3. 所有界面文案走 `src/client/i18n/messages/`，`zh` 必须覆盖全部 `en` key；安全边界、CSP、错误码、限流或请求上限变化时同步更新文档与 `CHANGELOG.md`。
4. 行为变更写入 [CHANGELOG.md](CHANGELOG.md) 的 `[Unreleased]`；里程碑调整同步 [ROADMAP.md](ROADMAP.md)；复盘见 [docs/lessons-learned.md](docs/lessons-learned.md)。
5. PR 描述写清改了什么、怎么验证的（命令或截图），并勾选 `.github/PULL_REQUEST_TEMPLATE.md` 的检查项。

维护者发布新版本请按 [docs/deployment.md 的发布与版本](docs/deployment.md#发布与版本维护者) 执行。

安全相关问题请不要公开提 Issue：按 [SECURITY.md](SECURITY.md) 私下报告，并先对照 [docs/deployment.md](docs/deployment.md#安全加固与已知限制) 的已知限制评估影响。
