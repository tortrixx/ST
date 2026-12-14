# 01 — 原项目（`wangwangit/SubsTracker`）深度分析与重构定位

> 本文档基于对原仓库 [`https://github.com/wangwangit/SubsTracker`](https://github.com/wangwangit/SubsTracker)（`package.json` `version: 3.0.0`，全库共计 `24,944` 行代码）的实际源码核验，系统拆解其架构设计、数据存储、前端形态、调度逻辑与核心痛点，并明确 v4 重构中的**保留定位**与**主动舍弃边界**。

---

## 1. 原项目技术栈与总体架构

原项目是一个运行在单一 Cloudflare Worker 上的订阅追踪与到期提醒系统，核心技术选型如下：

| 层次 | 原版实现 | 源码依据 |
|---|---|---|
| **Web 框架** | `hono ^4.6.14` | `package.json`、`src/app.js` |
| **持久化存储** | Cloudflare KV（绑定名 `SUBSCRIPTIONS_KV`） | `src/data/*.repo.js`、`wrangler.toml` |
| **前端形态** | 服务端内联 HTML 字符串（无构建步骤） | `package.json` (`"build": "echo 'No build step required for Workers runtime'"`)、`src/views/*.html` |
| **CSS / 图标依赖** | 外部 CDN：`cdnjs.cloudflare.com`（Tailwind CSS v2.2.19 + FontAwesome 6.0.0-beta3） | `src/views/*.html` |
| **调度器** | Cloudflare Cron Trigger（`0 * * * *` 每小时整点） | `src/index.js`、`src/services/scheduler.js` |
| **第三方工具库** | 原生 Web Crypto + `Intl.DateTimeFormat` + 自研农历位表 | `src/core/auth.js`、`src/core/time.js`、`src/core/lunar.js` |

---

## 2. 原版 KV 数据布局与并发/一致性痛点

由于 Cloudflare KV 本质上是**最终一致性、无事务、无二级索引、无原子 Read-Modify-Write** 的键值存储，原版为了在其上支撑关系型订阅业务，演化出了 **13 类 KV Key 前缀**及多层修补代码：

1. **订阅实体与全局索引竞态（`src/data/subscriptions.repo.js`）**
   - 使用 `sub_index`（存储所有 ID 的 JSON 数组）+ `sub:{id}` 分离存储。
   - 原源码注释已明确指出：*KV 无事务，`sub_index` 读-改-写在并发请求下可能丢失更新*；同时随着订阅数增长，每次增删都需全量反序列化并重写 `sub_index`。
2. **双份提醒规则同步（`src/data/reminders.repo.js` & `src/data/subscriptions.js`）**
   - v3 引入了独立 Key `reminder_rules:{subId}` 存储多条规则（`before_expiry` / `on_expiry` / `after_expiry`）。
   - 为兼容旧版结构，写入或读取时必须执行 `syncLegacyReminderFields` 与 `deriveLegacyFromRules`，在订阅体上的 `reminderUnit` / `reminderValue` / `reminderDays` / `reminderHours` 与独立规则表之间做双向同步，形成**双份真相源（Dual Source of Truth）**，代码维护复杂度极高。
3. **运行时无 CAS 迁移锁（`src/data/migrate.js` & `src/app.js`）**
   - `src/app.js` 在**每次 HTTP 请求**中都会调用 `ensureMigrations()`。
   - 迁移锁 `migration_lock` 仅使用 60s TTL 的普通 KV `put/get`，缺乏 CAS（Compare-And-Swap）原子性；并长期维护 `schema_version = 'v3'`、`subscriptions_v2_backup` 与旧版整体数组迁出逻辑。
4. **日志与去重键前缀扫描（`notification-logs.repo.js`, `scheduler-logs.repo.js`, `reminder-engine.js`）**
   - 通知去重使用 `notify_dedupe:{subId}:{ruleId}:{bucket}`（48h TTL）和 `notify_lastfire:{subId}:{ruleId}`（60 天 TTL）。
   - 日志分页依赖 KV `list({ prefix })` 前缀扫描，受限于 KV 列表最终一致性与读取延迟，无法做高效条件过滤与原子裁剪。
5. **汇率缓存（`src/core/currency.js`）**
   - 请求 `api.frankfurter.dev/v1/latest?base=CNY` 后写入 KV `SYSTEM_EXCHANGE_RATES_V2`（24h TTL + `FALLBACK_RATES` 兜底）。

---

## 3. 原版前端视图、18 字段表单与 8 态组合痛点

原项目 `src/views/` 目录共计 **`7,456` 行原始 HTML（约 `359 KB`）**，拆分为 6 个独立服务端页面：

| 视图文件 | 体积 / 行数 | 职责 | 痛点 |
|---|---|---|---|
| `adminPage.html` | 184 KB / 4,110 行 | 订阅列表、5 个叠加弹窗、筛选与手动续费 | 单文件超 4,000 行，内嵌大量 jQuery 风格 DOM 拼接 |
| `configPage.html` | 100 KB / 1,847 行 | 系统设置、11 个通知渠道配置、备份导入导出 | 与其他页面状态割裂，修改设置需整页刷新 |
| `dashboardPage.html` | ~29 KB / 630 行 | 统计面板与近期付款统计 | 仅统计 `paymentHistory` 历史流水，缺乏 MRR/ARR 口径 |
| `notifyLogsPage.html` | ~25 KB / 563 行 | 调度运行记录与投递日志 | 独立页面跳转，无全局检索联动 |
| `loginPage.html` | ~5 KB / 114 行 | 登录页 | 首次部署依赖默认明文密码 `admin/password` |
| `theme-resources.html` | ~16 KB / 202 行 | 公共样式与主题脚本片段 | 强制从 `cdnjs.cloudflare.com` 加载 Tailwind 2 + FA 6 |

### 3.1 单订阅 18 字段重表单与 5 叠加弹窗

在 `adminPage.html` 中，创建或编辑一条订阅需要面对 **18 个独立输入框/开关**，以及 `subscriptionModal`、`renewFormModal`、`paymentHistoryModal`、`editPaymentModal`、`closeModal` **5 个叠加模态框**：

```text
原版 18 个表单字段：
name, customType, category, currency, amount, subscriptionMode,
showLunar, useLunar, endOfMonth, startDate, periodValue, periodUnit,
expiryDate, reminderUnit, reminderValue, isActive, autoRenew, notes
```

- **字段语义重叠**：`customType` 与 `category` 均可表达订阅分类，用户难以理解二者边界；`showLunar` 与 `useLunar` 拆成两个独立开关。
- **规则与周期耦合过重**：周期计算需要手工填写 `periodValue` + `periodUnit` 并配合 `expiryDate`；提醒配置还需切换 `reminderUnit`（天/小时）+ `reminderValue` 并进入子规则面板。

### 3.2 8 种易冲突的状态组合矩阵

原版通过三个正交布尔/枚举开关控制生命周期与续费行为：`subscriptionMode`（`cycle` / `reset`）× `autoRenew`（`true` / `false`）× `isActive`（`true` / `false`），形成了 **2 × 2 × 2 = 8 种状态组合**：

| `isActive` | `autoRenew` | `subscriptionMode` | 实际语义问题 |
|---|---|---|---|
| `false` | `true` | `cycle` / `reset` | “已停用但开启自动续费”语义矛盾，只能靠代码隐式屏蔽 |
| `true` | `true` | `reset` | 自动续费在到期时触发，却使用“按支付日重置”，与周期顺延混杂 |
| `true` | `false` | `cycle` vs `reset` | 界面上难以直观预判手动续费后下个周期从“原到期日”还是“今天”起算 |

---

## 4. 安全、调度与财务统计痛点

### 4.1 安全隐患（`src/data/config.js`, `src/core/auth.js`, `src/api/handlers/notify.js`）
- **硬编码默认明文密码**：`DEFAULT_CONFIG` 默认内置 `admin` / `password`，且管理员密码以**明文**形式保存在 KV `config` JSON 中，存在明显的初始化接管与存储泄露风险。
- **第三方接口 URL 传参泄密**：`POST /api/notify` 同时支持 `Authorization: Bearer`、Query `?token=` 和路径 `/api/notify/:token`；后者会导致访问 Token 明文残留在 Cloudflare 日志、浏览器历史与代理记录中。

### 4.2 调度与提醒窗口认知落差（`src/services/scheduler.js`, `src/services/notify/reminder-engine.js`）
- 原版允许在配置中填写多个发送小时（如 `08, 12`），但日级提醒规则在 `08` 点命中写入 `notify_dedupe` 后，`12` 点不再发送，导致用户误以为可以一天推两次或定时汇总，原仓库不得不在 README FAQ 中专门解释此反直觉行为。
- `src/core/time.js`（642 行）中包含大量 `getCurrentTimeInTimezone` 等历史兼容包装函数，且早期日期逻辑与 UTC 时间戳转换混用，跨时区切换时容易产生 ±1 天边界偏差。

### 4.3 财务口径缺失（`src/core/currency.js`）
- 原版仪表盘仅对 `paymentHistory` 历史已支付流水做月度/年度加总。若某年付订阅在上月刚扣款，本月实付为 `0`，用户无法一眼得知**当前承诺的经常性月支出（MRR）与年支出（ARR）**。

---

## 5. 重构定位：保留什么 vs. 彻底舍弃什么

根据 `ORIGINAL_REQUEST.md`（R2/R4）要求——**保留订阅追踪与到期提醒核心定位，无需兼容旧版数据格式或配置**——v4 重构做出如下明确取舍：

### 5.1 保留并强化的核心能力
1. **Cloudflare 边缘原生部署**：保留单 Worker + Cron Triggers（`0 * * * *`）极简运维模型，零独立服务器。
2. **多币种与汇率兜底**：保留 11 种主流币种（`CNY`, `USD`, `EUR`, `GBP`, `JPY`, `HKD`, `TWD`, `SGD`, `AUD`, `CAD`, `KRW`）及 Frankfurter API 24h 缓存 + 静态兜底表。
3. **1900–2100 农历周期支持**：保留完整 201 年农历位表与闰月顺延能力，服务中文用户对农历会员/纪念类周期的需求。
4. **11 个全覆盖通知渠道**：完整保留 `telegram`, `bark`, `notifyx`, `webhook`, `wecom`, `resend`, `gotify`, `serverchan`, `pushplus`, `ntfy`, `wpush` 适配器及 `redactSecrets` / 10s 超时防护。
5. **第三方触发接口**：保留 `POST /api/notify` 供外部自动化脚本调用。

### 5.2 故意舍弃的历史包袱（零兼容层）
1. **彻底移除 Cloudflare KV**：不再维护 `SUBSCRIPTIONS_KV`、`sub_index`、`reminder_rules:{id}`、`subscriptions_v2_backup`、`migrate:*` 及运行时 `ensureMigrations()`。
2. **彻底移除服务端拼接 HTML 与外部 CDN**：不再保留 `src/views/*.html` 与 Tailwind v2 / FontAwesome CDN，全面转向 React 19 + Vite + FabricKit 本地打包。
3. **彻底移除明文密码与 Query/Path Token**：禁止默认 `admin/password`，禁止在 URL Query/Path 中传递 `POST /api/notify` Token。
4. **彻底移除双份提醒同步与 8 态矩阵**：不再保留 `syncLegacyReminderFields`、`subscriptionMode`、`autoRenew` 与 `isActive` 的三元组合，以及冗余的 `customType` 字段。
