# SubsTracker v4 — 订阅追踪与到期提醒平台重构方案与工程实现

> 基于原仓库 [`wangwangit/SubsTracker`](https://github.com/wangwangit/SubsTracker)（v3.0.0）进行的彻底重构与再开发：保留**个人/轻量生产级订阅追踪与多渠道到期提醒**核心定位，摒弃旧版 Cloudflare KV 拼接表与服务端 HTML 模板包袱，采用 **React 19 + Vite + Hono + Single Cloudflare Worker + Cloudflare D1 + FabricKit 极简黑白单色 UI** 重新设计与实现。

---

## 1. 重构核心亮点

- **零旧版兼容包袱的规范化 D1 数据模型**：以 Cloudflare D1（8 张 SQL 表 + 部分唯一索引）取代原版 13 类 KV Key 前缀与无 CAS 迁移锁，彻底消除 `sub_index` 并发丢更新、双份提醒规则同步代码与运行时增量迁移风险。
- **单 Worker 全栈统一部署**：通过 Cloudflare Workers Static Assets（`[assets]` + `run_worker_first = true`）将 React 19 SPA 静态资源与 Hono API / Hourly Cron（`0 * * * *`）打包为单一部署单元，Worker 处理 `/api/*` 并将前端静态资源回退至 `env.ASSETS.fetch()`，零外部 CSS CDN 依赖。
- **大厂级订阅逻辑与动线简化**：借鉴 Stripe Customer Portal、Apple Subscriptions HIG、Linear、Vercel 与 Wallos 的成熟设计模式，将单订阅 18 字段重表单与 8 态组合收敛为 **3 状态 × 3 续费策略** 与 **7 核心字段 + 1 折叠高级区**。
- **Civil Calendar Date 零漂移日历引擎**：全部账单日以 `YYYY-MM-DD` 日历日期存储计算，支持公历月末钳制（`1/31 + 1 month → 2/28|2/29`）、`endOfMonth` 锚定与 1900–2100 农历（含闰月）推算，修改时区不再引发 ±1 天漂移。
- **双轨智能提醒与幂等记账**：每小时整点 Cron 先对 `daysRemaining === 0` 保留当日提醒窗口，再对过期 `auto_advance` 执行有界顺延与 `INSERT OR IGNORE` 幂等记账；支持 `digestHour` 门控日级偏移提醒与无门控小时级 `overdueRepeatHours` 重复告警。
- **极简黑白单色 FabricKit UI**：直接集成 [`fabrickit.org/docs`](https://fabrickit.org/docs) 原生无依赖组件源码（`--fabric-*` Dark/Light 单色令牌、`DataTable`、`Sheet`、`CommandMenu (⌘K)`、`HoldButton`、`SecretReveal`、`LineChart`/`BarChart`），配合单一 Sun/Moon 顶栏主题切换与 11 渠道单色品牌矢量图标，零 Tailwind 依赖。
- **纵深安全基线**：PBKDF2-SHA256（100,000 次迭代）加盐哈希、HMAC-SHA256 `HttpOnly` 会话 Cookie、原子 `/api/auth/setup` 引导锁、11 个通知渠道密钥写只入/掩码返回、SSRF 阻断校验、10s 超时控制与日志凭证脱敏（`redactSecrets`）。

---

## 2. 可量化重构对比（Before vs. After）

| 评估维度 | 原版 `wangwangit/SubsTracker` (v3.0.0) | 重构后 `SubsTracker` v4 | 量化改进 |
|---|---|---|---|
| **单订阅表单复杂度** | `adminPage.html` 单表单含 **18 个**输入/开关，`customType` 与 `category` 语义重叠 | **7 个**核心可见字段 + **1 个**默认折叠高级区（预设周期 + 芯片式提醒偏移） | 初始表单字段 **-61%** |
| **状态与续费组合** | `isActive(2) × autoRenew(2) × mode(2)` = **8 种**易冲突状态组合 | `status`（`active`/`paused`/`canceled`）与 `renewalPolicy`（`auto_advance`/`manual_renew`/`reset_on_pay`）正交解耦 | 状态组合歧义 **-62.5%** |
| **前端形态与外部依赖** | **6 个**服务端拼接 HTML（`7,456` 行 / ~`359 KB`），全页跳转重载，依赖 `cdnjs` Tailwind + FontAwesome | **单页 React 19 SPA**（4 主视图 + `⌘K` 全局命令面板 + 侧滑 `Sheet`），零外部 CSS CDN | **100%** 消除跨页重载与 CDN 单点 |
| **核心操作步数** | 5 个叠加模态框切换，手工填写天数并逐条配置多规则 | 侧滑 `Sheet` 一键预设 + 行内 **1 步**极速续费（`Renew`） | 核心流程步数 **≤ 2 步** |
| **存储与并发模型** | 13 类 KV Key 前缀 + 无 CAS `migration_lock` + 双向 legacy 同步 | **1 个 Cloudflare D1 数据库**（8 张表）+ Wrangler 标准 SQL 迁移 + `db.batch()` 原子操作 | **100%** 消除索引竞态与双写同步 |
| **财务统计口径** | 仅统计 `paymentHistory` 历史实付流水 | **MRR / ARR 归一化承诺成本** + 按时区映射的 **本月/本年实付流水**（11 币种 + 24h 汇率缓存） | 补齐经常性支出 Run-Rate 视图 |

---

## 3. 工程交付与实测基线

当前工作区 `/Users/szn/Desktop/ST` 已同步完成全栈代码实现与自动化验证（命令实测均通过）：

```bash
npm run typecheck   # tsc --noEmit -p tsconfig.app.json && tsc --noEmit -p tsconfig.worker.json -> 0 errors
npm run build       # vite build -> dist/index.html (0.76 kB), CSS (111.18 kB), JS (519.22 kB)
npm test            # vitest run -> 8 个测试文件，47 个测试用例全部通过
```

- **领域引擎单测**（`tests/domain/`，22 tests）：`time-lunar.test.ts` (6)、`billing.test.ts` (8)、`reminders.test.ts` (4)、`currency.test.ts` (4)。
- **Worker API 与调度集成测试**（`tests/worker/`，10 tests）：`api-auth-subs.test.ts` (6)、`scheduler.test.ts` (4)，基于 `tests/worker/mock-d1.ts` 在标准 Node Vitest 环境中执行，零原生编译依赖。
- **端到端与回归验收测试**（`tests/acceptance/`，15 tests）：`e2e-flows.test.ts` (4)、`challenger-regressions.test.ts` (11)，覆盖全链路业务流程与边界回归（SSRF、农历超限、幂等重试、原子恢复）。

### 3.1 订阅提醒与到期续订机制速览

1. **双轨到期提醒**：
   - **日常提前提醒**：通过 `reminderOffsetsDays`（如 `7d / 3d / 1d / 0d` 或自定义 `0–365` 天）设定，当 `daysRemaining` 命中偏移且本地小时等于 Settings 的 `digestHour`（或设为 `Every hour`）时发送一次并写入去重键；
   - **过期重复告警**：设置 `overdueRepeatHours`（`1–168` 小时）后，若 `active` 订阅过期且未确认，将按小时桶周期发送 `[Overdue]` 提醒直至续订或点击 **Acknowledge overdue**。
2. **到期后 3 种续订策略**：
   - `manual_renew`（默认）：到期当日正常提醒，过期后等待人工点击 **Renew**，以 `max(原到期日, 实付日)` 推进周期；
   - `auto_advance`：保留到期当日 `0d` 提醒窗口，次日由 Cron 自动顺延至下一未来账单日并补记 `auto` 付款流水；
   - `reset_on_pay`：人工点击 **Renew** 时从实际付款日期起算下一周期。

---

## 4. 快速开始

### 4.1 本地开发与联调

```bash
# 1. 安装依赖
npm install

# 2. 初始化本地 D1 数据库迁移
npm run db:migrate:local

# 3. 启动本地 Worker API + Cron 环境（默认监听 http://127.0.0.1:8787）
npm run dev:worker

# 4. 新开终端启动前端 Vite HMR（/api 请求自动代理至 127.0.0.1:8787）
npm run dev
```

首次访问前端页面时，系统将自动进入 `/api/auth/session` 检测并渲染 **初始化引导界面（`AuthGate`）**，创建管理员账号、密码（PBKDF2-SHA256 哈希存储）、默认时区与主币种。

### 4.2 个人或生产部署（Cloudflare）

```bash
# 1. 创建 D1 数据库并更新 wrangler.toml 中的 database_id
npx wrangler d1 create substracker-db

# 2. 执行远程 D1 Schema 迁移
npx wrangler d1 migrations apply substracker-db --remote

# 3. （可选）为无人值守部署预设初始化管理员密码（仅首次未完成 setup 时生效）
npx wrangler secret put BOOTSTRAP_ADMIN_PASSWORD

# 4. 构建前端产物并发布 Single Worker + Static Assets + Hourly Cron
npm run build
npx wrangler deploy
```

> 详细免费额度测算、生产安全加固、备份/恢复演练与 CI/CD 流水线请参阅 [`docs/06-deployment-and-roadmap.md`](docs/06-deployment-and-roadmap.md)。

---

## 5. 方案文档导航

| 文档 | 核心内容 | 适用读者 |
|---|---|---|
| [`docs/01-legacy-analysis.md`](docs/01-legacy-analysis.md) | 原项目 `wangwangit/SubsTracker` 源码级架构拆解、KV 布局、18 字段表单与 8 态痛点、保留与舍弃边界 | 架构师、重构评审 |
| [`docs/02-target-architecture.md`](docs/02-target-architecture.md) | React 19 + Vite + Hono + Single Worker + `[assets]` + D1 + Cron 目标架构、个人/生产拓扑与时序图 | 全栈工程师、运维 |
| [`docs/03-data-model-and-api.md`](docs/03-data-model-and-api.md) | D1 完整 8 表 SQL Schema、索引与幂等约束、11 渠道配置/密钥矩阵、PBKDF2/Cookie 鉴权、REST API 与 SSRF 防护 | 后端工程师、安全审计 |
| [`docs/04-core-logic-and-flows.md`](docs/04-core-logic-and-flows.md) | Stripe/Apple/Linear/Vercel/Wallos 引用借鉴、3 态×3 策略状态机、公农历/月末钳制、双轨提醒与 MRR/ARR 公式、量化简化表 | 产品经理、领域开发 |
| [`docs/05-ui-spec-fabrickit.md`](docs/05-ui-spec-fabrickit.md) | 黑白单色设计规范、Dark/Light `--fabric-*` 令牌、`.fui` 与 `fixed` 覆盖规范、`fabrickit.org/docs` 28 组件映射与 4 视图线框 | 前端工程师、UI/UX |
| [`docs/06-deployment-and-roadmap.md`](docs/06-deployment-and-roadmap.md) | Cloudflare 个人免费额度测算、生产安全配置、D1 迁移/备份 Runbook、GitHub Actions CI/CD 与演进路线图 | DevOps、项目负责人 |
