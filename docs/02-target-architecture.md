# 02 — 目标架构与部署拓扑（React 19 + Hono + Cloudflare D1）

> 本文档定义重构后的 **SubsTracker v4** 目标技术架构、Cloudflare Workers Static Assets 路由契约、个人免费层与生产环境部署拓扑、源码目录结构以及 HTTP / Cron 核心执行生命周期。

---

## 1. 架构选型与核心原则

SubsTracker v4 采用 **“Single Cloudflare Worker + Workers Static Assets + Cloudflare D1 + Hourly Cron”** 一体化全栈架构：

| 组件 | 选型与版本 | 职责与选型理由 |
|---|---|---|
| **前端框架** | `react ^19.0.0` + `react-dom ^19.0.0` + `vite ^6.1.1` | 单页应用（SPA），彻底替代原版 6 个服务端 HTML；纯客户端状态切换，零整页重载。 |
| **UI 组件库** | FabricKit（`src/components/fabricui/` + `src/lib/fabricui/`） | 零第三方 UI 运行时依赖，原生黑白单色 `--fabric-*` 变量，无需 Tailwind CSS。 |
| **后端框架** | `hono ^4.7.4` | 轻量级边缘路由与中间件容器，原生契合 Cloudflare Workers Fetch/Web Standards API。 |
| **静态资源托管** | Cloudflare Workers Static Assets (`[assets]`) | 前端 `dist/` 随 `wrangler deploy` 同步部署至边缘节点；静态资源直出不消耗 Worker CPU 计费。 |
| **关系数据库** | Cloudflare D1 (`[[d1_databases]]`) | 基于 SQLite 的边缘关系数据库，支持标准 SQL 迁移、外键级联、部分唯一索引与 `db.batch()` 原子事务。 |
| **定时调度** | Cloudflare Cron Triggers (`0 * * * *`) | 每小时整点触发 Worker `scheduled()` 处理器，完成自动续订追赶、双轨提醒投递与日志裁剪。 |
| **领域核心层** | `src/domain/*.ts`（纯 TypeScript，零环境依赖） | 在浏览器与 Worker 间共享日历推算、农历查表、提醒判定与汇率折算逻辑，杜绝前后端规则漂移。 |

---

## 2. Workers Static Assets 路由与本地联调契约

### 2.1 `wrangler.toml` 权威配置

```toml
name = "substracker"
main = "src/worker/index.ts"
compatibility_date = "2025-02-01"

[assets]
directory = "./dist"
binding = "ASSETS"
not_found_handling = "single-page-application"
run_worker_first = true

[[d1_databases]]
binding = "DB"
database_name = "substracker-db"
database_id = "00000000-0000-0000-0000-000000000000"
migrations_dir = "migrations"

[triggers]
crons = ["0 * * * *"]
```

关键路由不变量：
1. **`run_worker_first = true`**：兼容 Wrangler v3 布尔配置约束，所有请求先进入 Hono Worker（`src/worker/app.ts`）：`/api/*` 路由执行鉴权、校验与 D1 读写（未命中具体子路由时由 `api.notFound(...)` 返回标准化 JSON `404`），其余非 `/api/*` 路径直接由 `c.env.ASSETS.fetch(c.req.raw)` 透传至静态资源绑定。
2. **SPA 回退**：静态资源绑定启用 `not_found_handling = "single-page-application"`，确保前端路由刷新安全回退至 `dist/index.html`。
3. **统一异常处理**：Worker 顶层 `app.onError` 捕获未处理异常并返回结构化 JSON 错误，不泄漏堆栈或环境变量。

### 2.2 双环境 TypeScript 隔离与 Vite 联调代理

由于前端依赖 DOM + `allowJs: true`（FabricKit 的 `.js` 物理交互引擎位于 `src/lib/fabricui/`），而后端依赖 `@cloudflare/workers-types`（与 DOM 全局类型冲突），工程通过双配置实现零冲突严格类型检查：
- `tsconfig.app.json`：覆盖 `src/domain/**/*`、`src/client/**/*`、`src/components/**/*`、`src/lib/**/*`（启用 `DOM`、`react-jsx`、`allowJs: true`）。
- `tsconfig.worker.json`：覆盖 `src/domain/**/*`、`src/worker/**/*`（启用 `@cloudflare/workers-types`，排除前端目录）。
- `vite.config.ts`：配置 `@/* -> ./src/*` 别名，并将 `/api` 代理到 `http://127.0.0.1:8787`（对接 `wrangler dev --local`），支持前端秒级 HMR 热更新联调。

---

## 3. 部署拓扑：个人免费版 vs. 生产环境

### 3.1 个人部署拓扑（Cloudflare Free Tier，$0/月）

```mermaid
flowchart LR
  User["用户浏览器 / 外部触发器"] -->|HTTPS| Edge["Cloudflare Edge<br/>Workers Static Assets (dist/)"]
  Edge -->|非 /api/* 静态直出| User
  Edge -->|/api/* run_worker_first| Worker["Single Worker<br/>Hono API + Scheduler"]
  Cron["Cron Trigger<br/>0 * * * *"] --> Worker
  Worker <-->|SQL / db.batch| D1[("Cloudflare D1<br/>substracker-db")]
  Worker -->|Fetch + 10s Timeout| Channels["11 个通知渠道<br/>Telegram / Bark / Resend / Webhook..."]
  Worker -->|24h 缓存拉取| FX["api.frankfurter.dev"]
```

- **个人版特性**：无需独立对象存储、无需 Redis、无需域名（可直接使用 `*.workers.dev` 子域），所有功能均落在 Cloudflare Free 额度内（详见 `docs/06-deployment-and-roadmap.md`）。

### 3.2 生产环境增强拓扑

在个人拓扑基础上增加三层生产加固：
1. **自定义域名与边缘安全**：绑定独立域名，启用 Cloudflare WAF 速率限制（针对 `/api/auth/login` 与 `/api/notify`）及可选 Cloudflare Access 二次保护。
2. **秘密隔离与最小权限**：通过 `wrangler secret put` 注入 `BOOTSTRAP_ADMIN_PASSWORD`（首次引导完成后建议删除），运行期 `jwt_secret`、`admin_password_hash`、`third_party_token_hash` 与渠道密钥全部存于 D1，且出口 HTTP 强制经过 SSRF 防护与 10 秒超时熔断。
3. **可观测与自动运维**：CI/CD 自动执行 `typecheck` → `vitest run` → `vite build` → `d1 migrations apply --remote` → `wrangler deploy`，配合 `scheduler_runs`、`delivery_logs` 审计表与 `wrangler tail` 实时追踪。

---

## 4. 工程目录结构（与真实工作区一致）

```text
/Users/szn/Desktop/ST
├── migrations/
│   └── 0001_init.sql                 # D1 8 张核心表及部分唯一索引
├── src/
│   ├── domain/                       # 纯函数领域层（Browser & Worker 通用）
│   │   ├── types.ts                  # 核心实体与计算 DTO 类型
│   │   ├── time.ts                   # YYYY-MM-DD civil date 与 Intl 时区工具
│   │   ├── lunar.ts                  # 1900-2100 农历位表与加减算法
│   │   ├── billing.ts                # 周期推算、月末钳制、auto_advance 有界追赶、手动续费
│   │   ├── reminders.ts              # 双轨提醒判定、去重键构造、nextReminderDate 派生
│   │   ├── currency.ts               # 11 币种、MRR/ARR 归一化与实际支出汇总
│   │   └── index.ts                  # 统一导出
│   ├── worker/                       # Cloudflare Worker 后端
│   │   ├── index.ts                  # fetch & scheduled 入口
│   │   ├── app.ts                    # Hono 应用组装、/api 挂载与 ASSETS 回退
│   │   ├── env.ts                    # Bindings / AppVariables / AppSettings 类型
│   │   ├── scheduler.ts              # Hourly Cron 主控（追赶 -> 双轨评估 -> 投递 -> 裁剪）
│   │   ├── auth/
│   │   │   ├── crypto.ts             # PBKDF2-SHA256、HS256 JWT、SHA-256、Cookie 工具
│   │   │   └── middleware.ts         # BOOTSTRAP 引导与 requireAuth 中间件
│   │   ├── db/
│   │   │   └── repositories.ts       # D1 数据访问、db.batch 原子写入、汇率缓存与备份恢复
│   │   ├── notify/
│   │   │   ├── channel.ts            # 11 渠道元信息、掩码/合并、redactSecrets、fetchWithTimeout
│   │   │   ├── ssrf.ts               # 外链 URL 协议/内网/混淆 IP 阻断器
│   │   │   ├── dispatch.ts           # 并行分发与异常脱敏收集
│   │   │   └── channels/*.ts         # telegram, bark, notifyx, webhook, wecom, resend,
│   │   │                             # gotify, serverchan, pushplus, ntfy, wpush
│   │   └── routes/                   # auth, subscriptions, dashboard, settings,
│   │                                 # channels, logs, backup, thirdparty
│   ├── client/                       # React 19 单页应用
│   │   ├── main.tsx                  # 应用挂载与 tokens.css 引入
│   │   ├── App.tsx                   # 顶部导航、单色主题按钮、CommandMenu(⌘K)、4 视图路由与 Sheet
│   │   ├── api/client.ts             # 强类型 Fetch 客户端与 ApiError 封装
│   │   ├── lib/format.ts             # 货币/周期/剩余天数格式化与 HTML 转义
│   │   ├── styles/tokens.css         # FabricKit Dark/Light 令牌、.fui 规则与 fixed 弹层覆盖
│   │   ├── components/
│   │   │   ├── ChannelIcon.tsx       # 11 个通知渠道单色品牌矢量图标
│   │   │   ├── SubscriptionSheet.tsx # 7 核心字段 + 折叠高级区 + 付款历史 + HoldButton
│   │   │   └── ChannelSheet.tsx      # 11 渠道动态表单、只写密钥占位与显式清空
│   │   └── pages/
│   │       ├── AuthGate.tsx          # 原子首次初始化 / 登录门户
│   │       ├── OverviewPage.tsx      # 4 KPI + 紧迫度排序 DataTable + 行内一键续费
│   │       ├── AnalyticsPage.tsx     # 7D/30D 现金流折线图、分类柱状图与分类明细表
│   │       ├── LogsPage.tsx          # 投递审计与 Cron 运行历史（cursor 分页）
│   │       └── SettingsPage.tsx      # 单栏设置卡片、11 渠道网格、改密/Token SecretReveal、备份恢复
│   ├── components/fabricui/          # 28 个已安装 FabricKit React 组件与样式
│   └── lib/fabricui/                 # FabricKit 共享物理/交互 JS 引擎与 .d.ts
├── tests/
│   ├── domain/*.test.ts              # 领域纯函数单测（4 文件，22 tests）
│   ├── worker/*.test.ts              # Mock D1 API 与调度集成测试（2 文件，10 tests）
│   └── acceptance/*.test.ts          # 端到端流程与回归验收测试（2 文件：e2e-flows 4 + challenger-regressions 11 = 15 tests）
├── index.html                        # SPA 入口（防闪烁主题脚本 + body.fui）
├── vite.config.ts                    # Vite 构建与 /api 本地代理
├── wrangler.toml                     # Single Worker + [assets] + D1 + Cron 配置
└── package.json                      # 脚本与依赖声明
```

---

## 5. 核心执行生命周期

### 5.1 HTTP 请求生命周期

```mermaid
sequenceDiagram
  autonumber
  participant C as Client Browser
  participant E as Cloudflare Edge [assets]
  participant W as Hono Worker (/api/*)
  participant D as Cloudflare D1

  alt 非 /api/* 请求（静态资源或客户端路由）
    C->>E: GET / 或 /assets/index-*.js
    E-->>C: 直接返回物理资产或 SPA index.html
  else /api/* 请求（run_worker_first）
    C->>W: HTTP Request + HttpOnly Cookie / Bearer
    W->>W: ensureBootstrapFromEnv() (仅未完成 setup 时写入)
    W->>D: requireAuth 校验 jwt_secret & Cookie（公开路由除外）
    alt 鉴权失败
      W-->>C: 401 UNAUTHORIZED
    else 鉴权通过
      W->>W: 领域规则校验 & SSRF 检查
      W->>D: SQL / db.batch() 原子读写
      D-->>W: 查询/变更结果
      W-->>C: JSON DTO（密钥字段已掩码）
    end
  end
```

### 5.2 每小时整点 Cron 调度生命周期（`0 * * * *`）

```mermaid
flowchart TD
  Start["Cron Trigger: runScheduler(env, now)"] --> Boot["ensureBootstrapFromEnv & 读取 app_settings"]
  Boot --> Load["并行查询 active 订阅与 11 个通知渠道"]
  Load --> Loop{"遍历每条 active 订阅"}
  Loop -->|daysRemaining == 0| KeepDue["保留当日不推进，确保 offset=0 当天可触发"]
  Loop -->|daysRemaining < 0 且 auto_advance| CatchUp["catchUpAutoAdvance 有界追赶<br/>(公历<=120 / 农历<=60 周期)"]
  CatchUp --> BatchDB["applyAutoAdvanceInDb:<br/>更新 next_billing_date + INSERT OR IGNORE 幂等记账"]
  KeepDue --> Eval
  BatchDB --> Eval["evaluateSubscriptionReminders 双轨评估"]
  Loop -->|其他情况| Eval
  Eval --> Track1["轨道1: digestHour 门控 + reminderOffsetsDays<br/>键: subId:offset_d:nextBillingDate"]
  Eval --> Track2["轨道2: 每小时独立检查 overdueRepeatHours<br/>键: subId:overdue:epochHourBucket"]
  Track1 --> Dedupe{"isDedupeActive?"}
  Track2 --> Dedupe
  Dedupe -->|已存在| Skip["dedupedCount += 1"]
  Dedupe -->|未去重| Dispatch["dispatchNotification 并行推送至已启用渠道"]
  Dispatch --> Log["写入 delivery_logs（含脱敏 error/excerpt）"]
  Log --> Success{"至少 1 个渠道成功?"}
  Success -->|是| WriteDedupe["写入 reminder_dedupe（TTL 48h 或 2×repeatHours）"]
  Success -->|否| NoDedupe["不写去重键，等待下次整点重试"]
  Skip --> NextSub["下一条订阅"]
  WriteDedupe --> NextSub
  NoDedupe --> NextSub
  NextSub -->|全部完成| Finish["写入 scheduler_runs + pruneOldLogsAndDedupe 清理"]
```
