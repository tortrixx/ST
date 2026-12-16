# 本地开发

## 环境

- **Node 22**（`.nvmrc` 为 `22`；`package.json` 的 `engines.node >= 20`）与 npm；本地开发/测试不需要 Cloudflare 账号，只有部署到线上才需要。
- Wrangler 3 由 `devDependencies` 提供，统一用 `npx wrangler` / npm scripts；跑浏览器 E2E 需本机 Chrome（本地默认 `channel: 'chrome'`，CI 用 Playwright Chromium）。

## 启动

```bash
# 1. 安装依赖
npm install

# 2. 首次构建 dist/（wrangler 的 [assets] 目录必须存在，否则 dev:worker 会报错）
npm run build

# 3. 初始化本地 D1（写入 .wrangler/state 下的本地 SQLite）
npm run db:migrate:local

# 4. 启动 Worker API + 本地 D1（http://127.0.0.1:8787）
npm run dev:worker

# 5. 新开一个终端启动 Vite 前端（http://localhost:5173，/api 代理到 127.0.0.1:8787）
npm run dev
```

打开 <http://localhost:5173>。首次访问会看到 **初始化工作区**：设置管理员用户名、密码（界面要求 ≥8 位）、时区、默认货币，创建后自动登录。之后所有 API 都要求会话 Cookie。

> Vite 代理使用 `changeOrigin: false`，保留浏览器 `Host`，这样 Worker 的同源 CSRF 校验能看到 `Origin` 与请求 URL 一致。请用 `localhost:5173` 或 `127.0.0.1:5173` 之一访问，不要混用来源。

## `.dev.vars` 与启动引导

`.dev.vars` 只在 `wrangler dev`（含 `npm run dev:worker`）中生效，已在 `.gitignore` 中；模板见根目录 [`.dev.vars.example`](../.dev.vars.example)。

```bash
cp .dev.vars.example .dev.vars
```

- 不设置任何变量时，走首次访问的初始化表单。
- 设置 `BOOTSTRAP_ADMIN_PASSWORD`（可选 `BOOTSTRAP_ADMIN_USERNAME`，默认 `admin`）后，在 setup 完成前首次调用 `/api/auth/session` 或任意需要登录的接口时会自动创建管理员，初始化表单被跳过，直接用这组账号登录。密码必须 8–256 位、用户名 ≤64，否则忽略并告警；初始化完成后该变量不再生效，建议随后删除。
- 生产环境同名变量用 `wrangler secret put` 配置，见 [deployment.md](deployment.md#secrets-与环境变量)。

## D1 迁移与数据

```bash
npm run db:migrate:local       # 应用 migrations/ 到本地 D1
npx wrangler d1 migrations list substracker-db --local
npx wrangler d1 execute substracker-db --local --command "SELECT name, next_billing_date FROM subscriptions"
npx wrangler d1 migrations apply substracker-db --remote   # 生产（需先配置 database_id）
```

- 当前只有一个迁移 `migrations/0001_init.sql`（8 张表）。新增结构变更时**追加** `0002_xxx.sql`，不要修改已应用的迁移。
- 本地数据默认存在 `.wrangler/state/v3/d1`；`.wrangler/e2e-<port>`（默认 8788 → `.wrangler/e2e-8788`）是 E2E 专用隔离库，互不影响。
- 重置本地数据：停止 `dev:worker`，删除 `.wrangler/state`（或指定 `--persist-to` 目录），再执行 `npm run db:migrate:local`。
- 项目没有内置"示例数据"脚本；需要数据时可在界面创建，或从设置页导入 v4 备份 JSON（见 [guide.md](guide.md#备份与恢复)）。
- 若 `wrangler.toml` 里的 `database_id` 仍是占位值，本地开发不受影响；`--remote` 操作前必须换成真实 ID。

## 本地测试 Cron

Worker 的定时触发器是每小时整点（`crons = ["0 * * * *"]`）。本地用 Wrangler 的测试入口手动触发：

```bash
# 停掉普通 npm run dev:worker（占用 8787），改为带 --test-scheduled 启动
npx wrangler dev --local --test-scheduled

# 另一个终端：触发 scheduled 事件（cron 参数按 URL 编码）
curl "http://127.0.0.1:8787/__scheduled?cron=0+*+*+*+*"
# -> Ran scheduled event
```

然后在界面的 **活动日志 → 调度运行** 查看这一轮记录（本地小时、窗口、命中/发送数、状态），或：

```bash
npx wrangler d1 execute substracker-db --local --command "SELECT status, local_hour, in_window, checked_count, sent_count FROM scheduler_runs ORDER BY started_at DESC LIMIT 5"
```

说明：

- `--test-scheduled` 只影响本地 dev server，生产不需要也不应该配置该路由。
- 触发时使用**当前真实时间**：`digestHour` 窗口（`localHour >= digestHour`）与提醒偏移是否命中取决于当前时区/日期。想立即看到偏移提醒，可在 设置 → 通用与偏好 把"每日摘要时间"设为"每小时（不限制摘要时间）"，并新建一条 `nextBillingDate` 为今天的订阅（默认提醒偏移含 0 天）；提醒会发给已启用渠道并写入日志。
- 需要精确控制时间（DST、跨天、多小时重复）时，用 Vitest 里的 `runScheduler(env, fixedDate)`：见 `tests/worker/scheduler.test.ts`、`tests/acceptance/e2e-flows.test.ts`。
- 未配置/未启用任何渠道时，调度仍会评估提醒并写入 `scheduler_runs`，但不会产生投递日志，也不会写入去重键（下一轮会再次命中）。

## 检查与测试

| 命令 | 作用 |
|---|---|
| `npm run typecheck` | 分别检查前端（`tsconfig.app.json`）、Worker（`tsconfig.worker.json`）与 E2E（`tsconfig.e2e.json`，含 `e2e/` 与 `playwright.config.ts`） |
| `npm test` | Vitest 全量运行：`tests/client`（浏览器偏好与语言）、`tests/domain`（日期/农历/计费/提醒/货币）、`tests/worker`（Hono 路由 + 内存 D1 + 调度）、`tests/acceptance`（端到端业务与安全回归） |
| `npm run audit:prod` | 生产依赖漏洞审计（`npm audit --omit=dev --audit-level=high`；CI 门禁，当前 0 漏洞；dev 工具链公告单独跟踪） |
| `npm run build` | Vite 构建 SPA 到 `dist/`（部署时一并上传为静态资源） |
| `npm run e2e` | Playwright 浏览器 E2E：自动构建、重置 `.wrangler/e2e-<port>`、在 `127.0.0.1:8788` 启动隔离 Worker 并跑 `e2e/app.spec.ts`（A–J 全流程及专项回归） |
| `npm run e2e:server` | 只启动 E2E 隔离 Worker（构建、重置 `.wrangler/e2e-<port>`、监听 8788），不跑测试；一般由 `npm run e2e` 自动调用 |
| `npm run e2e:headed` / `npm run e2e:report` | 有头调试 / 打开最近的 HTML 报告（`playwright-report/`） |
| `npm run e2e:install` | 安装 Playwright Chromium 与系统依赖（等价于 CI 的 `npx playwright install --with-deps chromium`；本地默认用 Chrome 可跳过） |

- 当前基线：Vitest 17 个文件 / 160 个用例（以 `npm test` 输出为准；含浏览器偏好默认值与 i18n 存储回归、日志规则/折叠与时区格式化回归、Resend 邮件模板/请求头/邮箱校验回归）；Playwright 14 个用例（A–K 及明暗到期状态、弹窗请求中断与重试、现金流换算专项回归），覆盖安全响应头、离线重试、`Ctrl+Enter`、开关可访问名称、恶意 ID 转义、中文渠道错误、浏览器 `prefers-color-scheme` 实时切换、移动端触摸目标、渠道密钥自动填充 opt-out、Kubai 动态图标对比度/动效、活动日志连续空跑折叠与发送失败筛选、以及设置加载失败重试等回归；J 覆盖手风琴逐帧滚动宽度/无 cloth、DatePicker 幽灵高度、设置确认 Dialog 的焦点与 Escape、390px 日志 Tabs 内部滚动。`npm test` 不依赖真实 D1 或外网：`tests/worker/mock-d1.ts` 提供内存 D1 实现，渠道/汇率相关测试 mock `fetch`，SSRF 测试通过 `tests/worker/dns-fixture.ts` 注入 DoH 解析结果。
- E2E 只占用 **8788** 端口和 `.wrangler/e2e-<port>`，不会碰 5173/8787 的本地数据；本地默认使用已安装的 Chrome（可用 `PW_CHANNEL=chrome|chromium|msedge` 覆盖），CI 用 `npx playwright install --with-deps chromium` 安装 Chromium（本地可用 `npm run e2e:install`）。`E2E_SKIP_BUILD=1` 可复用已有 `dist/`；`E2E_PORT` / `E2E_BASE_URL` 可改端口/地址。
- 同一时间只跑一个 `npm run e2e`：启动脚本会先探测端口，占用时明确报错退出；持久化目录按端口隔离（默认 `.wrangler/e2e-8788`），`E2E_PORT` 改端口也会自动换库。失败视频为 `retain-on-failure`：本地只用 Chrome 时先执行一次 `npx playwright install ffmpeg`（CI 的 Chromium 安装已包含 ffmpeg）。
- 测试产物：`playwright-report/`、`test-results/`（失败时的 trace/video/screenshot），不要提交。
- 项目暂无 ESLint/Prettier 配置；质量门禁是 `audit:prod` + `typecheck` + `test` + `build` +（UI 改动）`e2e`。
- **CSP 注意**：SPA 响应带 `script-src 'self'`，不要在 `index.html` 里写内联 `<script>` 或内联事件处理器；首屏主题脚本在 `public/theme-init.js`（按 `prefers-color-scheme` 设置 `data-theme`），其余脚本交给 Vite 打包。行内 `style` 属性仍允许（`style-src 'unsafe-inline'`）。

## 常见问题

| 现象 | 排查 |
|---|---|
| 接口 401 / 页面回到登录 | 会话 24h 过期；或改密码/登出已轮换 `jwt_secret` 吊销旧会话。重新登录即可 |
| 写请求返回 403 `CSRF_BLOCKED` | `Origin` 与请求 URL 不同源。用同一主机名访问前端；反代时保留 `Host`；脚本调用请省略 `Origin` |
| 写请求返回 415 `UNSUPPORTED_MEDIA_TYPE` | 声明了非 `application/json` 的 `Content-Type`；curl 发 JSON 时加 `-H "Content-Type: application/json"` |
| `no such table: subscriptions` | 本地迁移没跑或持久化目录不对：执行 `npm run db:migrate:local`，确认没有混用 `--persist-to` |
| `dev:worker` 报端口被占用 | 8787 被旧进程占用；结束旧进程，或改 `--port` 并同步修改 `vite.config.ts` 的代理目标 |
| 页面提示 Worker 不可达 / 代理 500 | `npm run dev:worker` 未启动，或 Vite 代理目标不是 `127.0.0.1:8787`；首次加载失败时会显示“无法连接服务 + 重试”页，修复后点重试即可 |
| 改了 Worker 代码但行为没变 | Wrangler 会自动重载；若异常，重启 `npm run dev:worker`；改 `wrangler.toml`/`.dev.vars` 后需重启 |
| `npm run e2e` 起不来 | 本地缺 Chrome 时设置 `PW_CHANNEL=chromium` 并 `npx playwright install chromium`；8788 被占用时设置 `E2E_PORT`；查看 `playwright-report/` |
| 页面白屏/控制台报 CSP 拦截 | 新增了内联脚本或外部脚本/CDN：把脚本放 `public/` 或由 Vite 打包；不要为省事放宽 `script-src` |
| 忘记管理员密码 | 没有在线找回入口。本地/生产重置方式见 [deployment.md](deployment.md#运维-runbook)（会清空管理员凭据，需重新初始化） |
