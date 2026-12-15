<h1 align="center">SubsTracker</h1>

<p align="center">
  <strong>把散落在各个平台的订阅，收进一个清爽的黑白面板。</strong><br />
  什么时候扣款、还剩几天、该不该续、今年到底花了多少——一眼看完。
</p>

<p align="center">
  <a href="https://github.com/tortrixx/ST/actions/workflows/ci.yml"><img src="https://github.com/tortrixx/ST/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/tortrixx/ST/releases"><img src="https://img.shields.io/github/v/release/tortrixx/ST?color=111111" alt="Latest release" /></a>
  <a href="https://742389.xyz"><img src="https://img.shields.io/badge/live-742389.xyz-2ea44f?logo=cloudflare&logoColor=white" alt="Live: 742389.xyz" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111111.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Node-22-339933?logo=nodedotjs&logoColor=white" alt="Node 22" />
  <img src="https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=111111" alt="React 19" />
  <img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1-f38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers + D1" />
  <img src="https://img.shields.io/badge/tests-139%20Vitest%20%2B%209%20Playwright-2ea44f" alt="Tests: 139 Vitest + 9 Playwright" />
  <img src="https://img.shields.io/badge/i18n-EN%20%2F%20%E4%B8%AD%E6%96%87-111111" alt="i18n: EN / 中文" />
</p>

<p align="center">
  <a href="#为什么是-substracker">为什么</a> · <a href="#功能一览">功能</a> · <a href="#快速开始">快速开始</a> · <a href="#安全与限制实话实说">安全与限制</a> · <a href="#文档">文档</a> · <a href="ROADMAP.md">路线图</a> · <a href="CHANGELOG.md">变更记录</a>
</p>

> **个人 / 轻量自托管**的订阅追踪与到期提醒工具：React 19 + Vite 6 前端，Hono 4 + Cloudflare Worker 后端，数据存 Cloudflare D1；整站 = **一个 Worker + 每小时 Cron**，个人使用通常落在免费额度内。
> 基于 [`wangwangit/SubsTracker`](https://github.com/wangwangit/SubsTracker)（v3）重新设计与实现；**数据结构与 v3 不兼容**，无自动导入工具。
>
> **线上实例**：<https://742389.xyz>（Cloudflare Worker `substracker` + D1 `substracker-db`，2026-12-14 部署；备用入口 <https://substracker.szn624334.workers.dev>）。

![订阅总览（中文）](docs/assets/overview-zh.png)

<table>
  <tr>
    <td width="50%"><img src="docs/assets/overview-en.png" alt="订阅总览（English）" /></td>
    <td width="50%"><img src="docs/assets/new-subscription.png" alt="新建订阅：居中弹窗与账单/提醒设置" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/analytics.png" alt="分析页：未来现金流、分类 MRR 与实付" /></td>
    <td width="50%"><img src="docs/assets/settings-channels.png" alt="设置页：11 个通知渠道、安全与备份" /></td>
  </tr>
</table>

<p align="center"><img src="docs/assets/mobile-zh.png" width="300" alt="手机端（中文，390×844）" /></p>

<p align="center"><img src="docs/assets/email-preview.png" width="520" alt="Resend 邮件模板（渠道测试的三条示例订阅）" /></p>

<p align="center"><img src="docs/assets/email-mobile.png" width="260" alt="Resend 邮件模板（手机 390px，已放大主要内容字号）" /></p>

## 为什么是 SubsTracker

订阅散落在信用卡账单、应用商店和邮箱里。SubsTracker 把它们集中到一块自己掌控的面板：

- **不再漏续费**：到期前 7 / 3 / 1 / 0 天提醒；**开启逾期重复提醒后**（`overdueRepeatHours`，默认关闭，可在订阅弹窗设为 1–168 小时），逾期期间按小时重复发送直到续订或确认逾期；只有至少一个渠道发送成功才写去重键，不会重复轰炸。
- **账算得明白**：MRR / ARR、本月/本年实付、未来 7/30 天现金流、分类 MRR，统一折算到默认货币，汇率来源（实时 / 缓存 / 兜底）标注清楚。
- **懂中国用户的日历**：账单日按公历日期计算，不受时区/DST 漂移影响；支持 1900–2100 年农历（含闰月）与"固定到月末"。
- **数据在自己手里**：没有外部后端、CDN 或 KV；一个 Worker 托管 SPA、API 与 Cron，JSON 备份支持合并 / 替换。

## 功能一览

| 模块 | 你能得到什么 |
|---|---|
| 订阅与续订 | 3 种状态 × 3 种续订策略（手动 / 自动顺延 / 按实付日重置）；每周、每月、每季、每年或自定义 1–1000 天/月/年；行内一键续订与付款流水。 |
| 日期与账单 | `YYYY-MM-DD` 公历日期 + 时区语义分离；月末锚定（`1/31 → 2/28 → 3/31`）；农历闰月按真实月序推进、大小月钳制。 |
| 双轨提醒 | 提前偏移 0–365 天（最多 10 个，默认 7/3/1/0），摘要窗口 `localHour >= digestHour` 起当天可补发并去重；逾期重复 1–168 小时（默认关闭），按小时桶发送。 |
| 通知渠道 | Telegram、Bark、NotifyX、Webhook、企业微信、Resend、Gotify、ServerChan、PushPlus、ntfy、WPush；单渠道测试、密钥只写、响应脱敏；Resend 支持简约 HTML 邮件模板（含纯文本回退与示例测试预览）。 |
| 分析与统计 | MRR / ARR、本月/本年实付、未来 7/30 天现金流、分类 MRR/ARR；11 种币种，汇率 24h 缓存并标注 `live` / `cache` / `fallback`。 |
| 界面与 i18n | 亮暗主题跟随浏览器/系统 `prefers-color-scheme` 自动切换；默认中文，EN / 中文切换并记住选择；居中弹窗、`⌘K` 命令菜单、快捷键；≤920px 底部导航、≤720px 卡片列表与全屏弹窗，移动端安全区与触摸目标适配。 |
| 备份与恢复 | `version: 4` JSON 备份，合并 / 替换两种模式；恢复前整批校验；默认不含渠道密钥；不涉及管理员凭据、令牌与日志。 |
| 运维与集成 | 第三方 `POST /api/notify` 触发、投递与调度日志、单管理员原子初始化、登出/改密即吊销会话、SSRF 与请求体校验。 |

## 快速开始

**环境**：Node 22（`.nvmrc`；`engines.node >= 20`）与 npm。本地开发和测试**不需要** Cloudflare 账号，只有部署才需要；跑浏览器 E2E 需本机 Chrome（CI 用 Playwright Chromium）。

```bash
npm install                 # 1. 安装依赖
npm run build               # 2. 首次构建 dist/（wrangler 的 [assets] 目录必须存在）
npm run db:migrate:local    # 3. 初始化本地 D1（写入 .wrangler/state）
npm run dev:worker          # 4. Worker API + 本地 D1 → 127.0.0.1:8787
npm run dev                 # 5. 另开终端：Vite → http://localhost:5173
```

打开 <http://localhost:5173>，首次访问进入"初始化工作区"：设置管理员用户名、密码（≥8 位）、时区、默认货币后自动登录。可选：复制 `.dev.vars.example` 为 `.dev.vars`，用 `BOOTSTRAP_ADMIN_PASSWORD` 预建管理员（密码须 8–256 位、用户名 ≤64，否则忽略并保留初始化表单）。

> 用 `localhost:5173` 或 `127.0.0.1:5173` 之一访问，不要混用主机名，否则写请求会被同源 CSRF 校验拦截。

**部署到 Cloudflare**（一个 Worker + 一个 D1；免费计划通常够用）：

前置：`npx wrangler login`（浏览器 OAuth）或设置 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`。`wrangler.toml` 已包含自定义域名 `742389.xyz` 与 `workers_dev = true`；部署到自己的域名时修改 `routes`，并先删除该主机名上冲突的 A/AAAA/CNAME 记录。

```bash
npx wrangler d1 create substracker-db    # 把输出的 database_id 填入 wrangler.toml
npx wrangler d1 migrations apply substracker-db --remote
npm run build
npx wrangler deploy                      # 静态资源 + API + 每小时 Cron + 自定义域名一起上线
```

首次部署完成后立即（在向他人公开站点前）设置 `BOOTSTRAP_ADMIN_PASSWORD` 并访问一次站点完成管理员初始化，随后删除该 secret（具体命令与顺序见部署文档）。也可以走 `Actions → Deploy (manual)` 手动工作流（配置 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`D1_DATABASE_ID`；含自定义域名时 Token 还需 `Workers Routes:Edit`）。Secrets、备份、上线验证记录与重置管理员密码的 Runbook 见 [docs/deployment.md](docs/deployment.md)。

## 常用脚本

| 脚本 | 说明 |
|---|---|
| `npm run dev` / `dev:worker` | Vite 前端（`/api` 代理到 `127.0.0.1:8787`）/ 本地 Worker + D1 |
| `npm run db:migrate:local` | 应用 `migrations/` 到本地 D1 |
| `npm run build` | 构建 SPA 到 `dist/`（部署时作为静态资源上传） |
| `npm run typecheck` | 前端 + Worker + E2E（含 `playwright.config.ts`）TypeScript 检查 |
| `npm test` | Vitest：领域单测、Worker 路由/调度（内存 D1）、端到端验收与安全回归 |
| `npm run audit:prod` | 生产依赖漏洞审计（`npm audit --omit=dev --audit-level=high`，CI 门禁） |
| `npm run e2e` | Playwright 浏览器 E2E：自动构建并在 `127.0.0.1:8788` 启动隔离 Worker（`.wrangler/e2e-<port>` 独立 D1） |
| `npm run e2e:headed` / `e2e:report` / `e2e:install` | 有头调试 / 打开 HTML 报告 / 安装 Playwright Chromium（CI 用；本地 Chrome 可跳过） |

质量基线：Vitest **15 个文件 / 139 个用例**；Playwright **9 个用例**（A–I，约 45–55 秒）。CI 的 `quality` job 依次跑生产依赖审计、typecheck、单测与构建，`e2e` job 跑浏览器 E2E；所有 GitHub Actions 固定到 commit SHA。本地 Cron 手动触发、`.dev.vars`、迁移与排障见 [docs/development.md](docs/development.md)。

## 语言与快捷键

- 默认简体中文；顶栏 `EN / 中文` 切换并记住选择（`localStorage` 的 `substracker_locale`）；日期、金额、分类、图表、日期选择器与渠道名同步切换。
- 亮暗主题跟随浏览器 / 系统的 `prefers-color-scheme` 自动切换，运行中修改系统外观也会即时生效；无手动主题按钮。
- `⌘K` / `Ctrl+K` 打开命令菜单；`G` 后按 `O` / `A` / `L` / `S` 前往总览 / 分析 / 活动日志 / 设置；`N` 新建订阅；`Esc` 关闭弹窗或菜单；`⌘/Ctrl+Enter` 在任意弹窗中保存（订阅与渠道配置）。
- ≤920px 切换为底部导航，≤720px 表格变卡片、弹窗全屏；移动端适配刘海安全区、放大触摸目标并堆叠渠道操作区。完整规则见 [docs/guide.md](docs/guide.md)。

## 架构一览

```mermaid
flowchart LR
  B[浏览器 SPA] -->|HTTPS| W[Cloudflare Worker]
  C[Cron 0 * * * *] --> W
  W -->|/api/*| H[Hono 路由 + 鉴权/校验]
  W -->|其他路径| A[Static Assets<br/>dist/]
  H --> D[(D1 · 8 张表)]
  W -->|通知| P[11 个通知渠道]
  W -->|DoH / 汇率| N[Cloudflare DoH · frankfurter.dev]
```

一个 Worker 同时托管 SPA 静态资源、REST API 与每小时 Cron；D1 的 8 张表覆盖订阅、付款流水、渠道、提醒去重、投递日志、调度记录、设置与汇率缓存。静态资源响应由 Worker 附加 CSP、`X-Frame-Options: DENY`、HSTS（仅 HTTPS）等安全头；首屏主题脚本外置在 `public/theme-init.js`（按 `prefers-color-scheme` 在首屏前设置 `data-theme`）以满足 `script-src 'self'`。领域逻辑（日期、农历、计费、提醒、货币）集中在 `src/domain/`，可在 Node 下独立测试。详见 [docs/architecture.md](docs/architecture.md)。

| 路径 | 内容 |
|---|---|
| `src/domain/` | 纯领域逻辑：`time`、`lunar`、`billing`、`reminders`、`currency` |
| `src/worker/` | `index.ts`（fetch + scheduled）、`app.ts`、`http.ts`、`rate-limit.ts`、`auth/`、`db/`、`routes/`、`notify/`、`scheduler.ts` |
| `src/client/` | `App.tsx`、`pages/`、`components/`、`i18n/`、`lib/`、`api/` |
| `src/components/fabricui/`、`src/lib/fabricui/` | 无依赖 UI 组件与原生 JS 引擎（表格、日历、图表、命令菜单、Toast 等） |
| `public/`、`migrations/`、`scripts/`、`e2e/` | 静态文件（favicon、`theme-init.js`）、D1 Schema、E2E 隔离服务器、Playwright 用例 |
| `tests/` | `domain/` 单测、`worker/`（内存 D1）、`acceptance/` 验收与安全回归 |
| `docs/` | 使用指南、开发、架构、API、部署、贡献、复盘；`docs/assets/` 截图 |

## 安全与限制（实话实说）

- **单管理员**：无多用户、RBAC、2FA 或在线"忘记密码"；忘记密码按 [部署 Runbook](docs/deployment.md#运维-runbook) 重置。
- **会话**：PBKDF2-SHA256 密码哈希 + 24h `HttpOnly; SameSite=Lax` JWT Cookie（HTTPS 下加 `Secure`）；登出/改密轮换签名密钥，旧会话立即失效。
- **写请求防护**：校验同源 `Origin` 与 JSON `Content-Type`，不开放 CORS；请求体必须是 JSON 对象；未知异常统一返回 500 通用文案（恢复时的内部 D1 错误也只返回通用 500，不回显 SQL/约束细节）。PATCH 以 `updated_at` 做 CAS，并发冲突返回 409 `CONFLICT`；续订/自动顺延在同毫秒重复提交时也会清理失败方的付款，避免重复流水。
- **SSRF**：渠道 URL 在保存、恢复与发送时校验（私网/回环/保留地址、IPv4 混淆、IPv6 转换地址、DoH 解析、逐跳重定向 ≤3 跳、10s 超时）。**残余风险**：未做 IP 固定，存在 DNS 重绑定窗口；DoH 仅一记录族失败时 fail-closed，A/AAAA 全部失败时 fail-open。
- **密钥**：渠道密钥在 D1 中明文保存（发送时需要），API 读取时掩码、日志脱敏；导出备份默认不含密钥，勾选包含时请按机密文件保管。
- **输入上限**：JSON 请求体上限 10 MB（按 UTF-8 字节流式计数，声明 `Content-Length` 超限在解析前拒绝；分块或无长度请求超限同样返回 413 `PAYLOAD_TOO_LARGE`）；`/api/notify` 限制 `title` ≤200、`message` ≤4000、`channelIds` ≤32；搜索 `q` 超过 48 字节按 UTF-8 截断以适配 D1 `LIKE`；日志分页 `limit` 为 1–100 整数、游标 ≤512 字符；初始化在已完成时先返回 409，不再计算密码哈希。
- **限流**：登录 60 次 / 5 分钟 / IP、初始化 20 次 / 5 分钟 / IP、`/api/notify` 120 次 / 分钟 / IP；均为 isolate 内内存计数，只是减速带，公网部署建议叠加 Cloudflare Access / WAF；其余端点未限流。
- **提醒与数据**：Cron 最小粒度 1 小时，提醒是"至少一次"语义；日志保留 30 天 / 最近 1000 条投递 / 500 次运行；日期范围 1900–2100；订阅备注上限 2000 字符（创建/编辑/恢复一致），付款与续订备注 ≤500；汇率依赖第三方 `frankfurter.dev`（不跟随重定向、响应 ≤256 KB、仅接受 3 字母币种代码，失败回退缓存/兜底）。
- **D1 免费额度**：Workers Free 每次调用最多 50 次 D1 查询；调度器基础查询约 7 次，每条触发提醒约 2–3 次查询，单轮约 12–15 条单渠道提醒时接近上限。触发量更大时请升级 Workers Paid（1000 次/调用）或减少提醒偏移/启用渠道。详见 [docs/deployment.md](docs/deployment.md#安全加固与已知限制)。
- **浏览器防护**：Worker 托管的 SPA/静态资源带 CSP（`default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`object-src 'none'`、`frame-ancestors 'none'` 等）、`X-Frame-Options: DENY`、`Permissions-Policy`、`Cross-Origin-Resource-Policy: same-origin`、`nosniff`、`no-referrer`；HTTPS 下加 `Strict-Transport-Security`；API 响应另带 `X-Frame-Options`、`Permissions-Policy` 与 `no-store`。`style-src` 仍允许 `'unsafe-inline'`（React 内联样式与画布组件需要）；仍无 CSRF Token（仅 Origin + Content-Type）；本地 Vite 开发服务器（5173）不经过 Worker，因此不带这些响应头。
- **依赖**：`npm run audit:prod` 当前 0 个生产依赖漏洞；`wrangler`、`vitest` 等开发工具链的 dev-only 公告不阻塞 CI，升级计划见 [ROADMAP.md](ROADMAP.md)。
- **不兼容 v3**：全新的 D1 表结构与接口，无 KV 自动导入；可手工录入，或按 `version: 4` 备份格式导入（见 [docs/api.md](docs/api.md#备份与恢复)）。

完整清单、残余风险与加固建议见 [docs/deployment.md](docs/deployment.md#安全加固与已知限制)。

## 文档

| 文档 | 内容 |
|---|---|
| [使用指南](docs/guide.md) | 订阅/续订策略、提醒规则、渠道配置、分析口径、备份恢复、语言与快捷键、手机端 |
| [本地开发](docs/development.md) | 环境、启动、`.dev.vars`、D1 迁移、本地 Cron 测试、测试与排障 |
| [架构](docs/architecture.md) | 技术栈、仓库地图、请求/Cron 生命周期、8 表数据模型、领域不变量、安全边界 |
| [API 参考](docs/api.md) | 认证与全部端点、错误码、备份/恢复规则、`/api/notify`、SSRF 与脱敏 |
| [部署与运维](docs/deployment.md) | Cloudflare 部署、CI/CD、备份 Runbook、安全加固与已知限制、可观测性 |
| [贡献指南](docs/contributing.md) | 分支/PR 流程、检查清单、i18n 规范、测试要求、提交风格 |
| [安全策略](SECURITY.md) | 漏洞报告渠道、支持版本、响应流程、已知限制与安全测试约定 |
| [发布页](https://github.com/tortrixx/ST/releases) | 版本发布记录与源码归档；当前版本 `v4.0.0` |
| [版本变更](CHANGELOG.md) | Keep a Changelog 格式的发布记录；4.0.0 含两轮独立审计修复，`[Unreleased]` 保留给后续改动 |
| [路线图](ROADMAP.md) | 产品、安全加固、i18n、质量与可观测性的 Now / Next / Later |
| [经验教训](docs/lessons-learned.md) | 安全、前端、测试与流程复盘，以及持续积累的检查清单 |

## 从 v3 升级

v4 使用全新的 D1 表结构与接口，不读取 v3 的 KV 数据，也没有内置迁移脚本。做法：手工重新录入，或按 [docs/api.md](docs/api.md#备份与恢复) 的 `version: 4` 格式生成备份 JSON 后用设置页的"从 JSON 恢复"导入。

## 参与贡献

欢迎 Issue 与 PR。开发约定、测试要求与 i18n 规范见 [docs/contributing.md](docs/contributing.md)（快速入口：[CONTRIBUTING.md](CONTRIBUTING.md)）；计划与优先级见 [ROADMAP.md](ROADMAP.md)。安全漏洞请勿公开提 Issue，按 [SECURITY.md](SECURITY.md) 私下报告。

## 致谢与许可

- 原项目 [`wangwangit/SubsTracker`](https://github.com/wangwangit/SubsTracker)（MIT，Copyright © 2025 一只会飞的旺旺）：订阅追踪与多渠道提醒的定位与思路来源。本项目为独立重写，沿用 MIT 许可，见 [LICENSE](LICENSE)。
- UI 设计令牌与组件思路来自 [FabricKit](https://fabrickit.org/docs)（极简黑白单色风格）。
- 截图中的订阅、金额与账号均为演示数据，不包含真实密钥。
