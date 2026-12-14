# 03 — 数据模型（D1 Schema）、REST API 契约与安全设计

> 本文档与工作区中 [`migrations/0001_init.sql`](../migrations/0001_init.sql)、[`src/worker/db/repositories.ts`](../src/worker/db/repositories.ts)、[`src/worker/routes/*.ts`](../src/worker/routes/)、[`src/worker/auth/*.ts`](../src/worker/auth/) 及 [`src/worker/notify/*`](../src/worker/notify/) 保持 100% 一致。

---

## 1. Cloudflare D1 物理数据模型（`migrations/0001_init.sql`）

重构版以 **8 张规范化 SQLite/D1 表**替代原版 13 类 KV Key 前缀，彻底消除并发读-改-写丢更新与双份提醒同步代码。

### 1.1 完整 DDL 与索引

```sql
-- 1. 全局设置与认证密钥表
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 2. 订阅主表
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('active', 'paused', 'canceled')) DEFAULT 'active',
  renewal_policy TEXT NOT NULL CHECK(renewal_policy IN ('auto_advance', 'manual_renew', 'reset_on_pay')) DEFAULT 'manual_renew',
  calendar_type TEXT NOT NULL CHECK(calendar_type IN ('solar', 'lunar')) DEFAULT 'solar',
  interval_value INTEGER NOT NULL CHECK(interval_value >= 1 AND interval_value <= 1000) DEFAULT 1,
  interval_unit TEXT NOT NULL CHECK(interval_unit IN ('day', 'month', 'year')) DEFAULT 'month',
  end_of_month INTEGER NOT NULL CHECK(end_of_month IN (0, 1)) DEFAULT 0,
  start_date TEXT,
  next_billing_date TEXT NOT NULL,
  amount REAL,
  currency TEXT NOT NULL DEFAULT 'CNY',
  reminder_offsets_json TEXT NOT NULL DEFAULT '[7,3,1,0]',
  overdue_repeat_hours INTEGER CHECK(overdue_repeat_hours IS NULL OR (overdue_repeat_hours >= 1 AND overdue_repeat_hours <= 168)),
  overdue_acknowledged_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_status_due
  ON subscriptions(status, next_billing_date);

-- 3. 支付流水表（外键级联删除 + 自动续订幂等部分唯一索引）
CREATE TABLE IF NOT EXISTS payment_records (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  paid_at TEXT NOT NULL,
  amount REAL,
  currency TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('initial', 'manual', 'auto')),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payments_sub_paid
  ON payment_records(subscription_id, paid_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_auto_idempotent
  ON payment_records(subscription_id, period_start, period_end)
  WHERE kind = 'auto';

-- 4. 通知渠道配置表（11 个标准渠道）
CREATE TABLE IF NOT EXISTS notification_channels (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)) DEFAULT 0,
  config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 5. 提醒去重表
CREATE TABLE IF NOT EXISTS reminder_dedupe (
  dedupe_key TEXT PRIMARY KEY,
  fired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reminder_dedupe_expires
  ON reminder_dedupe(expires_at);

-- 6. 投递审计日志表
CREATE TABLE IF NOT EXISTS delivery_logs (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  subscription_id TEXT,
  rule_key TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('sent', 'failed')),
  error_message TEXT NOT NULL DEFAULT '',
  response_excerpt TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_delivery_logs_created
  ON delivery_logs(created_at DESC);

-- 7. Cron 调度运行记录表
CREATE TABLE IF NOT EXISTS scheduler_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  timezone TEXT NOT NULL,
  local_hour INTEGER NOT NULL,
  in_window INTEGER NOT NULL CHECK(in_window IN (0, 1)),
  checked_count INTEGER NOT NULL DEFAULT 0,
  matched_count INTEGER NOT NULL DEFAULT 0,
  deduped_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  auto_renewed_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('ok', 'error')),
  reason TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_scheduler_runs_started
  ON scheduler_runs(started_at DESC);

-- 8. 汇率缓存表
CREATE TABLE IF NOT EXISTS exchange_rates_cache (
  base_currency TEXT PRIMARY KEY,
  rates_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
```

### 1.2 核心约束与字段设计要点

- **`app_settings` 键清单**：`admin_username`、`admin_password_hash`、`jwt_secret`、`timezone`（默认 `Asia/Shanghai`）、`digest_hour`（`'null'` 或 `'0'`..`'23'`，初始化默认 `'9'`）、`default_currency`（默认 `'CNY'`）、`third_party_token_hash`（SHA-256 hex）、`setup_completed`（`'true'`）。
- **Civil Date vs. Instant Timestamp**：
  - `start_date`、`next_billing_date`、`period_start`、`period_end` 严格存 `YYYY-MM-DD` 日历日期字符串。
  - `paid_at`、`overdue_acknowledged_at`、`fired_at`、`expires_at`、`started_at`、`finished_at`、`created_at`、`updated_at` 存 ISO 8601 UTC 字符串。
- **幂等 `auto` 账单保障**：`idx_payments_auto_idempotent` 部分唯一索引配合 `INSERT OR IGNORE INTO payment_records ...`（见 `applyAutoAdvanceInDb`），确保 Cloudflare Cron 发生至少一次（at-least-once）重试时绝不重复写入同一周期的自动扣费记录。
- **无金额订阅支持**：`subscriptions.amount` 与 `payment_records.amount` 均允许 `NULL`，满足“仅追踪到期时间、不记金额”的免费试用或资源到期场景。
- **删除流水不回退周期**：`DELETE /api/subscriptions/:id/payments/:paymentId` 仅从 `payment_records` 移除流水，不修改 `subscriptions.next_billing_date`，避免破坏账期锚点。

---

## 2. 11 个通知渠道 Schema 与密钥保护矩阵

依据 `src/worker/notify/channel.ts`（`CHANNEL_META`），系统内置 11 个适配器。所有密钥字段遵循 **Write-Only + 响应掩码（`SECRET_MASK = '********'`）** 原则：

| `id` | 标签 | 非敏感配置字段（含默认值） | 密钥字段（输出脱敏） | 需 SSRF 校验的 URL 字段 |
|---|---|---|---|---|
| `telegram` | Telegram Bot | `chatId` (`""`), `topicId` (`""`) | `botToken` | — |
| `bark` | Bark | `serverUrl` (`"https://api.day.app"`), `isArchive` (`false`) | `deviceKey` | `serverUrl` |
| `notifyx` | NotifyX | *(无)* | `apiKey` | — |
| `webhook` | Webhook | `method` (`"POST"`/`"PUT"`), `template` (`""`) | `url`, `headersJson` | `url` |
| `wecom` | WeCom Bot | `msgType` (`"markdown"`/`"text"`), `atMobiles` (`""`), `atAll` (`false`) | `webhookUrl` | `webhookUrl` |
| `resend` | Resend Email | `fromEmail` (`""`), `fromName` (`"SubsTracker"`), `toEmail` (`""`) | `apiKey` | — |
| `gotify` | Gotify | `serverUrl` (`""`) | `appToken` | `serverUrl` |
| `serverchan` | ServerChan | *(无)* | `sendKey` | — |
| `pushplus` | PushPlus | `topic` (`""`), `channel` (`"wechat"`) | `token` | — |
| `ntfy` | ntfy | `serverUrl` (`"https://ntfy.sh"`), `topic` (`""`) | `token` | `serverUrl` |
| `wpush` | WPush | `channel` (`"wechat"`), `topicCode` (`""`) | `apiKey` | — |

**密钥更新与清空契约（`mergeChannelConfig`）**：
- `GET /api/channels` 对非空密钥统一返回 `"********"`，并附带 `hasSecret: Record<string, boolean>`。
- `PUT /api/channels/:id` 接收 `{ enabled, config, clearSecrets?: string[] }`：
  - 若密钥字段未传入、为空字符串或等于 `"********"`，则保留数据库已有密钥不覆盖；
  - 若字段名包含在 `clearSecrets` 数组中，则显式清空为 `""`；
  - 若传入新的非空明文，则覆盖保存新密钥。

---

## 3. 安全架构、鉴权与原子初始化

### 3.1 密码哈希与会话机制（`src/worker/auth/crypto.ts`）
- **密码存储**：Web Crypto PBKDF2-SHA256，**`100,000` 次迭代**、16 字节随机盐、32 字节派生输出，编码格式为 `pbkdf2_sha256$100000$<saltHex>$<hashHex>`；校验采用恒定时间比较 `constantTimeEqual()`。
- **会话凭证**：HMAC-SHA256 JWT（`HS256`，有效期 `SESSION_TTL_SECONDS = 86_400` 秒 / 24h），通过 `Set-Cookie` 写入 `substracker_session=<jwt>; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`（HTTPS 自动附加 `Secure`）。
- **改密即时失效旧会话**：`PATCH /api/settings` 修改密码时自动重新生成 32 字节随机 `jwt_secret`，使其他设备的历史 JWT 立即失效，并为当前响应签发新 Cookie。

### 3.2 原子初始化与环境引导（`src/worker/auth/middleware.ts`, `repositories.ts`）
- **零硬编码默认密码**：彻底移除原版 `admin/password`。
- **原子抢占锁**：`POST /api/auth/setup` 调用 `completeAtomicSetup` → `tryClaimSetupLock`，执行：
  ```sql
  INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('setup_completed', 'true', ?)
  ```
  仅当 `res.meta.changes > 0` 时写入管理员账号、PBKDF2 密码哈希与随机 `jwt_secret`；若并发请求二次到达则返回 **`409 Conflict` (`ALREADY_SETUP`)**。
- **可选 `BOOTSTRAP_ADMIN_PASSWORD` 引导**：当环境变量配置了 `BOOTSTRAP_ADMIN_PASSWORD`（可选 `BOOTSTRAP_ADMIN_USERNAME`，默认 `admin`）且 `setup_completed !== 'true'` 且尚无 `admin_password_hash` 时，`ensureBootstrapFromEnv` 通过同一原子锁自动完成初始化；一旦已完成初始化，环境变量不再覆盖既有密码。

### 3.3 SSRF 防护、请求超时与脱敏（`ssrf.ts`, `channel.ts`, `dispatch.ts`）
- **外链 URL 校验（`validateExternalUrl`）**：
  1. 仅允许 `http:` / `https:`，禁止 URL 内嵌用户名或密码；
  2. 拒绝 `localhost`、`*.localhost`、`*.local`、`*.internal`、`metadata.google.internal`；
  3. 拒绝单整数/十六进制/八进制混淆 IPv4（如 `2130706433`、`0x7f000001`）及非规范前导零八进制；
  4. 拦截全部私网/保留 IPv4 段（`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `>=224.0.0.0`）；
  5. 拦截 IPv6 保留段（`::`, `::1`, `fc00::/7` ULA, `fe80::/10` 链路本地, `ff00::/8` 组播）及 IPv4 映射地址 `::ffff:0:0/96`。
- **强超时**：所有渠道发送均通过 `fetchWithTimeout(..., 10_000)` 挂载 `AbortSignal.timeout(10_000)`；汇率拉取挂载 `AbortSignal.timeout(5_000)`。
- **凭证脱敏（`redactSecrets`）**：将所有渠道密钥及其 `encodeURIComponent` 形式替换为 `[REDACTED]`，并用正则兜底抹除 `bot<id>:<token>`、`Bearer <token>` 与 `?token=`/`?key=`/`?apiKey=`/`?sendkey=`/`?secret=` 查询参数；响应摘要截取不超过 240 字符。

---

## 4. REST API 契约全表（前缀 `/api`）

| 模块 | 方法与路径 | 鉴权 | 核心请求参数 / 语义 | 成功响应 / 关键错误码 |
|---|---|---|---|---|
| **健康检查** | `GET /api/health` | 公开 | 探活端点 | `200 { ok: true }` |
| **认证引导** | `GET /api/auth/session` | 公开 | 检查引导与登录态 | `200 { authenticated, setupRequired, username? }` |
| | `POST /api/auth/setup` | 公开(仅未初始化) | `{ username, password(6..256), timezone?, digestHour?, defaultCurrency? }` | `201 { ok: true, username }`；已初始化 `409 ALREADY_SETUP` |
| | `POST /api/auth/login` | 公开 | `{ username, password }` | `200 { ok: true, username }` + Cookie；未初始化 `409`；失败 `401` |
| | `POST /api/auth/logout` | 公开 | 清除会话 Cookie | `200 { ok: true }` |
| **仪表盘** | `GET /api/dashboard` | Cookie | 聚合 MRR/ARR、实付、7d/30d 到期列表、分类拆解、汇率与最新 Cron 运行 | `200 DashboardDto` |
| **订阅管理** | `GET /api/subscriptions` | Cookie | Query: `status`, `category`, `q`；默认按状态分组+剩余天数升序 | `200 { items: SubscriptionDto[], total }` |
| | `POST /api/subscriptions` | Cookie | 创建订阅，可选 `recordInitialPayment: true` 同步写首期流水 | `201 { subscription }`；校验失败 `400` |
| | `GET /api/subscriptions/:id` | Cookie | 返回订阅详情及按 `paid_at DESC` 排序的支付流水 | `200 { subscription, payments }`；不存在 `404` |
| | `PATCH /api/subscriptions/:id` | Cookie | 部分更新字段；修改 `nextBillingDate` 自动重置 `overdueAcknowledgedAt = null` | `200 { subscription }` |
| | `DELETE /api/subscriptions/:id` | Cookie | 级联删除订阅及其支付记录 | `200 { ok: true, id }` |
| | `POST /api/subscriptions/:id/renew` | Cookie | `{ paidAt?: YYYY-MM-DD, amount?, cycles?(1..120), note? }`；原子推进周期+写 `manual` 流水 | `200 { subscription, payment }`；非 `active` 返回 `409 SUBSCRIPTION_NOT_ACTIVE`；日期/农历超限（>2100 年）返回 `400 VALIDATION_ERROR` |
| | `POST /api/subscriptions/:id/acknowledge` | Cookie | 设置 `overdue_acknowledged_at = now`，停止当前周期逾期重复告警 | `200 { subscription }` |
| | `POST /api/subscriptions/:id/test-notify` | Cookie | 立即向所有已启用渠道发送该订阅测试消息并记录 `delivery_logs` | `200 { ok, results }` |
| | `GET /api/subscriptions/:id/payments` | Cookie | 查询该订阅历史支付流水 | `200 { items: PaymentRecord[] }` |
| | `DELETE /api/subscriptions/:id/payments/:paymentId` | Cookie | 仅删除流水记录，**保持** `nextBillingDate` 不变 | `200 { ok: true, id }` |
| **系统设置** | `GET /api/settings` | Cookie | 读取 `adminUsername`, `timezone`, `digestHour`, `defaultCurrency`, `setupCompleted`, `hasThirdPartyToken` | `200 SettingsDto` |
| | `PATCH /api/settings` | Cookie | 更新偏好、用户名或改密（需校验 `currentPassword` 并轮换 `jwt_secret`） | `200 { settings, passwordChanged }`；原密错误 `401` |
| | `POST /api/settings/third-party-token` | Cookie | 生成/轮换 `st_...` 令牌，D1 存 SHA-256 哈希 | `200 { token, hasThirdPartyToken: true }`（**仅此一次返回明文**） |
| **通知渠道** | `GET /api/channels` | Cookie | 返回全部 11 个渠道及脱敏配置与 `hasSecret` 标记 | `200 { items: ChannelDto[] }` |
| | `PUT /api/channels/:id` | Cookie | `{ enabled, config, clearSecrets? }`；执行 URL SSRF 校验 | `200 { channel }`；SSRF 命中 `400 SSRF_BLOCKED` |
| | `POST /api/channels/:id/test` | Cookie | 可选传未保存的 `{ config, clearSecrets }` 进行即时测试（不落库） | `200 { ok, channelId, error?, responseExcerpt? }` |
| **审计日志** | `GET /api/logs/deliveries` | Cookie | Query: `limit(1..100)`, `before(ISO cursor)` | `200 { items, nextBefore, hasMore }` |
| | `GET /api/logs/scheduler` | Cookie | Query: `limit(1..100)`, `before(ISO cursor)` | `200 { items, nextBefore, hasMore }` |
| **备份恢复** | `GET /api/backup` | Cookie | Query: `includeChannelSecrets=0\|1`（永不导出密码哈希、`jwt_secret` 与 API Token） | `200 BackupPayload` (`version: 4`) |
| | `POST /api/restore` | Cookie | `{ backup, mode: 'merge'\|'replace', allowEmpty?: boolean }`；执行字段及渠道 URL SSRF 全量校验后通过 `db.batch()` 原子写入 | `200 { ok: true, mode, restored }`；非安全渠道 URL 返回 `400 SSRF_BLOCKED`；其余校验/空覆盖错误返回 `400 RESTORE_ERROR` |
| **外部触发** | `POST /api/notify` | Bearer Token | 仅接受 `Authorization: Bearer <token>`；Body `{ title?, message, channelIds? }` | `200 { ok, sentCount, failedCount, results }`；缺/错 Token `401` |
