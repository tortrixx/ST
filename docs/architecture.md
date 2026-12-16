# 架构

SubsTracker v4 是一个单体全栈应用：**一个 Cloudflare Worker 同时托管 SPA 静态资源、REST API 与每小时 Cron**，数据全部存放在一个 D1（SQLite）数据库里。没有独立后端服务、没有外部 CSS/CDN 依赖，也没有 KV 拼接表。

```mermaid
flowchart LR
  B[浏览器 SPA] -->|HTTPS| W[Cloudflare Worker]
  C[Cron 0 * * * *] -->|scheduled| W
  W -->|/api/*| H[Hono 路由]
  W -->|其他路径| S[Static Assets<br/>dist/]
  H --> D[(D1<br/>8 张表)]
  W -->|通知| P[11 个通知渠道]
  W -->|DoH / 汇率| N[Cloudflare DoH<br/>frankfurter.dev]
```

## 界面加载与状态

总览随入口加载，分析、日志、设置和订阅弹窗按需加载。所有视图共用一份样式表。工作区刷新后只接收最后一次请求的结果，退出时使未完成的刷新失效。总览的快捷续订按订阅 ID 记录进行中的请求，切换视图不会重置，退出会话时清空。黑白灰用于导航与操作，状态色始终配合文字。线性动态图标从按需引入的单图标模块加载，颜色跟随 `currentColor`，并在 `prefers-reduced-motion: reduce` 下停用过渡动画。邮件依据提醒规则键选择单条提醒标题，主题行可独立变化。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | React 19、TypeScript、Vite 6；FabricKit 本地组件与 `--fabric-*` 黑白令牌（无 Tailwind）；`kubai-icons-react` 线性动态图标（MIT，按需单图标导入）；自研中英 i18n |
| API | Hono 4 on Cloudflare Workers（TypeScript） |
| 存储 | Cloudflare D1 + Wrangler SQL 迁移（`migrations/`） |
| 定时任务 | Workers Cron `0 * * * *`（每小时） |
| 鉴权 | PBKDF2-SHA256 密码哈希 + HMAC-SHA256 JWT 会话 Cookie |
| 测试 | Vitest（领域单测、Worker 路由 + 内存 D1、验收回归）、Playwright 浏览器 E2E |
| 工具链 | Node 22、npm、Wrangler 3、GitHub Actions |

## 仓库地图

| 路径 | 内容 |
|---|---|
| `src/domain/` | 纯领域逻辑：`time`（公历日期/时区）、`lunar`（1900–2100 农历）、`billing`（周期/续订/自动推进/重锚）、`reminders`（双轨提醒）、`expiry`（总览、详情、邮件与仪表盘共用的七天到期窗口）、`currency`（汇率/MRR/ARR/实付） |
| `src/worker/` | `index.ts`（fetch + scheduled 入口）、`app.ts`（路由挂载、CSRF 守卫、统一错误）、`http.ts`（JSON 解析、安全响应头）、`rate-limit.ts`、`auth/`、`db/repositories.ts`（全部 SQL）、`routes/`、`notify/`（渠道元数据/适配器/脱敏/SSRF、Resend HTML 邮件模板）、`scheduler.ts` |
| `src/client/` | `main.tsx`、`App.tsx`（导航、快捷键、命令菜单、弹窗）、`api/client.ts`、`pages/`（总览/分析/日志/设置/登录）、`components/`、`i18n/`、`lib/` |
| `src/components/fabricui/`、`src/lib/fabricui/` | 无依赖 UI 组件与其原生 JS 引擎（表格、日历、图表、命令菜单、Toast 等） |
| `public/` | 几何品牌 `favicon.svg` 与首屏主题脚本 `theme-init.js`（按 `prefers-color-scheme` 在首屏前设置 `data-theme`；外置以满足 CSP `script-src 'self'`） |
| `migrations/` | D1 Schema（`0001_init.sql`）；后续变更追加新迁移 |
| `tests/` | `client/`、`domain/`、`worker/`（`mock-d1.ts` 内存 D1）、`acceptance/` |
| `e2e/`、`scripts/` | Playwright 用例与本地隔离测试服务器脚本 |
| `docs/` | 本套文档；`docs/assets/` 存放截图 |

## 请求生命周期

1. 所有请求先进入 Worker 的 `fetch`（`[assets] run_worker_first = true`）；`/api/*` 交给 Hono，其余路径交给 `ASSETS.fetch`（SPA 回退到 `index.html`）。静态资源响应在返回前由 Worker 包装并附加安全响应头（CSP、XFO、HSTS 等，见[安全边界](#安全边界)；204/304 不携带 body）。
2. `/api` 中间件对写请求做两道防护：带了 `Origin` 时必须与请求 URL 同源；声明了 `Content-Type` 时必须是 `application/json`（无 body 的 DELETE/POST 可不带）。跨站表单类简单请求因此被挡在 415/403。
3. 需要登录的路由由 `requireAuth` 校验 `substracker_session` Cookie 中的 JWT（HMAC-SHA256、24h 过期、`sub` 必须等于当前管理员用户名）。
4. 请求体上限 10 MB（UTF-8 字节）：`/api` 中间件发现声明的 `Content-Length` 超限时在解析前返回 413 `PAYLOAD_TOO_LARGE`；`readJsonObject` 按字节流读取并在超过 10 MB 时取消读取并返回 413（分块请求、多字节 UTF-8 同样受限；统一由 `jsonBodyError` 映射），同时拒绝非法 JSON 与非对象（`null`/数组/标量）返回 400；只有续订、渠道测试等明确允许空 body 的接口传 `allowEmpty`。路由做字段校验（严格布尔、枚举、范围、日期格式）后调用领域函数与 `repositories`，写操作依赖 D1 batch / 条件更新保证一致。
5. 安全响应头：SPA/静态资源带 CSP（`default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data:`、`font-src 'self' data:`、`connect-src 'self'`、`object-src 'none'`、`base-uri 'self'`、`form-action 'self'`、`frame-ancestors 'none'`）、`X-Frame-Options: DENY`、`Permissions-Policy: camera=(), microphone=(), geolocation=()`、`Cross-Origin-Resource-Policy: same-origin`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`，HTTPS 下加 `Strict-Transport-Security`；`/api` 响应带 `X-Frame-Options`、`Permissions-Policy`、`Cache-Control: no-store` 与 `nosniff`/`no-referrer`。未知 `/api` 路由返回 JSON 404；未捕获异常记录到 Worker 日志并返回通用 `500 INTERNAL_ERROR`（不泄露 SQL/堆栈）。
6. 公开接口只有：`/api/health`、`/api/auth/session|setup|login|logout`、`/api/notify`（Bearer 第三方令牌）。

## Cron 生命周期

`scheduled` 入口调用 `runScheduler(env, scheduledTime)`，每次运行写入一条 `scheduler_runs` 记录。

1. 读取设置：时区、`digestHour`；`inWindow = digestHour === null || localHour >= digestHour`（摘要窗口从当日 `digestHour` 起持续到当天结束）。
2. 读取所有 `active` 订阅与全部渠道。**逐订阅 try/catch 隔离**：单条坏数据（例如超出 1900–2100 的农历 `auto_advance`）只跳过该订阅，运行仍为 `status='ok'`，并在 `reason` 中记录 `Skipped N subscription(s) with errors: …`；只有整轮级异常才记为 `status='error'`。
3. `auto_advance` 且已过期（`daysRemaining < 0`，到期当天不推进）时先追周期：用 CAS（`WHERE next_billing_date = 期望值 AND status='active' AND renewal_policy='auto_advance'`）更新下次账单日，并为每个已过周期写 `auto` 付款流水（`INSERT OR IGNORE` + 部分唯一索引幂等）。CAS 失败说明有并发写入，不写流水，重新读取后再评估提醒。单次追周期上限：公历 120 期、农历 60 期。
4. 评估提醒候选（见 [领域不变量](#领域不变量)）：偏移提醒 + 逾期重复提醒；逐个查询 `reminder_dedupe` 是否仍在有效期内。
5. 对每个候选：向所有已启用渠道发送（`dispatchNotification`）；逐渠道写 `delivery_logs`（脱敏后的错误/响应摘录）；**至少一个渠道发送成功才写入去重键**（偏移 48h；逾期 `max(48h, overdueRepeatHours × 2)`；键含订阅 ID、规则与账单日/小时桶），全部失败则保留重试机会。
6. 本轮结束：写 `scheduler_runs` 统计（检查/命中/去重/发送数；`auto_renewed_count` 是"被自动推进的订阅数"而非周期数；`in_window`、状态、原因），并清理过期去重键及超出保留范围（30 天 / 最近 1000 条投递、最近 500 次运行）的日志；整轮异常记录 `status='error'`。

## 数据模型

8 张表，全部定义在 `migrations/0001_init.sql`：

| 表 | 用途 | 关键约束 / 索引 |
|---|---|---|
| `app_settings` | 键值配置：`admin_username`、`admin_password_hash`、`jwt_secret`、`setup_completed`、`timezone`、`digest_hour`、`default_currency`、`third_party_token_hash` | PK `key`；setup 用单个 batch 原子写入 |
| `subscriptions` | 订阅定义与下次账单日 | `CHECK` 约束 status/renewal_policy/calendar_type/interval/end_of_month/overdue_repeat_hours；`idx_subscriptions_status_due(status, next_billing_date)` |
| `payment_records` | 付款流水（initial / manual / auto） | FK `subscription_id → subscriptions(id) ON DELETE CASCADE`；`idx_payments_sub_paid(subscription_id, paid_at DESC)`；**部分唯一索引** `(subscription_id, period_start, period_end) WHERE kind='auto'` 保证自动续订幂等 |
| `notification_channels` | 渠道配置（JSON）与启用状态 | PK `id`；密钥以明文存于 D1（发送时需要），API 读取时掩码 |
| `reminder_dedupe` | 提醒去重键与过期时间 | PK `dedupe_key`；`idx_reminder_dedupe_expires` |
| `delivery_logs` | 每次渠道投递的结果/错误/摘录 | `idx_delivery_logs_created(created_at DESC)` |
| `scheduler_runs` | 每次 Cron 运行的统计 | `idx_scheduler_runs_started(started_at DESC)` |
| `exchange_rates_cache` | 以 CNY 为 base 的汇率缓存 | PK `base_currency`；24h 有效 |

金额用 `REAL` 存储，日期用 `YYYY-MM-DD` 文本，时间戳用 ISO 8601 UTC 文本。读取路径对损坏/旧数据做防御式归一化（非法币种回退 `CNY`、非法金额回退 `null`、非法时区回退 `Asia/Shanghai`、非法 `digestHour` 回退 `null`；无法解析的订阅在统计中跳过），避免列表/仪表盘/日志接口 500。

## 领域不变量

### 日期与时间
- 账单日一律是**公历日历日期** `YYYY-MM-DD`（`YmdString`），加减天数用 UTC 纪元日计算，不随时区/DST 偏移；`daysRemaining = 下次账单日 - 今天`（本地时区的今天）。
- 时区只用于三件事：计算"今天"与本地小时（提醒窗口）、把付款时间戳映射到"本月/本年"（实付统计）、把用户选择的实付日持久化为该时区**本地中午**的 UTC 时间戳（`paidAt` 不因 DST 跨日漂移）。
- 写入/恢复校验支持范围 `1900-01-01`..`2100-12-31`；农历订阅必须落在农历表可换算范围内。

### 周期与月末钳制
- 周期 = `intervalValue`(1–1000) × `intervalUnit`(day/month/year)；预设：每周=7 天、每月=1 月、每季=3 月、每年=1 年，其余为自定义。
- 公历按月：默认按"日号钳制"，`1/31 → 2/28 → 3/28`；开启 `endOfMonth` 后每次对齐目标月最后一天，`1/31 → 2/28 → 3/31`。`endOfMonth` 仅在公历 + 月周期时生效，其他组合会被归一化为 `false`。
- 公历按年/月遇到闰年 2/29 等不存在日期时钳制到当月最后一天。
- 农历：内置 1900–2100 位表（含闰月及大小月），按月推进沿真实月序走（不跳过闰月）；日号超过目标月天数时钳制（如三十 → 廿九）；按年推进保持农历月号，目标年有同名闰月时沿用闰月。

### 续订与自动推进
- 状态：`active` / `paused` / `canceled`；续订策略：`manual_renew`（默认）/ `auto_advance` / `reset_on_pay`。只有 `active` 参与提醒和自动续订；非 active 续订返回 409。
- 手动续订：`paidAt` 默认今天且不能晚于今天；`cycles` 1–120。`periodStart = reset_on_pay ? paidAt : max(下次账单日, paidAt)`，`nextBillingDate = periodStart + 周期 × cycles`。付款流水的 `paidAt` 存 `paidAt` 当天本地中午。
- 自动推进：仅 `auto_advance` 且在**到期日之后**（`daysRemaining < 0`）触发；到期当天保留给 `offset 0` 提醒。每补一个周期写一条 `auto` 流水，`periodStart/periodEnd` 为该周期起止日，流水 `paidAt` 取 `periodStart` 当天本地中午（因此账期正确计入历史月份）。幂等由唯一索引兜底。
- 并发：续订与自动推进都用 CAS 条件更新；只有条件更新成功才写流水。续订冲突返回 409 `CONFLICT`。
- 当更新后进入 `active + auto_advance`（恢复自动顺延订阅或切换为自动顺延）且 `nextBillingDate` 已过期时，会把它重锚到"今天或之后的第一个周期日"，**不补记流水**，避免把未启用自动续订的时期补成已付款；恢复手动/按实付日重置订阅则保留原逾期日期，便于手动续订。账单日变化会清除 `overdueAcknowledgedAt`。
- 删除订阅会级联删除其付款记录；删除单条付款记录不会回退下次账单日。

### 双轨提醒
- **轨道 1：提前偏移提醒。** `reminderOffsetsDays` 为 0–365 的整数、最多 10 个，去重后降序保存（默认 `[7,3,1,0]`）。当 `daysRemaining` 命中某个偏移，且本地小时满足 `digestHour === null || localHour >= digestHour` 时发送（每天窗口从 `digestHour` 开启到当天结束，错过/失败/DST 跳小时可在后续小时补发；去重键防重复）。规则键 `offset_<days>`。
- **轨道 2：逾期重复提醒。** `daysRemaining < 0`、`overdueRepeatHours` 非空（1–168）且未确认时，不受 `digestHour` 限制，按 `floor(floor(now_ms/3600000) / overdueRepeatHours)` 小时桶发送；规则键 `overdue`。确认（`overdueAcknowledgedAt`）、续订、自动推进或修改账单日后停止。
- 通知内容：标题前缀 `[Upcoming]` / `[Due Today]` / `[Overdue]` + 订阅名；正文含到期状态、金额、策略、分类、农历日期（如有）、备注。
- 发送成功判定：至少一个已启用渠道返回成功才写去重键；渠道全部失败时本轮不写去重键，后续运行可重试。

### 财务口径
- 所有统计以设置中的默认货币展示；汇率以 CNY 为 base（`frankfurter.dev`，5s 超时；D1 缓存 24h；失败回退过期缓存，再回退内置静态汇率），响应中标注 `source`：`live` / `cache` / `fallback`。
- **MRR**：仅 `active` 且有金额的订阅，折算为月：按天 `amount × (365/12) / intervalValue`；按月 `amount / intervalValue`；按年 `amount / (12 × intervalValue)`；再换算到默认货币。**ARR = MRR × 12**。分类 MRR/ARR 同口径。
- **实付（actual spent）**：`payment_records` 按 `paidAt` 在设置时区下的年月归属；分别汇总本月/本年并换算到默认货币。注意初始付款 `initial`、手动续订 `manual`、自动续订 `auto` 都计入；删除付款记录会同步影响统计。
- 未来 7/30 天现金流（分析页）：仅 `active`、未过期且 `0 ≤ daysRemaining ≤ horizon`（含今天，共 horizon+1 个自然日）的订阅金额，换算后按日累计。

### 校验与错误
- 写接口对布尔字段严格（必须是布尔，不接受 `"true"`/`1`）；金额解析后必须是非负有限数（`null`/空串表示无金额；备份恢复则要求字面数字）；枚举必须命中；字符串会 trim，名称/分类/备注超限直接 400（120/60/2000；续订 `note` 超 500 截断）。备注 2000 的上限对创建、编辑、恢复统一，旧备份与旧数据不会被“恢复成功但无法再保存”。
- 未知服务端错误统一 500 通用文案；校验错误带具体消息与稳定 `code`（见 [api.md](api.md#错误码)）。恢复仅把 `BackupValidationError`/`SsrfValidationError` 映射为 400；写入阶段的 D1/内部异常记录日志并返回 500 `INTERNAL_ERROR`，不回显 SQL/约束细节。
- 列表/日志查询边界：订阅搜索 `q` 按 UTF-8 截断到 48 字节（D1 `LIKE` 模式上限 50 字节，生产 D1 与本地 SQLite 行为不同）；日志 `limit` 必须是 1–100 的整数、`before` 游标 ≤512 字符；付款/订阅 ID 在恢复时限定为字母、数字与 `_ . : -`（≤128），渠道 ID 不得重复。
- 并发一致性：PATCH 以读取到的 `updated_at` 做 CAS，输家 409 `CONFLICT`；续订/自动顺延的付款写入以唯一付款 ID 为准，若同毫秒重复提交导致失败方的条件 INSERT 也命中赢家行，会按本次付款 ID 补偿删除后再返回冲突/失败，避免重复流水。
- 汇率出站：`frankfurter.dev` 固定 HTTPS 主机，`redirect: "manual"` 不跟随重定向，5s 超时，响应 ≤256 KB，仅接受 3 字母币种代码与有限正数；任何异常回退缓存/内置兜底。

## 安全边界

- **认证**：单管理员；密码 PBKDF2-SHA256（100,000 次迭代、16 字节随机盐、32 字节哈希）；会话为 24h HS256 JWT，存于 `HttpOnly; SameSite=Lax; Path=/` Cookie，`Secure` 按请求 URL 是否为 HTTPS 决定（不信任 `X-Forwarded-Proto`）。`jwt_secret` 在 D1 中；修改密码、或已登录时登出会轮换 `jwt_secret`，使旧会话立即失效（登出接口对未认证请求是安全空操作，不会误伤他人会话）。
- **初始化**：`setup_completed='true'` **且**存在 `admin_password_hash` 才算完成；`/api/auth/setup` 先做状态检查（已初始化直接 409，不再计算 PBKDF2），未完成时按 20 次 / 5 分钟 / IP 限流，并用单个 D1 batch + `INSERT OR IGNORE` 做原子抢占，并发 setup 只有一个 201，其余 409。`BOOTSTRAP_ADMIN_PASSWORD` 仅在 setup 未完成时生效，且必须满足 8–256 位、`BOOTSTRAP_ADMIN_USERNAME` ≤64；不满足时忽略并记录告警（不打印密钥），保留正常 setup 表单。
- **CSRF / 浏览器边界**：不安全方法校验 `Origin` 同源（若携带）与 `Content-Type: application/json`（若声明）；不返回 CORS 头；Cookie `SameSite=Lax`。非浏览器客户端（curl、第三方 Bearer 调用）可不带 `Origin`。
- **密钥**：渠道密钥写入只入、读取只返回 `********` 与 `hasSecret` 布尔；留空或提交掩码不会覆盖旧值，只有显式 `clearSecrets` 才清除。第三方令牌只显示一次，D1 只存 SHA-256 哈希，比较使用常量时间。响应摘录与错误信息经 `redactSecrets`（显式密钥及 URL 编码/JSON 转义变体、URL 查询参数值与路径 token 段、`headersJson` 完整值及去认证方案后的裸 token、常见 token 模式）脱敏并截断（响应最多读 16KB、摘录 240 字符）。
- **SSRF**：渠道 URL 字段在保存/恢复时做同步校验 + Cloudflare DNS-over-HTTPS（A/AAAA）解析检查；实际请求使用手动跟随重定向（最多 3 跳，逐跳校验并解析），禁止内网/回环/链路本地/保留地址、`localhost`/`.local`/`.internal`、内嵌凭据、非 http(s)；请求 10s 超时。DoH 仅一记录族失败时 fail-closed，A/AAAA 全部失败时 fail-open（见 [deployment.md](deployment.md#安全加固与已知限制) 的残余风险）。
- **限流与上限**：登录 60 次 / 5 分钟 / IP、setup 20 次 / 5 分钟 / IP、`/api/notify` 120 次 / 分钟 / IP（优先 `cf-connecting-ip`，本地/无该头时退回 `x-forwarded-for` 首跳或 `unknown`），进程内滑动窗口，**仅按 isolate 生效**，是尽力而为的减速带；其余端点不限流。JSON 请求体上限 10 MB（UTF-8 字节流式检查，超限 413 `PAYLOAD_TOO_LARGE`）；`/api/notify` 的 `title` ≤200、`message` ≤4000、`channelIds` ≤32；日志分页 `limit` 1–100 整数、游标 ≤512 字符；搜索 `q` 截断到 48 字节。
- **D1 查询预算与调度**：Workers Free 每次调用最多 50 次 D1 查询（Paid 1000）。调度器基础查询约 7 次（settings、活跃订阅、渠道、写运行记录 + 3 条清理语句；启用 bootstrap 时另加 1 次），每条触发提醒按“去重查询 + 每个目标渠道写投递日志 + 成功后写去重键”计约 2–3 次（单渠道约 3 次），因此 Free 套餐单轮约 12–15 条单渠道触发提醒即接近上限；超出后该轮可能出现跳过/缺少运行记录。触发量大的部署应使用 Workers Paid 或减少提醒偏移/渠道；批量化优化列入 [ROADMAP](../ROADMAP.md)。
- **前端纵深**：`DataTable` 对行 `data-id` 与空状态标题/副标题做 HTML 转义（即使旧数据/异常 API 返回含 HTML 元字符的 ID 也不会注入 DOM）；自定义确认框打开时给对话框链以外的兄弟节点设置 `inert`；关闭的 tooltip 使用 `visibility: hidden`，不会因旧坐标在缩放后撑宽页面；正文/次要文字对比度按 WCAG AA 调整（深色 dim≈4.7–5.0:1、浅色 dim≈4.7–4.9:1）；开关控件带可访问名称；频道失败在中文界面映射为本地化提示（英文保留原始技术细节）；`Ctrl/⌘+Enter` 在任意弹窗内生效；初始会话请求失败显示“可重试”错误页而非登录页。
- **边界**：单管理员、无多用户/RBAC、无 2FA；无 CORS；未使用 CSRF Token（仅同源 `Origin` + JSON `Content-Type` 校验）；CSP 的 `style-src` 仍允许 `'unsafe-inline'`（React 内联样式与画布组件需要），HSTS 仅在 HTTPS 请求下发送；渠道密钥以明文存于 D1（发送时需要），备份可选择是否包含；`wrangler`/`vitest` 等开发工具链存在 dev-only 公告（生产依赖审计为 0），升级计划见 [ROADMAP](../ROADMAP.md)。
