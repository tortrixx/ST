# SubsTracker

**个人 / 轻量自托管的订阅追踪与到期提醒工具。** 把散落在各个平台上的订阅收进一个清爽的黑白面板：什么时候扣款、还剩几天、该不该续、今年到底花了多少。

React 19 + Vite 前端，Hono + Cloudflare Worker 后端，数据存 Cloudflare D1，整站打包成**一个 Worker + 每小时 Cron** 部署，个人使用基本落在免费额度内。支持 **EN / 中文** 双语、深浅主题、农历与公历账单、11 种通知渠道。

> 基于 [`wangwangit/SubsTracker`](https://github.com/wangwangit/SubsTracker)（v3）重新设计与实现；**数据结构与 v3 不兼容**，无自动导入工具。

![订阅总览（英文）](docs/assets/overview-en.png)

<table>
  <tr>
    <td width="50%"><img src="docs/assets/overview-zh.png" alt="订阅总览（中文）" /></td>
    <td width="50%"><img src="docs/assets/new-subscription.png" alt="新建订阅弹窗" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/analytics.png" alt="分析页" /></td>
    <td width="50%"><img src="docs/assets/settings-channels.png" alt="设置与通知渠道" /></td>
  </tr>
</table>

![手机端（中文）](docs/assets/mobile-zh.png)

## 功能亮点

- **订阅管理**：名称/金额/币种/分类/周期（每周、每月、每季、每年或自定义 1–1000 天/月/年）/下次账单日/备注；3 种状态 × 3 种续订策略（手动续订、自动顺延、按实付日重置）。
- **懂日历的计费**：账单日按公历日期存储计算，不受时区/DST 漂移影响；支持月末锚定（`1/31 → 2/28 → 3/31`）与 1900–2100 年农历（含闰月、大小月钳制）。
- **双轨提醒，每小时 Cron 检查**：到期前偏移提醒（默认 7/3/1/0 天，从每日摘要时间起发送，错过可当天补发并去重）；逾期后可按 1–168 小时重复提醒（不受摘要时间限制），直到续订或"确认逾期"。只有至少一个渠道发送成功才记去重键。
- **11 个通知渠道**：Telegram、Bark、NotifyX、Webhook、企业微信、Resend、Gotify、ServerChan、PushPlus、ntfy、WPush；密钥只写、响应脱敏、可单渠道测试。
- **看得懂的统计**：MRR / ARR（归一化到默认货币）、本月/本年实付、未来 7/30 天现金流、分类 MRR/ARR；11 种币种，汇率 24h 缓存并标注来源。
- **顺手的前端**：图标 + 文字顶栏导航、居中弹窗、`⌘K` 命令菜单、快捷键、明暗主题、完整中英切换（跟随浏览器语言并记住选择）、手机端底部导航与卡片式列表。
- **运维友好**：JSON 备份/恢复（合并或替换）、第三方 `POST /api/notify` 触发、投递与调度日志、单管理员原子初始化、登出/改密即吊销会话、SSRF 与请求体校验、通用 500 错误。

## 环境要求

- **Node 22**（`.nvmrc` 为 `22`；`engines.node >= 20`）与 npm。
- 本地开发与测试**不需要** Cloudflare 账号；只有部署到线上才需要（免费计划即可）。
- 跑浏览器 E2E 需本机安装 Chrome（CI 使用 Playwright Chromium）。

## 快速开始（本地）

```bash
npm install                    # 1. 安装依赖
npm run db:migrate:local       # 2. 初始化本地 D1
npm run dev:worker             # 3. 启动 Worker API + 本地 D1（127.0.0.1:8787）
npm run dev                    # 4. 另开终端启动 Vite（http://localhost:5173）
```

打开 <http://localhost:5173>，首次访问会引导创建管理员（用户名、密码 ≥8 位、时区、默认货币），完成后自动登录。可选：复制 `.dev.vars.example` 为 `.dev.vars` 并用 `BOOTSTRAP_ADMIN_PASSWORD` 预建管理员。

## 常用脚本

| 脚本 | 说明 |
|---|---|
| `npm run dev` | Vite 前端（`/api` 代理到 `127.0.0.1:8787`） |
| `npm run dev:worker` | 本地 Worker（API + 本地 D1；本地 Cron 触发见开发文档） |
| `npm run db:migrate:local` | 应用 D1 迁移到本地数据库 |
| `npm run build` | 构建 SPA 到 `dist/`（部署时作为静态资源上传） |
| `npm run typecheck` | 前端 + Worker + E2E（Playwright）TypeScript 检查 |
| `npm test` | Vitest：领域单测、Worker 路由/调度（内存 D1）、端到端验收回归 |
| `npm run e2e` | Playwright 浏览器 E2E：自动构建并在 `127.0.0.1:8788` 启动隔离 Worker（独立 `.wrangler/e2e-<port>` 数据库） |
| `npm run e2e:headed` / `npm run e2e:report` | 有头调试 / 打开 HTML 报告 |
| `npm run e2e:server` / `npm run e2e:install` | 构建并启动 E2E 隔离 Worker（通常由 `e2e` 自动拉起）/ 安装 Playwright Chromium（CI 用；本地 Chrome 可跳过） |

本地 Cron 手动触发、`.dev.vars`、迁移与排障见 [docs/development.md](docs/development.md)。部署到 Cloudflare、CI/CD 与备份 Runbook 见 [docs/deployment.md](docs/deployment.md)。

## 语言与快捷键

- 顶栏 `EN / 中文` 切换；首次跟随浏览器语言，选择保存在 `localStorage`。日期、金额、分类、图表、日期选择器、渠道名都会随语言切换。
- `⌘K` / `Ctrl+K`：命令菜单（跳转、新建订阅、切主题、刷新、退出、搜索订阅）；`G` 然后 `O`/`A`/`L`/`S`：总览/分析/日志/设置；`N`：新建订阅；`Esc` 关闭弹窗；`⌘/Ctrl+Enter` 保存订阅。
- 移动端（≤920px）使用底部导航；窄屏下表格变卡片、弹窗全屏。

## 架构一览

```mermaid
flowchart LR
  B[浏览器 SPA] --> W[Cloudflare Worker]
  C[Cron 0 * * * *] --> W
  W -->|/api/*| H[Hono 路由 + 鉴权/校验]
  W -->|其他路径| A[Static Assets<br/>dist/]
  H --> D[(D1 · 8 张表)]
  W -->|通知| P[11 个渠道]
  W -->|DoH / 汇率| N[Cloudflare DoH · frankfurter.dev]
```

一个 Worker 同时托管静态资源、REST API 与每小时 Cron；D1 中 8 张表覆盖订阅、付款流水、渠道、提醒去重、投递日志、调度记录、设置与汇率缓存。领域逻辑（日期、农历、计费、提醒、货币）集中在 `src/domain/`，可在 Node 下独立测试。详见 [docs/architecture.md](docs/architecture.md)。

## 安全与限制（实话实说）

- 单管理员、无多用户/角色；无"忘记密码"在线入口（需按部署文档重置）。
- 会话是 24h `HttpOnly; SameSite=Lax` JWT Cookie（HTTPS 下加 `Secure`）；登出/改密轮换签名密钥。写请求校验同源 `Origin` 与 JSON `Content-Type`，不开放 CORS。
- 渠道 URL 做 SSRF 校验（私网/回环/保留地址、IPv4 混淆、IPv6 转换地址、DoH 解析、逐跳重定向，最多 3 跳）；**残余风险**：DNS 重绑定窗口未做 IP 固定，DoH 部分失败 fail-closed、整体故障 fail-open。
- 渠道密钥在 D1 中明文保存（发送时需要），API 读取时掩码；导出备份默认不含密钥，选择包含时请妥善保管文件。
- 登录（60 次/5 分钟/IP）与 `/api/notify`（120 次/分钟/IP）限流是 **isolate 内内存计数**，只是减速带，不是强防刷；可叠加 Cloudflare WAF / Access。
- 提醒是尽力而为的"至少一次"语义；Cron 最小粒度 1 小时；日志自动清理（30 天 / 最近 1000 条投递、500 次运行）。
- 汇率依赖第三方免费接口，失败时回退缓存/内置汇率；农历与日期范围限制在 1900–2100。
- **不兼容 v3 的 KV 数据**，无自动导入；可手工录入，或生成 v4 备份 JSON（`version: 4`）后恢复导入（格式见 [docs/api.md](docs/api.md#备份与恢复)）。

## 文档

| 文档 | 内容 |
|---|---|
| [使用指南](docs/guide.md) | 订阅/续订策略、提醒规则、渠道配置、分析口径、备份恢复、语言与快捷键、移动端 |
| [本地开发](docs/development.md) | 环境、启动、`.dev.vars`、D1 迁移、本地 Cron 测试、测试与排障 |
| [架构](docs/architecture.md) | 技术栈、仓库地图、请求/Cron 生命周期、8 表数据模型、领域不变量、安全边界 |
| [API 参考](docs/api.md) | 认证与全部端点、错误码、备份/恢复规则、`/api/notify`、SSRF 与脱敏 |
| [部署与运维](docs/deployment.md) | Cloudflare D1/密钥/部署、CI/CD、备份 Runbook、安全加固与已知限制、可观测性 |
| [贡献指南](docs/contributing.md) | 分支/PR 流程、检查清单、i18n 规范、测试要求、提交风格 |

## 致谢

- 原项目 [`wangwangit/SubsTracker`](https://github.com/wangwangit/SubsTracker)（MIT，Copyright © 2025 一只会飞的旺旺）：订阅追踪与多渠道提醒的定位与思路来源。本项目为独立重写，沿用 MIT 许可，见 [LICENSE](LICENSE)。
- UI 设计令牌与组件思路来自 [FabricKit](https://fabrickit.org/docs)（极简黑白单色风格）。

## 从 v3 升级

v4 使用全新的 D1 表结构与接口，不读取 v3 的 KV 数据，也没有内置迁移脚本。做法：手工重新录入，或按 [docs/api.md](docs/api.md#备份与恢复) 的 `version: 4` 格式生成备份 JSON 后用设置页的"从 JSON 恢复"导入。

## 参与贡献

欢迎 Issue 与 PR。开发约定、测试要求与 i18n 规范见 [docs/contributing.md](docs/contributing.md)；[CONTRIBUTING.md](CONTRIBUTING.md) 是快速入口。
