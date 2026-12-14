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
2. **尽快完成初始化**：首次打开页面创建管理员（若设置了 `BOOTSTRAP_ADMIN_PASSWORD`，则直接登录）。
   > ⚠️ 首次初始化是**先到先得**的公开端点：若在完成 setup 前就把站点暴露在公网，扫描器可能抢先创建管理员。建议在首次部署前就配置 `BOOTSTRAP_ADMIN_PASSWORD`（或先启用 Cloudflare Access 再打开页面），初始化完成后立即删除该 secret。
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
| `BOOTSTRAP_ADMIN_PASSWORD` | Worker secret（`npx wrangler secret put`）或本地 `.dev.vars` | 否 | 在 setup 完成前预建管理员；设置后初始化表单被跳过，用该密码登录。**必须 8–256 位**，否则忽略并保留初始化表单；初始化完成后不再生效，建议删除 secret |
| `BOOTSTRAP_ADMIN_USERNAME` | Worker secret 或 `[vars]` | 否 | 预建管理员用户名，默认 `admin`；**≤64 字符**，超长会被忽略 |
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

- **`ci.yml`**：触发条件 `pull_request` 以及 push 到 `main`、`feat/**`；`permissions: contents: read`，同分支并发时取消旧运行；**全部 GitHub Actions 固定到 commit SHA**（tag 可移动，SHA 不可）。两个 Node 22 job（固定 `runs-on: ubuntu-24.04`，Playwright 1.57 的 Chromium 依赖包在更新 runner 上可能尚未提供），不需要任何 secrets：
  - `quality`：`npm ci` → `npm run audit:prod`（`npm audit --omit=dev --audit-level=high`，生产依赖必须 0 漏洞）→ `npm run typecheck` → `npm test` → `npm run build`，并上传 `dist/` artifact（保留 7 天）。
  - `e2e`：缓存 Playwright 浏览器 → `npx playwright install --with-deps chromium` → `npm run build` → `CI=true E2E_SKIP_BUILD=1 npm run e2e`（隔离 8788 / `.wrangler/e2e-<port>`，含 CSP/HSTS 等安全响应头断言）；失败时上传 `playwright-report/` 与 `test-results/`（保留 14 天）。
- **`deploy.yml`**：仅手动 `workflow_dispatch`（**不会**在 push/PR 触发）；`environment: production`（建议配置 required reviewers）；输入 `run_migrations`（默认 `true`）；`checkout`/`setup-node`/`cloudflare/wrangler-action` 均固定到 commit SHA。步骤：checkout → Node 22 → 校验 secrets → 用 `D1_DATABASE_ID` 替换 runner 上的 `wrangler.toml` 占位值 → `npm ci` → typecheck → test → build →（`run_migrations=true` 时）`d1 migrations apply substracker-db --remote` → `wrangler-action` 执行 `deploy`。必需 secrets：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`D1_DATABASE_ID`。若关闭 `run_migrations`，请自行确保远程 D1 已迁移。

PR 模板（含测试、浏览器、i18n、文档、安全检查项）与 Issue 模板在 `.github/`。CI 配置变更时请同步更新本节。

## 安全加固与已知限制

已实现（细节见 [architecture.md](architecture.md#安全边界)）：PBKDF2 密码哈希 + 24h `HttpOnly; SameSite=Lax` JWT Cookie（HTTPS 加 `Secure`）；登出/改密轮换 `jwt_secret` 吊销旧会话；原子初始化（单 D1 batch + `INSERT OR IGNORE`，已初始化时先返回 409、setup 按 20 次/5 分钟/IP 限流，并发 setup 仅一个成功，bootstrap 凭据同样受 8–256/≤64 策略约束）；写请求 CSRF 校验（同源 `Origin` + JSON `Content-Type`）；严格输入校验、10 MB UTF-8 字节流式请求体上限（声明超限与分块/多字节超限均 413 `PAYLOAD_TOO_LARGE`）与通用 500；恢复校验错误 400、内部 D1 错误 500 不回显细节；PATCH CAS（并发 409 `CONFLICT`）；同毫秒续订/自动顺延不会重复写付款；ID 字符集/唯一性与渠道 ID 唯一性校验；密钥只写/掩码与日志脱敏（含 URL 路径 token 与请求头裸 token）；SSRF（协议/主机/IP 段 + DoH + 逐跳重定向 ≤3 + 10s 超时 + 16KB 响应上限）；恢复前严格校验（含 SSRF 与付款引用，`replace` 空备份需显式 `allowEmpty: true`）；登录（60 次/5 分钟/IP）、初始化（20 次/5 分钟/IP）与 `/api/notify`（120 次/分钟/IP）限流；安全响应头——SPA/静态资源带 CSP（`default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`object-src 'none'`、`frame-ancestors 'none'` 等）、`X-Frame-Options: DENY`、`Permissions-Policy`、`Cross-Origin-Resource-Policy: same-origin`、`nosniff`、`no-referrer`，HTTPS 下加 `Strict-Transport-Security`；API 响应带 `X-Frame-Options`、`Permissions-Policy`、`Cache-Control: no-store` 与 `nosniff`/`no-referrer`；首屏主题脚本外置为 `public/theme-init.js`（`index.html` 无内联脚本），以保持 `script-src 'self'`。

已知限制与残余风险：

- **单管理员**：无多用户、RBAC、2FA、登录审计；无密码找回/邮箱验证，忘记密码需按上面的 Runbook 重置；`BOOTSTRAP_ADMIN_PASSWORD` 是引导凭据，初始化后应删除。
- **限流是尽力而为**：登录 60 次/5 分钟/IP（含成功登录，无按账号锁定）、初始化 20 次/5 分钟/IP、通知 120 次/分钟/IP 只存在单个 Worker isolate 的内存中，不同 isolate/冷启动不共享，不能替代 WAF；其他端点不限流。IP 优先取 `cf-connecting-ip`；缺失时退回 `x-forwarded-for` 首跳，再缺失记为 `unknown`（本地开发时可能所有请求共享一个桶）。
- **首次初始化先到先得**：`/api/auth/setup` 是公开端点，原子抢占只防止创建两个管理员，不阻止扫描器抢先创建第一个管理员；请先配置 `BOOTSTRAP_ADMIN_PASSWORD` 或先启用 Cloudflare Access 再公开站点。
- **D1 免费套餐查询预算**：Workers Free 每次 Worker 调用最多 50 次 D1 查询（Paid 1000）。调度器基础查询约 7 次（settings、活跃订阅、渠道、写运行记录 + 3 条清理语句；启用 bootstrap 时另加 1 次），每条触发提醒约 2–3 次查询（去重查询 + 每渠道写投递日志 + 成功后写去重键），因此单轮约 12–15 条**单渠道**触发提醒（或更少的多渠道提醒）即可能触顶；超出后该轮可能跳过订阅或缺少 `scheduler_runs` 记录。触发量大的部署请使用 Workers Paid，或减少提醒偏移/启用渠道；批量化优化见 [ROADMAP](../ROADMAP.md)。
- **搜索与分页边界**：订阅搜索 `q` 按 UTF-8 截断到 48 字节（D1 `LIKE` 模式上限 50 字节；本地 SQLite 不会报错，生产 D1 会）；日志分页 `limit` 为 1–100 整数、游标 ≤512 字符；备注上限统一 2000 字符。
- **SSRF 残余风险**：DoH 校验与实际 TCP 连接之间存在 DNS 重绑定窗口（未做 IP 固定）；DoH 仅一记录族失败时 fail-closed、A/AAAA 全部失败时 fail-open；DoH 结果与 Worker 实际解析器可能不一致。若渠道 URL 面向不可信输入，请额外在网络层限制出口或使用固定可信主机。
- **渠道密钥明文存储**：D1 需要保存明文才能发送；API 只返回掩码，但拥有 D1 或备份访问权的人可读取。导出备份勾选"包含密钥"时请按机密文件处理。
- **CSP / 浏览器防护的边界**：已启用 CSP、`X-Frame-Options: DENY`、`Permissions-Policy`、CORP、`nosniff`、`no-referrer` 与 HSTS（仅 HTTPS 请求发送；本地 HTTP 不发送）；`style-src` 仍允许 `'unsafe-inline'`（React 内联样式与画布组件需要，尚未用 nonce/hash 收紧）；未使用 CSRF Token（仅 Origin + Content-Type 校验）。如需更严格策略可在 Cloudflare 侧补充，但避免与 Worker 已发送的同名响应头冲突（先确认合并/覆盖行为）。
- **Cron 粒度与提醒语义**：最小 1 小时；提醒为尽力而为的"至少一次"（去重键仅在至少一个渠道成功后写入）；渠道失败不会自动跨天重试；逾期重复提醒按小时桶（`floor(epochHour / repeatHours)`），不是精确间隔。
- **数据保留**：投递日志 30 天且最多 1000 条、调度运行 30 天且最多 500 条；删除的订阅会级联删除付款记录（无软删除/回收站）。
- **数据与依赖**：日期范围限 1900–2100（超界续订/自动推进被拒绝或跳过）；汇率依赖 `frankfurter.dev`（不跟随重定向、5s 超时、响应 ≤256 KB、仅接受 3 字母币种代码，失败回退缓存/内置静态汇率，界面标注 `fallback`）；JSON 备份只含设置、订阅、付款、渠道，不含管理员凭据、第三方令牌、日志、调度记录与汇率缓存，`replace` 也不清理日志；不兼容 v3，无 KV 迁移工具；JSON 请求体（含备份恢复）上限 10 MB（按 UTF-8 字节流式计算）；`npm run audit:prod` 当前 0 个生产依赖漏洞，但 `wrangler`/`vitest` 传递依赖（如 `sharp`、`ws`、`zod`、`tinypool`）仍有 dev-only 公告——不进入生产包、不阻塞 CI，升级计划见 [ROADMAP](../ROADMAP.md)。

建议的额外加固（可选）：

- 在 Worker 前加 **Cloudflare Access**（仅允许自己的邮箱/身份）或 WAF 规则（限制登录/`/api/notify` 频率、封锁异常地区），尤其当站点对公网开放时；按需启用 Turnstile 保护登录页。
- 用强随机密码 + 密码管理器；初始化后删除 `BOOTSTRAP_ADMIN_PASSWORD`；定期轮换第三方令牌。
- 导出备份默认不勾选渠道密钥；包含密钥的备份放加密存储；定期用 `npx wrangler d1 export ... --remote` 或 Time Travel 做快照。
- 为 GitHub Actions 创建最小权限 API Token 并保护 `production` environment；为 Worker 绑定自定义域名、开启 SSL/TLS 严格模式。
- 定期运行 `npm run audit:prod` 并升级 `wrangler` / `vitest` 等开发工具链；升级 Playwright 或 CI runner 前先验证 Chromium 可安装。

## 发布与版本（维护者）

版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)（当前 `4.0.0`），发布记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。标准流程：

1. **准备发布 PR**：把 [CHANGELOG](../CHANGELOG.md) 的 `[Unreleased]` 条目整理到新版本号与日期下，同步升级 `package.json` 的 `version`；检查 README 的测试基线/badge、`ROADMAP` 勾选与 `docs/lessons-learned.md` 是否已更新。
2. **合并并等 CI 全绿**：PR 合并到 `main` 后确认 `CI`（`quality` + `e2e`）在 `main` 上通过；不要绕过必需检查。
3. **打标签并创建 Release**：

   ```bash
   git checkout main && git pull --ff-only
   git tag -a v4.0.1 -m "SubsTracker v4.0.1"
   git push origin v4.0.1
   gh release create v4.0.1 --title "SubsTracker v4.0.1" --notes-file /tmp/release-notes.md
   ```

   Release notes 建议包含：亮点、升级/迁移注意（如 D1 迁移、`npm run build` 步骤变化）、安全修复、验证基线（测试/E2E 数量）与已知限制；完整条目链接 `CHANGELOG.md`。
4. **部署（如需）**：走 `Actions → Deploy (manual)`，确认 Secrets 与 `D1_DATABASE_ID`；若含迁移，先跑迁移再部署（见上方 CI/CD 与迁移说明）。
5. **上线冒烟**：`/api/health`、初始化/登录、新建一条测试订阅并续订、渠道测试、导出备份；检查 Worker 日志（`npx wrangler tail`）与活动日志。
6. **收尾**：在 `[Unreleased]` 保留空占位、把本次经验沉淀到 [lessons-learned](lessons-learned.md)、更新 [ROADMAP](../ROADMAP.md) 状态与发布链接。

> 本仓库已发布 `v4.0.0`（PR [#1](https://github.com/tortrixx/ST/pull/1)，合并提交 `cc766fd`）。发布前完整验证见 PR 描述与评论；当前 `main` 的 CI 状态以 Actions 为准。

## 可观测性

- **Worker 日志**：`npx wrangler tail` 实时查看；未捕获异常（`Unhandled worker error`）与调度跳过订阅的错误（`Scheduler: skipping subscription …`）打到 `console.error`，含堆栈但**不返回客户端**。
- **应用内日志**：活动日志页展示最近投递（含脱敏摘录）与每次调度运行统计；总览接口返回 `latestSchedulerRun`，调度运行 `reason` 会列出被跳过的坏订阅。
- **健康检查与 Cloudflare 侧**：`GET /api/health` 无鉴权，可用于外部 uptime 监控；Dashboard → Workers & Pages 看指标/日志，D1 看查询量/存储/错误，可结合 Cloudflare Notifications 告警。
- **无内置告警/错误上报**：未接入 Sentry 等；需要时可在 `onError`/`scheduler` 中接入第三方日志或通过 `wrangler tail` 转发。
