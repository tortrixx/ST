<p align="center">
  <img src="public/favicon.svg" width="56" height="56" alt="SubsTracker 图标" />
</p>

<h1 align="center">SubsTracker</h1>

<p align="center">
  一个可自托管的订阅追踪与到期提醒工具。<br />
  记录订阅、付款与续费周期，在临近到期时通过多个渠道提醒你。
</p>

<p align="center">
  <a href="https://742389.xyz">在线体验</a> ·
  <a href="docs/guide.md">使用指南</a> ·
  <a href="docs/deployment.md">部署指南</a> ·
  <a href="docs/api.md">API 参考</a>
</p>

<p align="center">
  <a href="https://github.com/tortrixx/ST/actions/workflows/ci.yml"><img src="https://github.com/tortrixx/ST/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <a href="https://github.com/tortrixx/ST/releases"><img src="https://img.shields.io/github/v/release/tortrixx/ST?color=111111&label=release" alt="Latest release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111111" alt="License: MIT" /></a>
  <a href="docs/deployment.md"><img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1-111111?logo=cloudflare&logoColor=white" alt="Cloudflare Workers + D1" /></a>
</p>

## 产品预览

<p align="center">
  <img src="docs/assets/overview-zh.png" width="100%" alt="SubsTracker 订阅总览（浅色主题）：到期状态、续费周期、金额与月度支出" />
</p>

<p align="center"><sub>订阅总览 · 红色表示过期，琥珀色表示今天到期，绿色表示未来七天到期，灰色表示更晚或未启用</sub></p>

<table>
  <tr>
    <td width="33.33%"><img src="docs/assets/new-subscription.png" alt="新建订阅弹窗（浅色主题）" /></td>
    <td width="33.33%"><img src="docs/assets/analytics.png" alt="分析：现金流与分类支出（浅色主题）" /></td>
    <td width="33.33%"><img src="docs/assets/settings-channels.png" alt="通知渠道设置（浅色主题）" /></td>
  </tr>
  <tr>
    <td align="center"><sub>新建订阅</sub></td>
    <td align="center"><sub>分析与现金流</sub></td>
    <td align="center"><sub>通知渠道</sub></td>
  </tr>
</table>

<p align="center"><sub>更多截图：<a href="docs/assets/overview-dark.png">深色主题</a> · <a href="docs/assets/mobile-zh.png">手机端</a> · <a href="docs/assets/overview-en.png">English</a> · <a href="docs/assets/email-preview.png">邮件模板</a></sub></p>

## 核心特性

- 订阅与续订：记录金额、周期、状态和续订策略，支持公历 / 农历、月末锚定、付款流水与快捷续订。
- 到期提醒：默认提前 7 / 3 / 1 / 0 天提醒，可为每个订阅调整偏移；支持逾期重复提醒。
- 多渠道通知：Telegram、Bark、企业微信、Webhook、Resend、ntfy 等 11 种渠道，支持单独测试与投递日志。
- 支出分析：MRR / ARR、未来 7 / 30 天现金流、分类支出和实际付款；多币种按统一汇率折算。
- 自托管：单个 Cloudflare Worker 托管界面、API 与每小时 Cron；数据保存在 D1，支持 JSON 备份恢复、中文 / English 和系统主题跟随。

## 快速部署

需要 Cloudflare 账号、Node 22 与 `npx wrangler login`（或设置 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`）。一个 Worker、一个 D1 数据库和一个每小时 Cron 即可运行：

```bash
npm install
npx wrangler d1 create substracker-db
# 将命令输出的 database_id 填入 wrangler.toml
npx wrangler d1 migrations apply substracker-db --remote
npm run build
npx wrangler deploy
```

- 把 `wrangler.toml` 中的 `database_id` 替换为上一步创建的 ID。仓库内的 `routes` 指向示例域名 `742389.xyz`；部署到自己的域名时请修改或删除它（删除后可使用 `workers.dev` 地址）。`custom_domain = true` 需要先清理该主机名冲突的 A / AAAA / CNAME 记录。
- **请先完成初始化，再公开站点。** 首次初始化是先到先得的公开端点。部署后先执行 `npx wrangler secret put BOOTSTRAP_ADMIN_PASSWORD`（8–256 位），访问站点或 `/api/auth/session` 触发初始化，随后删除该 secret。管理员用户名默认为 `admin`，可用 `BOOTSTRAP_ADMIN_USERNAME` 设置；也可以先启用 Cloudflare Access。
- 这是单管理员工具，没有多用户、RBAC、2FA 或在线找回密码；通知渠道密钥以明文保存在 D1 中（API 读取时掩码，导出备份默认不含密钥），Workers Free 每次调用最多 50 次 D1 查询，触发提醒较多时请升级 Workers Paid 或减少触发量。

完整步骤、自动部署、Secrets、备份和密码重置见 [部署与运维](docs/deployment.md)。

> **与 v3 不兼容**：v4 使用全新的 D1 表结构和 API，不读取 v3 的 KV 数据，也没有自动迁移工具。升级方式见 [从 v3 升级](docs/guide.md#从-v3-升级)。

## 本地开发

需要 Node 22（最低 `>=20`）与 npm；本地开发和测试不需要 Cloudflare 账号。

```bash
npm install
npm run build
npm run db:migrate:local
npm run dev:worker  # API + 本地 D1，http://127.0.0.1:8787

# 另开一个终端
npm run dev         # http://localhost:5173
```

打开 <http://localhost:5173>，按首次访问向导创建管理员。请固定使用 `localhost` 或 `127.0.0.1` 同一个主机名；环境变量、测试与排障见 [本地开发](docs/development.md)。

## 文档

- [使用指南](docs/guide.md)：首次使用、订阅与续订、提醒、通知渠道、分析、备份、快捷键与 v3 升级。
- [架构](docs/architecture.md)：技术栈、仓库地图、请求与 Cron 生命周期、数据模型、领域不变量与安全边界。
- [API 参考](docs/api.md)：认证、端点、错误码、备份与恢复、`/api/notify` 和脱敏规则。
- [部署与运维](docs/deployment.md)：Cloudflare 部署、自定义域名、CI/CD、Secrets、Runbook 与已知限制。
- [本地开发](docs/development.md)：环境、脚本、测试、调试与排障。
- [安全策略](SECURITY.md)：漏洞报告流程与支持范围。
- [贡献指南](CONTRIBUTING.md)：分支、PR、i18n 与测试要求。

其他记录：[路线图](ROADMAP.md) · [变更日志](CHANGELOG.md) · [发布](https://github.com/tortrixx/ST/releases) · [经验教训](docs/lessons-learned.md)。发现安全问题时，请按安全策略私下报告，不要公开提交 Issue。

## 致谢与许可

SubsTracker 基于 [wangwangit/SubsTracker](https://github.com/wangwangit/SubsTracker)（MIT，Copyright © 2025 一只会飞的旺旺）重新设计与实现；界面令牌与组件思路来自 [FabricKit](https://fabrickit.org/docs)；动态线性图标来自 [Kubai Icons](https://icons.kubai.design/)（MIT）。

本项目以 [MIT License](LICENSE) 发布，Copyright © 2026 SubsTracker contributors。README 截图中的订阅、金额与账号均为演示数据。
