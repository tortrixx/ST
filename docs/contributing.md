# 参与贡献

欢迎 Issue 和 PR。开始前请先读 [development.md](development.md) 把本地环境跑起来；架构与数据模型见 [architecture.md](architecture.md)。

发布流程见 [部署文档的“发布与版本”](deployment.md#发布与版本维护者)。

相关文档：[README](../README.md) · [SECURITY](../SECURITY.md)（漏洞报告）· [CHANGELOG](../CHANGELOG.md)（发布记录与 `[Unreleased]`）· [ROADMAP](../ROADMAP.md)（方向与优先级）· [经验教训](lessons-learned.md)（踩过的坑与检查清单）· [部署与安全限制](deployment.md#安全加固与已知限制) · [AGY 独立审查](agy-review.md)。

## 分支与提交

- 从 `main` 切功能分支：`feat/…`、`fix/…`、`docs/…`、`test/…`、`chore/…`。
- 保持 PR 聚焦：一个 PR 解决一件事；重构与新功能尽量分开；不要混入无关格式化。
- 提交信息用约定式前缀，英文祈使句：`feat: add ...`、`fix: ...`、`test: ...`、`docs: ...`、`chore: ...`；正文说明"为什么"和迁移影响。
- **不要提交**：`.env*`、`.dev.vars*`、`*.local`、`.wrangler/`、`dist/`、`playwright-report/`、`test-results/`、真实密钥或生产备份。

## PR 流程

1. 提 PR 前本地跑通：`npm run audit:prod`、`npm run typecheck`、`npm test`、`npm run build`；改到 UI 再跑 `npm run e2e`。
2. 按 `.github/PULL_REQUEST_TEMPLATE.md` 填写：改了什么、怎么验证（命令/截图）、是否影响 API/数据/迁移；UI 改动附 EN 与中文截图及窄屏（390×844）检查结果。
3. CI（`.github/workflows/ci.yml`）会跑生产依赖审计（`audit:prod`）、typecheck、单测、构建与 Playwright E2E；全部通过后再合并（Actions 全部固定到 commit SHA）。
4. 行为、API、部署或安全边界有变化时，在 [CHANGELOG](../CHANGELOG.md) 的 `[Unreleased]` 下补一条，并检查 [ROADMAP](../ROADMAP.md) 是否需要更新。
5. 安全修复请说明影响面与回归测试；不要公开披露未修复漏洞。

## AGY 独立审查

DeepSeek 主 Agent 在关键功能、复杂重构、安全敏感改动及最终交付前，会通过本地 Antigravity CLI 的只读 `agy -p` 模式发起独立审查。AGY 只审查、验证和提出建议，不修改源码、不接触密钥；调用方法、提示词模板、finding 格式与复审闭环见 [AGY 独立审查](agy-review.md)。

在 PR 模板的 `Independent AI review` 区块记录实际调用次数、发现与处理情况。AGY 的结论是建议，不替代 CI、测试或人类 review。

## 检查清单

- [ ] 关键功能 / 复杂重构 / 安全敏感改动或最终交付前，已按 [AGY 独立审查](agy-review.md) 完成审查与必要复审；未调用时写明原因。
- [ ] `npm run audit:prod`、`npm run typecheck`、`npm test`、`npm run build` 通过；UI 改动 `npm run e2e` 通过。
- [ ] 行为变化有对应测试（领域逻辑 → `tests/domain`；路由/调度 → `tests/worker`；关键流程 → `tests/acceptance`；真实浏览器流程 → `e2e/`）。
- [ ] 改了 API、数据模型、部署或安全边界时，同步更新 `docs/api.md`、`docs/architecture.md`、`docs/deployment.md` 中对应段落，避免文档与代码不一致。
- [ ] 新增 D1 变更时追加 `migrations/000x_*.sql`（不修改已应用的迁移），并在 PR 说明是否需要 `--remote` 迁移。
- [ ] 新增界面文案全部走 i18n 字典，且 `zh` 覆盖 `en`。
- [ ] 安全边界改动（响应头/CSP、限流、请求体或字段上限、错误码、SSRF、认证）同步补回归测试，并更新 `docs/api.md` / `docs/architecture.md` / `docs/deployment.md` 中对应声明（README 只保留能力摘要与入口）；新增错误码同步前端错误映射与 i18n。
- [ ] 不新增内联 `<script>` 或外部 CDN 脚本（CSP 为 `script-src 'self'`；首屏脚本放 `public/` 或由 Vite 打包）；请求体/字段上限与限流按需评估。
- [ ] 没有引入新的运行时外部依赖/CDN（保持单一 Worker 部署）。
- [ ] 没有泄露密钥、真实备份或本地环境路径。

## i18n 规范

- 所有用户可见文案（含 `aria-label`、`title`、`placeholder`、Toast、校验错误、图表标题/图例/系列名、表格空态、日期/金额格式化）都放在 `src/client/i18n/messages/` 下按领域拆分的模块（`common`、`overview`、`subscriptions`、`settings`、`analytics`、`logs`、`auth`、`channels`、`fabric`），通过 `useT()`（组件）或 `t()`（纯函数/模块）读取。
- key 以模块命名空间开头（`settings.*`、`analytics.*` 等）；新增 key 同时补 `en` 与 `zh`。`zh` 类型为 `Record<keyof typeof en, string>`，**缺 key 或拼错会在 `npm run typecheck` 时报错**。
- 技术专有名词可保留英文：Telegram、Bark、ntfy、WeCom、Resend、Gotify、ServerChan、PushPlus、WPush、NotifyX、Webhook、API、JSON、URL、MRR、ARR、D1、Bearer、HTTP 方法、IANA 时区名、币种代码等。
- 不要硬编码 `toLocaleDateString('en-US')` 之类格式：用 `src/client/lib/format.ts` 的 `formatMoney`、`formatDateShort`、`formatIsoShort`、`formatCycle`、`formatDaysRemaining`、`formatCategoryLabel`，以及 `intlLocale()` / `getLocale()`。依赖语言的计算/图表配置（`useMemo` 的 series 名、标签）把 `t`/`locale` 放进依赖数组；日期选择器与图表引擎会读取 `html[lang]` 或 `getLocale()`。
- 写完新页面/组件，在界面里切一遍 EN / 中文，检查漏翻译的英文长句与溢出。
- 后端返回的错误消息是英文技术文本；界面统一用 `getErrorMessage(err, 'api.UNKNOWN')` 转成当前语言（错误码 + 常见校验模式映射在 `src/client/lib/errors.ts`）。

## 测试要求

| 层 | 位置 | 说明 |
|---|---|---|
| 领域单测 | `tests/domain/` | 纯函数：日期/农历、计费/续订/自动推进、提醒、货币；不触网 |
| Worker 集成 | `tests/worker/` | 用 `mock-d1.ts` 内存 D1 调真实 Hono `app.request`；SSRF 测试用 `dns-fixture.ts` 注入 DoH 结果，不访问外网 |
| 验收回归 | `tests/acceptance/` | 端到端业务流与安全回归（初始化、CRUD、Cron、SSRF、备份恢复） |
| 浏览器 E2E | `e2e/` | Playwright 对真实 `wrangler dev` + 构建产物 + 隔离 D1（`:8788`、`.wrangler/e2e-<port>`） |

- 修 bug 时补一条能复现问题的回归测试（通常放 `tests/worker/backend-regressions.test.ts`、`tests/acceptance/*` 或对应领域测试）。
- 不要在单测里访问真实通知渠道、DoH 或汇率接口；需要时注入 fake/resolver。
- E2E 不要依赖预置数据（每次重置 `.wrangler/e2e-<port>`）；用 role/accessibility name 或 `data-testid` 定位，避免易碎的像素断言；新增交互时同步更新 `e2e/`。

## 代码约定

- `src/domain/` 保持纯函数、无 I/O、无环境依赖；时间计算一律用 `YmdString` + `src/domain/time.ts`，不要直接对日期做本地时区 `Date` 运算。
- `src/worker/routes/` 只做参数解析与响应；SQL 集中在 `src/worker/db/repositories.ts`；跨表一致性用 `db.batch` 或带期望条件的 CAS 更新；请求体统一 `readJsonObject`（允许空 body 才传 `{ allowEmpty: true }`），布尔字段严格校验。
- 外部 URL 一律经 `src/worker/notify/ssrf.ts`（保存/恢复用 `validateExternalUrlAsync`，发送用 `safeFetchWithRedirects` + `fetchWithTimeout`），不要直接 `fetch` 用户提供的地址。
- 新通知渠道：在 `src/domain/types.ts` 的 `ChannelId`、`src/worker/notify/channel.ts` 的 `CHANNEL_META`/`ALL_CHANNEL_IDS`、`src/worker/notify/channels/` 适配器、`dispatch.ts` 注册表、`src/client/components/ChannelSheet.tsx` 字段 schema、`channel-labels.ts` 与 i18n 中同步添加。
- 前端状态与请求走 `src/client/api/client.ts`；新增接口同步补类型与 `docs/api.md`。`src/components/fabricui/` 与 `src/lib/fabricui/` 是本地 UI 组件与原生 JS 引擎，改动前确认不破坏其他页面并跑 E2E。
- CSP 为 `script-src 'self'`：不要往 `index.html` 加内联脚本/事件处理器；首屏主题脚本在 `public/theme-init.js`（外部同源脚本）。行内 `style` 属性仍允许（`style-src 'unsafe-inline'`），但新增大块样式优先放 CSS。安全响应头在 `src/worker/http.ts` 与 `src/worker/app.ts`，改动后跑 `tests/worker/backend-security.test.ts` 与 E2E。

## 文档与安全

- 文档保持简洁、可扫描，不复制大段代码；行为变更同步更新对应文档。安全声明必须以代码为准，不写"已实现"但实际没有的防护；文档结构见 [README](../README.md#文档)。
- 请勿在公开 Issue 中披露未修复的安全问题：按 [SECURITY.md](../SECURITY.md) 私下报告复现步骤、影响范围与建议修复，修复后补回归测试，并在"已知限制"中如实说明残余风险。
