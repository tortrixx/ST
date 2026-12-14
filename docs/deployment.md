# 部署与运维

目标形态：**一个 Worker**（静态资源 + `/api` + 每小时 Cron）+ **一个 D1 数据库**。个人使用免费计划即可；不依赖 KV、R2、外部后端或 CDN。

## 部署到 Cloudflare

前置：Cloudflare 账号、Node 22、`npx wrangler login`（或设置 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` 环境变量）。

```bash
npm install

# 1. 创建 D1，把输出的 database_id 填入 wrangler.toml 的 [[d1_databases]]
npx wrangler d1 create substracker-db

# 2. 应用迁移到远程 D1（先迁移再发代码）
npx wrangler d1 migrations apply substracker-db --remote

# 3. 构建 SPA，然后部署 Worker + 静态资源 + Cron
npm run build
npx wrangler deploy
```

> 用 GitHub Actions 部署时**不要**手动改 `wrangler.toml`：保持占位 `database_id`，在仓库 Secrets 中配置 `D1_DATABASE_ID`，部署 workflow 会在 runner 上替换（见 [CI/CD](#cicd)）。手动 `wrangler deploy` 才需要把真实 `database_id` 写进 `wrangler.toml`。

部署完成后访问 `https://<worker>.<subdomain>.workers.dev`（或绑定的自定义域名）：

1. `curl https://<your-worker>/api/health` 应返回 `{"ok":true}`。
2. 首次打开页面进入初始化表单，创建管理员（若设置了 `BOOTSTRAP_ADMIN_PASSWORD`，则直接登录）。
3. 至少配置一个通知渠道并点"测试"确认能收到；之后可按 [guide.md](guide.md) 创建订阅。

`wrangler.toml` 关键项：

| 配置 | 值 | 说明 |
|---|---|---|
| `main` | `src/worker/index.ts` | Worker 入口（fetch + scheduled） |
| `[assets]` | `directory = "./dist"`、`binding = "ASSETS"`、`not_found_handling = "single-page-application"`、`run_worker_first = true` | 静态资源由 Worker 托管；非 `/api` 路径回退到 `index.html` |
| `[[d1_databases]]` | `binding = "DB"`、`database_name = "substracker-db"`、`database_id = "<你的 ID>"`、`migrations_dir = "migrations"` | 仓库里是占位 ID，部署前必须替换（或用 CI 的 `D1_DATABASE_ID` 注入） |
| `[triggers]` | `crons = ["0 * * * *"]` | 每小时整点触发 `scheduled`；随 `wrangler deploy` 自动注册 |
| `compatibility_date` | `2025-02-01` | 可按需升级；升级后回归测试 |

### Secrets 与环境变量

| 名称 | 配置位置 | 必需 | 用途 |
|---|---|---|---|
| `BOOTSTRAP_ADMIN_PASSWORD` | Worker secret（`npx wrangler secret put`）或本地 `.dev.vars` | 否 | 在 setup 完成前预建管理员；设置后初始化表单被跳过，用该密码登录。初始化完成后不再生效，建议删除 secret |
| `BOOTSTRAP_ADMIN_USERNAME` | Worker secret 或 `[vars]` | 否 | 预建管理员用户名，默认 `admin` |
| `CLOUDFLARE_API_TOKEN` | GitHub Actions secret | 自动部署必需 | 部署用 API Token，需 Workers Scripts:Edit 与 D1:Edit 权限 |
| `CLOUDFLARE_ACCOUNT_ID` | GitHub Actions secret | 自动部署必需 | Cloudflare Account ID |
| `D1_DATABASE_ID` | GitHub Actions secret | 自动部署必需 | 生产 D1 数据库 UUID；workflow 用它替换 `wrangler.toml` 中的占位 `database_id`（必须是合法 UUID，且仓库文件仍含占位值，否则失败退出；不会回显） |

第三方触发令牌**不是**环境变量：在 设置 → 安全与 API 令牌 中点"生成令牌"创建，明文只显示一次，D1 只存 SHA-256 哈希。

Worker 运行时 secret（如 `BOOTSTRAP_ADMIN_PASSWORD`）不由部署 workflow 管理：首次部署后单独用 `npx wrangler secret put <NAME>` 或 Cloudflare Dashboard 设置。

### 运维 Runbook

**备份**

- 应用层：设置 → 备份与恢复 → 导出 JSON 备份（默认不含渠道密钥；需要完整迁移时再勾选包含密钥，并妥善保管）。
- 数据库层：`npx wrangler d1 export substracker-db --remote --output substracker-$(date +%F).sql`。
- 时间点恢复：Cloudflare D1 Time Travel 可用 `npx wrangler d1 time-travel info substracker-db` 查看可恢复点，`npx wrangler d1 time-travel restore substracker-db --timestamp <RFC3339>` 回滚（保留时长取决于套餐，以 Cloudflare 文档为准；执行前先导出当前数据）。

**恢复应用数据**

优先用设置页的"从 JSON 恢复"（支持合并/替换，先校验后整批写入）。`replace` 会清空订阅/付款/渠道/去重记录；`merge` 按 ID 覆盖并合并渠道配置。空备份替换必须显式确认。详见 [api.md](api.md#备份与恢复)。

**重置管理员密码 / 忘记密码**

系统没有在线找回入口；`app_settings` 中 `admin_password_hash`、`admin_username`、`jwt_secret`、`setup_completed` 是账号相关键。二选一：

```bash
# 方案 A：让下一条请求按 bootstrap 环境变量重新创建管理员
# 先把 BOOTSTRAP_ADMIN_PASSWORD 设成新密码（必要时设 BOOTSTRAP_ADMIN_USERNAME），再删除旧账号键：
npx wrangler secret put BOOTSTRAP_ADMIN_PASSWORD
npx wrangler d1 execute substracker-db --remote --command \
  "DELETE FROM app_settings WHERE key IN ('admin_password_hash','admin_username','jwt_secret','setup_completed')"
# 之后首次访问 /api/auth/session 会自动以 bootstrap 凭据创建管理员。
# 初始化完成后建议删除 secret：npx wrangler secret delete BOOTSTRAP_ADMIN_PASSWORD

# 方案 B：回到"首次访问"初始化流程
# 先确保没有配置 BOOTSTRAP_ADMIN_PASSWORD（删除 secret 或本地 .dev.vars 中的行），再执行同一条 DELETE，
# 然后刷新页面按向导重新创建管理员。
```

> 两种方案都会使所有现有会话失效（`jwt_secret` 被删除或重建）；订阅、付款、渠道、日志与第三方令牌不受影响。请只在确认没有其他管理员操作时执行。

**本地数据重置**：停止 `dev:worker`，删除 `.wrangler/state` 后重新 `npm run db:migrate:local`（仅本地，见 [development.md](development.md#d1-迁移与数据)）。

## CI/CD

两个 GitHub Actions 工作流位于 `.github/workflows/`：

- **`ci.yml`**：触发条件 `pull_request` 以及 push 到 `main`、`feat/**`；`permissions: contents: read`，同分支并发时取消旧运行。两个 Node 22 job（固定 `runs-on: ubuntu-24.04`，Playwright 1.57 的 Chromium 依赖包在更新 runner 上可能尚未提供），不需要任何 secrets：
  - `quality`：`npm ci` → `npm run typecheck` → `npm test` → `npm run build`，并上传 `dist/` artifact（保留 7 天）。
  - `e2e`：缓存 Playwright 浏览器 → `npx playwright install --with-deps chromium` → `npm run build` → `CI=true E2E_SKIP_BUILD=1 npm run e2e`（隔离 8788 / `.wrangler/e2e-<port>`）；失败时上传 `playwright-report/` 与 `test-results/`（保留 14 天）。
- **`deploy.yml`**：仅手动 `workflow_dispatch`（**不会**在 push/PR 触发）；`environment: production`（建议配置 required reviewers）；输入 `run_migrations`（默认 `true`）。步骤：checkout → Node 22 `npm ci` → typecheck → test → build → 校验 secrets → 用 `D1_DATABASE_ID` 替换 runner 上的 `wrangler.toml` 占位值 →（`run_migrations=true` 时）`d1 migrations apply substracker-db --remote` → `cloudflare/wrangler-action@v3` 执行 `deploy`。必需 secrets：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`D1_DATABASE_ID`。若关闭 `run_migrations`，请自行确保远程 D1 已迁移。

PR 模板（含测试、浏览器、i18n、文档、安全检查项）与 Issue 模板在 `.github/`。CI 配置变更时请同步更新本节。

## 安全加固与已知限制

已实现（细节见 [architecture.md](architecture.md#安全边界)）：PBKDF2 密码哈希 + 24h `HttpOnly; SameSite=Lax` JWT Cookie（HTTPS 加 `Secure`）；登出/改密轮换 `jwt_secret` 吊销旧会话；原子初始化（单 D1 batch + `INSERT OR IGNORE`，并发 setup 仅一个成功）；写请求 CSRF 校验（同源 `Origin` + JSON `Content-Type`）；严格输入校验与通用 500；密钥只写/掩码与日志脱敏；SSRF（协议/主机/IP 段 + DoH + 逐跳重定向 ≤3 + 10s 超时 + 16KB 响应上限）；恢复前严格校验（含 SSRF 与付款引用，`replace` 空备份需显式 `allowEmpty: true`）；登录与 `/api/notify` 基础限流；所有响应带 `nosniff`/`no-referrer`，API 另加 `no-store`。

已知限制与残余风险：

- **单管理员**：无多用户、RBAC、2FA、登录审计；无密码找回/邮箱验证，忘记密码需按上面的 Runbook 重置；`BOOTSTRAP_ADMIN_PASSWORD` 是引导凭据，初始化后应删除。
- **限流是尽力而为**：登录 60 次/5 分钟/IP（含成功登录，无按账号锁定）、通知 120 次/分钟/IP 只存在单个 Worker isolate 的内存中，不同 isolate/冷启动不共享，不能替代 WAF；setup 与其他端点不限流。IP 优先取 `cf-connecting-ip`；缺失时退回 `x-forwarded-for` 首跳，再缺失记为 `unknown`（本地开发时可能所有请求共享一个桶）。
- **SSRF 残余风险**：DoH 校验与实际 TCP 连接之间存在 DNS 重绑定窗口（未做 IP 固定）；DoH 仅一记录族失败时 fail-closed、A/AAAA 全部失败时 fail-open；DoH 结果与 Worker 实际解析器可能不一致。若渠道 URL 面向不可信输入，请额外在网络层限制出口或使用固定可信主机。
- **渠道密钥明文存储**：D1 需要保存明文才能发送；API 只返回掩码，但拥有 D1 或备份访问权的人可读取。导出备份勾选"包含密钥"时请按机密文件处理。
- **Cookie/浏览器防护**：应用自身未设置 CSP、HSTS、`X-Frame-Options`；Worker 默认 HTTPS，但如需更严格策略可在 Cloudflare 侧注入响应头。
- **Cron 粒度与提醒语义**：最小 1 小时；提醒为尽力而为的"至少一次"（去重键仅在至少一个渠道成功后写入）；渠道失败不会自动跨天重试；逾期重复提醒按小时桶（`floor(epochHour / repeatHours)`），不是精确间隔。
- **数据保留**：投递日志 30 天且最多 1000 条、调度运行 30 天且最多 500 条；删除的订阅会级联删除付款记录（无软删除/回收站）。
- **数据与依赖**：日期范围限 1900–2100（超界续订/自动推进被拒绝或跳过）；汇率依赖 `frankfurter.dev`，失败时回退缓存/内置静态汇率（界面标注 `fallback`）；JSON 备份只含设置、订阅、付款、渠道，不含管理员凭据、第三方令牌、日志、调度记录与汇率缓存，`replace` 也不清理日志；不兼容 v3，无 KV 迁移工具；应用未设置请求体大小上限（依赖 Cloudflare 平台限制），也未使用 CSRF Token（仅 Origin + Content-Type 校验）。

建议的额外加固（可选）：

- 在 Worker 前加 **Cloudflare Access**（仅允许自己的邮箱/身份）或 WAF 规则（限制登录/`/api/notify` 频率、封锁异常地区），尤其当站点对公网开放时；按需启用 Turnstile 保护登录页。
- 用强随机密码 + 密码管理器；初始化后删除 `BOOTSTRAP_ADMIN_PASSWORD`；定期轮换第三方令牌。
- 导出备份默认不勾选渠道密钥；包含密钥的备份放加密存储；定期用 `npx wrangler d1 export ... --remote` 或 Time Travel 做快照。
- 为 GitHub Actions 创建最小权限 API Token 并保护 `production` environment；为 Worker 绑定自定义域名、开启 SSL/TLS 严格模式。

## 可观测性

- **Worker 日志**：`npx wrangler tail` 实时查看；未捕获异常（`Unhandled worker error`）与调度跳过订阅的错误（`Scheduler: skipping subscription …`）打到 `console.error`，含堆栈但**不返回客户端**。
- **应用内日志**：活动日志页展示最近投递（含脱敏摘录）与每次调度运行统计；总览接口返回 `latestSchedulerRun`，调度运行 `reason` 会列出被跳过的坏订阅。
- **健康检查与 Cloudflare 侧**：`GET /api/health` 无鉴权，可用于外部 uptime 监控；Dashboard → Workers & Pages 看指标/日志，D1 看查询量/存储/错误，可结合 Cloudflare Notifications 告警。
- **无内置告警/错误上报**：未接入 Sentry 等；需要时可在 `onError`/`scheduler` 中接入第三方日志或通过 `wrangler tail` 转发。
