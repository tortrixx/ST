# 参与贡献

欢迎提 Issue 和 PR。完整流程、检查清单、i18n 规范与测试要求见
[docs/contributing.md](docs/contributing.md)。

快速版：

1. `npm install`，然后按 [docs/development.md](docs/development.md) 启动本地 Worker 与 Vite。
2. 分支开发，提交前确保 `npm run typecheck`、`npm test`、`npm run build` 通过；改到 UI 时再跑 `npm run e2e`。
3. 所有界面文案走 `src/client/i18n/messages/`，`zh` 必须覆盖全部 `en` key。
4. PR 描述写清改了什么、怎么验证的（命令或截图），并勾选 `.github/PULL_REQUEST_TEMPLATE.md` 的检查项。

安全相关问题请不要公开提 Issue，按 [docs/deployment.md](docs/deployment.md) 中的安全说明评估影响后私下联系维护者。
