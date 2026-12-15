# API 参考

所有接口挂在 `/api` 下，请求/响应均为 JSON（`Content-Type: application/json`）。除明确标注"公开"的接口外，都需要登录后的会话 Cookie；`/api/notify` 使用第三方 Bearer 令牌。

## 约定

- **会话**：`POST /api/auth/login` 或 `/api/auth/setup` 成功后返回 `Set-Cookie: substracker_session=<JWT>; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400[; Secure]`。走 `fetch` 时带 `credentials: 'same-origin'`。
- **写请求防护**：非 GET/HEAD/OPTIONS 请求若携带 `Origin`，必须与请求 URL 同源，否则 `403 CSRF_BLOCKED`；若声明了 `Content-Type`，必须是 `application/json`，否则 `415 UNSUPPORTED_MEDIA_TYPE`。curl 等非浏览器客户端可以不传 `Origin`，但发 JSON body 时请显式加 `Content-Type: application/json`。
- **请求体**：必须是 JSON 对象；非法 JSON、`null`、数组、标量返回 `400 BAD_REQUEST`。仅续订、渠道测试等接口允许空 body。未声明的字段忽略。JSON 请求体上限 **10 MB（UTF-8 字节）**：声明 `Content-Length` 超限时在解析前返回 `413 PAYLOAD_TOO_LARGE`；未声明长度或分块传输时按字节流读取并在超过 10 MB 时中止并返回 413（多字节 UTF-8 字符按实际字节计算；备份恢复同样受限）。
- **错误格式**：`{ "error": "可读消息", "code": "稳定错误码" }`。未捕获异常只返回 `{ "error": "Internal Server Error", "code": "INTERNAL_ERROR" }`，细节只写 Worker 日志。
- **响应头**：SPA/静态资源带 CSP（`default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data:`、`font-src 'self' data:`、`connect-src 'self'`、`object-src 'none'`、`base-uri 'self'`、`form-action 'self'`、`frame-ancestors 'none'`）、`X-Frame-Options: DENY`、`Permissions-Policy: camera=(), microphone=(), geolocation=()`、`Cross-Origin-Resource-Policy: same-origin`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`，HTTPS 下加 `Strict-Transport-Security: max-age=31536000; includeSubDomains`。API 响应带 `X-Frame-Options: DENY`、`Permissions-Policy`、`Cache-Control: no-store`、`nosniff`、`no-referrer`。
- **时间**：日期用 `YYYY-MM-DD`；时间戳用 ISO 8601 UTC。`daysRemaining` 以设置时区的"今天"计算。
- **限流**：`/api/auth/login` 每 IP 60 次 / 5 分钟；`/api/auth/setup` 每 IP 20 次 / 5 分钟；`/api/notify` 每 IP 120 次 / 分钟。超限返回 `429 RATE_LIMITED` 和 `Retry-After`（秒）。三者均为 isolate 内内存计数，见 [deployment.md](deployment.md#安全加固与已知限制)。

## 错误码

| code | HTTP | 含义 |
|---|---|---|
| `BAD_REQUEST` | 400 | JSON 非法、非对象或缺失必填请求体 |
| `VALIDATION_ERROR` | 400 | 字段/业务校验失败（消息说明具体字段） |
| `SSRF_BLOCKED` | 400 | 渠道 URL 指向被禁止的地址/协议/主机（保存渠道或恢复备份时） |
| `RESTORE_ERROR` | 400 | 备份结构、版本、字段或引用校验失败（内部数据库错误返回 500 `INTERNAL_ERROR`，不泄露细节） |
| `UNAUTHORIZED` | 401 | 未登录、会话失效，或 `/api/notify` 令牌缺失/错误 |
| `INVALID_CREDENTIALS` | 401 | 登录用户名或密码错误 |
| `INVALID_PASSWORD` | 401 | 修改密码时当前密码错误 |
| `CSRF_BLOCKED` | 403 | 跨源写请求 |
| `NOT_FOUND` | 404 | 路由、订阅、渠道或付款记录不存在 |
| `PAYLOAD_TOO_LARGE` | 413 | JSON 请求体超过 10 MB（声明长度解析前拒绝，或流式读取超限） |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | 写请求声明了非 JSON 的 `Content-Type` |
| `ALREADY_SETUP` | 409 | 已完成初始化，`/api/auth/setup` 被拒绝 |
| `SETUP_REQUIRED` | 409 | 尚未初始化，不能登录 |
| `SUBSCRIPTION_NOT_ACTIVE` | 409 | 续订非 `active` 订阅，或并发期间状态已变 |
| `CONFLICT` | 409 | `PATCH` 或续订时目标行已被并发修改（CAS 失败），刷新后重试 |
| `RATE_LIMITED` | 429 | 触发登录、初始化或通知限流 |
| `INTERNAL_ERROR` | 500 | 未捕获异常或恢复时的内部数据库错误（不含 SQL/堆栈/约束细节） |

## 认证与初始化

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/auth/session` | 公开 | 返回 `{authenticated, setupRequired, username?}`。`setup_completed='true'` 且存在 `admin_password_hash` 才算完成；未完成时返回 `{authenticated:false, setupRequired:true}` |
| POST | `/api/auth/setup` | 公开 | 初始化管理员。body：`username`（1–64）、`password`（8–256）、`timezone?`（默认 `Asia/Shanghai`）、`digestHour?`（`null` 或 0–23，默认 9）、`defaultCurrency?`（支持币种，默认 `CNY`）。成功 201 `{ok:true, username}` 并种 Cookie；已初始化时**先做状态检查**直接返回 409 `ALREADY_SETUP`（不计算 PBKDF2）；并发 setup 仍只有一个成功，其余 409；未完成时按 20 次 / 5 分钟 / IP 限流（429）。凭据与 `setup_completed` 在单个 D1 batch 中原子写入 |
| POST | `/api/auth/login` | 公开 | body：`username`、`password`。成功 `{ok:true, username}` 并种 Cookie；未初始化 409 `SETUP_REQUIRED`；错误 401 `INVALID_CREDENTIALS`；限流 429 |
| POST | `/api/auth/logout` | 公开（带有效会话时生效） | 清除 Cookie 并返回 `{ok:true}`。若请求携带有效会话，会轮换 `jwt_secret`，**吊销所有现有会话**；未认证调用是空操作，不会误伤他人 |
| GET | `/api/health` | 公开 | `{ok:true}`，用于探活 |

管理员密码、`jwt_secret` 只存 D1；`BOOTSTRAP_ADMIN_PASSWORD` 环境变量在初始化完成前可预建管理员（密码须 8–256 位；`BOOTSTRAP_ADMIN_USERNAME` 须 ≤64，否则忽略并保留 setup 表单，见 [deployment.md](deployment.md#secrets-与环境变量)）。

## 仪表盘与设置

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/dashboard` | 会话 | 返回 `defaultCurrency`、`timezone`、`today`、`mrrNormalized`、`arrNormalized`、`actualSpentThisMonth`、`actualSpentThisYear`、`counts{active,paused,canceled,overdue,dueWithin7Days,dueWithin30Days}`、`upcoming7Days/30Days`、`categoryBreakdown[{category,count,mrrNormalized,arrNormalized}]`、`exchangeRates{base,rates,fetchedAt,source}`、`latestSchedulerRun` |
| GET | `/api/settings` | 会话 | `{adminUsername, timezone, digestHour, defaultCurrency, setupCompleted, hasThirdPartyToken}` |
| PATCH | `/api/settings` | 会话 | 可更新 `adminUsername`、`timezone`、`digestHour`（`null` 或 0–23）、`defaultCurrency`、`newPassword`（需同时提供 `currentPassword`，8–256）。改密码或改用户名会刷新当前会话 Cookie；改密码同时轮换 `jwt_secret` 使其他会话失效。返回 `{settings, passwordChanged}`；当前密码错误 401 `INVALID_PASSWORD` |
| POST | `/api/settings/third-party-token` | 会话 | 生成/轮换第三方令牌，返回 `{token, hasThirdPartyToken:true}`。**明文只显示这一次**；D1 只存 SHA-256，旧令牌立即失效 |

## 订阅

订阅对象（DTO）字段：`id, name, category, status, renewalPolicy, calendarType, intervalValue, intervalUnit, endOfMonth, startDate, nextBillingDate, amount, currency, reminderOffsetsDays, overdueRepeatHours, overdueAcknowledgedAt, notes, createdAt, updatedAt`，另有派生字段 `daysRemaining`、`nextReminderDate`（下一次命中的提醒日 `YYYY-MM-DD` 或 `null`）、`lunarNextBillingDate`（农历订阅的下次账单日农历文本或 `null`）。

| 方法 | 路径 | 权限 | 请求 | 响应 / 错误 |
|---|---|---|---|---|
| GET | `/api/subscriptions?status=&category=&q=` | 会话 | `status` 可省略或 `all`/`active`/`paused`/`canceled`；`category` 精确匹配；`q` 模糊搜索 name/category/notes（按 UTF-8 截断到 48 字节以适配 D1 `LIKE` 50 字节上限） | `{items, total}`，按 状态(active→paused→canceled) 再按 `daysRemaining` 升序；非法 status 400 |
| POST | `/api/subscriptions` | 会话 | 必填 `name`（≤120）、`nextBillingDate`（公历 1900-01-01..2100-12-31；农历须在农历表可换算范围）；可选 `category`(≤60)、`status`、`renewalPolicy`、`calendarType`、`intervalValue`(1–1000，默认 1)、`intervalUnit`(默认 month)、`endOfMonth`(严格布尔，默认 false)、`startDate`（同日期范围）、`amount`(≥0 或 null)、`currency`、`reminderOffsetsDays`(默认 `[7,3,1,0]`)、`overdueRepeatHours`(1–168 或 null)、`notes`(≤2000)、`recordInitialPayment`(严格布尔，默认 false；为 true 时同时写一条 `initial` 付款记录，`paidAt` 为创建时刻) | 201 `{subscription}` |
| GET | `/api/subscriptions/:id` | 会话 | — | `{subscription, payments}`（付款按 `paid_at`、`created_at`、`id` 倒序）；404 |
| PATCH | `/api/subscriptions/:id` | 会话 | 任意上述可写字段的局部更新；`startDate:null` 清空 | `{subscription}`。并发修改（读取后 `updated_at` 已变化）返回 409 `CONFLICT`，不会覆盖他人修改。若更新后进入 `active + auto_advance`（从暂停/取消恢复自动顺延订阅，或切换为自动顺延）且账单日已过期，会把 `nextBillingDate` 重锚到 today 或之后的第一个周期日（不补流水）；恢复手动续订/按实付日重置订阅时保留原逾期日期以便手动续订。账单日变化时清空 `overdueAcknowledgedAt` |
| DELETE | `/api/subscriptions/:id` | 会话 | — | `{ok:true, id}`；级联删除付款记录；404 |
| POST | `/api/subscriptions/:id/renew` | 会话 | body 可为空。`paidAt?`(`YYYY-MM-DD`，默认今天，**不能晚于今天**，范围 1900-01-01..2100-12-31)、`cycles?`(1–120，默认 1)、`amount?`(覆盖本期金额)、`note?`(≤500，超出截断) | `{subscription, payment}`。非 active 409 `SUBSCRIPTION_NOT_ACTIVE`；并发修改 409 `CONFLICT`；结果超出 1900–2100（如农历推进超出 2100）400 |
| POST | `/api/subscriptions/:id/acknowledge` | 会话 | 空 body | `{subscription}`，写入 `overdueAcknowledgedAt` 停止逾期重复提醒；404 |
| POST | `/api/subscriptions/:id/test-notify` | 会话 | 空 body | 立即向**所有已启用渠道**发送一条测试提醒（按当前剩余天数构造消息），写入 `ruleKey='manual_test'` 的投递日志；`{ok, results[{channelId,status,error?,responseExcerpt?}]}`，`ok` 表示至少一个渠道成功 |
| GET | `/api/subscriptions/:id/payments` | 会话 | — | `{items}`；订阅不存在 404 |
| DELETE | `/api/subscriptions/:id/payments/:paymentId` | 会话 | — | `{ok:true, id}`；仅删除该条流水，**不回退**下次账单日；404 |

续订语义：`periodStart = reset_on_pay ? paidAt : max(下次账单日, paidAt)`，`nextBillingDate = periodStart + 周期 × cycles`。`payment.paidAt` 存为 `paidAt` 当天在设置时区本地中午的 UTC 时间戳，确保实付统计归入正确月份。`auto_advance` 的自动流水由 Cron 生成，不走此接口。

## 通知渠道

渠道 ID 固定为：`telegram, bark, notifyx, webhook, wecom, resend, gotify, serverchan, pushplus, ntfy, wpush`。字段与必填项见 [guide.md](guide.md#通知渠道)。

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/channels` | 会话 | `{items}`，固定顺序返回全部 11 个渠道。密钥字段统一替换为 `********`，另给 `secretFields` 与 `hasSecret{field:boolean}`；未配置渠道返回默认值 |
| PUT | `/api/channels/:id` | 会话 | body：`enabled?`(严格布尔)、`config?`(对象)、`clearSecrets?`(密钥字段名数组)。非密钥字段与已有配置合并；密钥字段为空或等于 `********` 时保留旧值，`clearSecrets` 中的字段被清空；布尔配置项必须传布尔；Resend 启用（`enabled:true`）时非空 `fromEmail` / `toEmail` 必须是合法邮箱（空值可保存为草稿；关闭状态的旧值可保存以便停用/修复）。所有 URL 字段做 SSRF 校验（含 DoH）。返回 `{channel}`（同样掩码）；未知渠道 404；SSRF 失败 400 `SSRF_BLOCKED`；邮箱格式 400 `VALIDATION_ERROR` |
| POST | `/api/channels/:id/test` | 会话 | body 可为空或 `{config?, clearSecrets?}`（可测试未保存草稿，按合并规则处理密钥和清除意图）。直接向该渠道发送一条测试消息，**不要求 enabled、不写投递日志**；Resend 传入当前时间与设置中的 `timezone`，用「已过期 / 今天到期 / 3 天后到期」（`已过期 2 天` / `今天到期` / `3 天后到期`）三条示例订阅渲染纯白 HTML 模板与纯文本回退。返回 `{ok, channelId, error?, responseExcerpt?}`（发送失败仍是 200） |

## 日志

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/logs/deliveries?limit=&before=` | 会话 | 投递日志，倒序。`limit` 默认 30，须为 1–100 的整数（非整数/越界 400）；`before` 传上一页返回的 `nextBefore`（不透明游标，编码 `(created_at, id)` 复合键，同一时间戳也不会漏/重；兼容旧 ISO 时间戳游标，长度 ≤512，非法 400）。返回 `{items, nextBefore, hasMore}` |
| GET | `/api/logs/scheduler?limit=&before=` | 会话 | 调度运行记录，分页规则同上，返回 `{items, nextBefore, hasMore}` |

投递日志字段：`id, runId, subscriptionId, ruleKey, channelId, status('sent'|'failed'), errorMessage, responseExcerpt, createdAt`。`ruleKey` 取值：`offset_<days>`、`overdue`、`manual_test`、`third_party_api`。调度记录字段：`id, startedAt, finishedAt, timezone, localHour, inWindow, checkedCount, matchedCount, dedupedCount, sentCount, autoRenewedCount, status('ok'|'error'), reason`。

## 备份与恢复

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/backup` | 会话 | 导出 `version:4` 的 JSON：`exportedAt`、`settings{timezone,digestHour,defaultCurrency}`、`subscriptions`、`payments`、`channels`（含 enabled/updatedAt）。默认移除渠道密钥；`?includeChannelSecrets=1` 或 `true` 时包含明文密钥（请妥善保管该文件） |
| POST | `/api/restore` | 会话 | body：`{backup, mode:'merge' 或 'replace', allowEmpty?}`。成功 `{ok:true, mode, restored:{subscriptions,payments,channels}}` |

恢复规则：

- `backup` 必须是 `version: 4` 的对象；`settings` 必填且严格校验（`timezone` 为合法 IANA、`defaultCurrency` 受支持、`digestHour` 为 `null` 或 0–23，非法值直接拒绝而非回退默认）；`subscriptions` 与 `payments` 为数组；`exportedAt`（若提供）必须是合法 ISO 时间戳。请求体（含备份）上限 10 MB，超限 413 `PAYLOAD_TOO_LARGE`。
- 逐条严格校验：ID 唯一（≤128，仅允许字母、数字与 `_ . : -`）、名称（1–120）、分类（≤60）、备注（≤2000）、状态/策略/日历/周期枚举、`endOfMonth` 布尔、金额非负有限数或 null、币种受支持、日期合法且落在支持范围（公历 1900–2100；农历须可换算）、提醒偏移/逾期间隔范围、所有时间戳为合法 ISO；付款的 `paidAt` 合法、`periodStart/periodEnd` 为合法日期、`kind` 合法、备注 ≤500；渠道 ID 不得重复。所有校验在写库前完成，失败时数据保持不变。
- `mode='replace'`：先删除 `payment_records`、`subscriptions`、`notification_channels`、`reminder_dedupe`，再写入备份中的设置与数据（单个 D1 batch）。**不删除**管理员凭据、`jwt_secret`、第三方令牌哈希、投递日志、调度记录与汇率缓存。且**空订阅列表必须显式 `allowEmpty: true`**：非布尔值返回 400 `VALIDATION_ERROR`；`false`/缺省返回 400 `RESTORE_ERROR`。
- `mode='merge'`：按 ID upsert；已有同 ID 订阅/付款被覆盖；渠道配置与现有配置合并（备份中缺失或为 `********` 的密钥保留现有值）；未出现在备份里的现有数据保留。
- 两种模式都会在写入前校验：每个付款的 `subscriptionId` 必须属于"备份中的订阅 ∪ 数据库已有订阅"（`replace` 模式只认备份内订阅），否则 400 `RESTORE_ERROR`。
- 渠道：ID 必须是 11 个合法渠道之一（未知 ID 拒绝），`enabled` 为严格布尔，布尔配置项必须为布尔，`updatedAt` 为 ISO 或 `null`，URL 字段做完整 SSRF 校验（失败返回 400 `SSRF_BLOCKED`）。**注意**：恢复备份保留历史渠道配置，不因旧的 Resend `fromEmail`（如自动填充后的 `admin`）阻塞整批恢复；启用保存或发送测试时才会校验邮箱并在发送前提示缺项。`replace` 模式导入"不含密钥"的备份会清空渠道密钥（需重新填写）；`merge` 模式不会。
- 校验失败统一 400：备份内容错误为 `RESTORE_ERROR`、URL 被拦截为 `SSRF_BLOCKED`（消息说明具体条目）；请求体/`allowEmpty` 类型错误为 `VALIDATION_ERROR`。写入阶段若发生非校验类数据库/内部错误，记录 Worker 日志并返回 500 `INTERNAL_ERROR` 通用文案（不回显 SQL/约束细节）。

## 第三方通知 `/api/notify`

用于外部系统（脚本、监控、IFTTT 等）触发已有渠道发送消息；需先在 设置 → 安全与 API 令牌 生成令牌。

```bash
curl -X POST https://your-worker.example.com/api/notify \
  -H "Authorization: Bearer st_xxx" \
  -H "Content-Type: application/json" \
  -d '{"title":"Deploy done","message":"v4.1 shipped"}'
```

- 鉴权：只接受 `Authorization: Bearer <token>`（不支持查询参数/路径传令牌）；D1 中只存令牌的 SHA-256，常量时间比较；未配置或错误返回 401 `UNAUTHORIZED`。限流 120 次/分钟/IP（先于鉴权计数）。
- body：`message` 必填非空字符串（≤4000）；`title` 可选（默认 `SubsTracker Notification`，≤200）；`channelIds` 可选数组（≤32 项），只向其中**已启用**的渠道发送。`channelIds` 为 `[]` 时明确表示"不发任何渠道"（返回 `ok:false`、`results:[]`）；省略则发往全部已启用渠道。非法渠道 ID、超长字段或过多渠道 ID 返回 400 `VALIDATION_ERROR`。
- 响应：`{ok, sentCount, failedCount, results[{channelId,status,error?,responseExcerpt?}]}`；即使全部失败也是 200，`ok` 表示至少一个成功。每次投递写一条 `ruleKey='third_party_api'` 的日志（`subscriptionId:null`）。
- 发送走与 Cron 相同的渠道适配器、脱敏、超时与 SSRF 保护，并向渠道传入 `metadata`（`source: 'third_party_api'`、设置中的 `timezone` 与 `sentAt`）；Resend 会将正文渲染为纯白段落版式并在页脚展示发送时间与时区。

## SSRF 与脱敏行为

**SSRF 校验（`src/worker/notify/ssrf.ts`）**

- URL 在保存渠道（`PUT /api/channels/:id`）、测试、恢复备份时校验；发送时再次按同一规则校验并手动跟随重定向。
- 仅允许 `http`/`https`；拒绝内嵌用户名/密码；拒绝 `localhost`、`*.localhost`、`*.local`、`*.internal`、`metadata.google.internal`；拒绝整数/十六进制/八进制混淆的 IPv4 主机名。
- 阻止的 IPv4：`0.0.0.0/8`、`10/8`、`100.64/10`、`127/8`、`169.254/16`、`172.16/12`、`192.0.0/24`、`192.0.2/24`、`192.168/16`、`198.18/15`、`198.51.100/24`、`203.0.113/24`、`224/4` 及以上保留段。
- 阻止的 IPv6：`::`、`::1` 及 `::/96` 中内嵌私网 IPv4 的地址、`100::/64`、`fc00::/7`、`fe80::/10`、`fec0::/10`、`ff00::/8`、`::ffff:0:0/96`、`::ffff:0:0:0/96`、`64:ff9b::/96`、`64:ff9b:1::/48`、`2002::/16`、`2001::/32`（NAT64/6to4/Teredo 中内嵌的私网 IPv4 同样拦截）。
- 非字面量主机名通过 Cloudflare DoH（`https://cloudflare-dns.com/dns-query`，A + AAAA，3s 超时）解析，任一解析结果是私网/保留地址即拒绝。仅 A 或仅 AAAA 某一记录族失败时 **fail-closed**（无法排除另一族指向私网）；A 与 AAAA 两个查询都失败（解析器整体不可用）时才 **fail-open**（不因 DNS 服务不可用阻断通知）。
- 实际发送用 `safeFetchWithRedirects`：`redirect: 'manual'`，最多 3 跳，每一跳的 `Location` 都重新做完整校验（含 DoH）；303 及 POST 的 301/302 按浏览器语义改为 GET，307/308 保留方法与请求体；总超时 10s。响应体最多读取 16KB。
- 残余风险：校验与真正连接之间存在 DNS 重绑定窗口（未做 IP pinning）；DoH 解析结果可能与 Worker 实际使用的解析器不同；DoH 部分失败 fail-closed、全部失败 fail-open。详见 [deployment.md](deployment.md#安全加固与已知限制)。

**脱敏（`src/worker/notify/channel.ts`）**

- 渠道响应摘录与错误信息在写入日志/返回前经过 `redactSecrets`：显式密钥、其 URL 编码与 JSON 转义变体、URL 中的查询参数值与路径 token 段（例如企业微信 `?key=...`、Webhook `/hooks/<token>` 或 Slack 风格路径）、`headersJson` 的完整值及其去掉认证方案后的裸 token（如 `Authorization: Bearer ...` 中的 token）、以及 `bot<id>:<token>`、`Basic`/`Token`/`ApiKey`/`Bearer ...`、任意 `?x=`/`&x=` 查询参数值；替换为 `[REDACTED]`，长串优先替换。因此上游即使只回显裸 token/部分路径也会被脱敏。
- 摘录截断到 240 字符并压缩空白；读取响应体上限 16KB。
- 渠道路由中的 Webhook 模板采用单次替换，`{{title}}`/`{{body}}`/`{{message}}` 不会被二次展开。
