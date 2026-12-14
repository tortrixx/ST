# 安全策略

SubsTracker 是个人 / 轻量自托管项目。我们认真对待安全问题：会确认、修复并记录在 [CHANGELOG.md](CHANGELOG.md) 与 [经验教训](docs/lessons-learned.md) 中，但**不提供漏洞赏金**。

## 支持范围

| 版本 | 是否接受安全报告 |
|---|---|
| `4.x`（当前 `main` 与最新发布） | ✅ |
| 上游 v3 / 非官方分支 / 自行修改的部署 | ❌（请先升级到 v4 并确认问题仍可复现） |

安全边界与已知残余风险见 [docs/deployment.md#安全加固与已知限制](docs/deployment.md#安全加固与已知限制) 与 [docs/architecture.md#安全边界](docs/architecture.md#安全边界)；报告前请先确认问题不在"已知限制"内。

## 如何报告

**请勿在公开 Issue / Discussion / PR 中披露未修复漏洞的细节。**

- 首选：通过 GitHub 的**私密漏洞报告**提交（仓库 **Security → Report a vulnerability**，或直接打开 <https://github.com/tortrixx/ST/security/advisories/new>）。只有维护者可见。
- 如果该入口不可用，请开一个**不含任何细节**的公开 Issue，只说明"需要私下联系以报告安全问题"；维护者会提供私密渠道。
- 建议在报告中包含：
  1. 受影响的版本 / commit 与部署方式（本地 `wrangler dev`、Cloudflare Workers、是否前置 Access/WAF）；
  2. 复现步骤或 PoC（可脱敏；不要使用真实生产凭据）；
  3. 影响评估（需要登录？需要管理员操作？是否可被未认证访问？）；
  4. 你希望的修复方式或缓解建议（可选）。

## 我们如何响应

- 个人维护项目，**尽力在 3 个工作日内确认收到**并给出初步判断；修复时间取决于严重程度与复现难度。
- 严重问题（认证绕过、远程代码执行、密钥/会话泄露、存储型 XSS 等）优先处理；修复会附带回归测试，必要时先在私下协调缓解措施。
- 修复发布后，会在 [CHANGELOG.md](CHANGELOG.md) 记录影响面与版本，并在致谢中署名（可匿名）。请给我们合理的修复与发布窗口，**通常不超过 90 天**；在此之前请勿公开利用细节。

## 测试时请遵守

- 只在自己的本地实例或你被明确授权的部署上测试；不要探测或影响他人的实例。
- 不要上传真实凭据、生产数据或恶意载荷到公开仓库；不要做破坏性压测或大规模扫描。
- 不要利用 SSRF 探测内网主机/云元数据服务；如需验证 SSRF 拦截，请使用本项目测试中的模拟 DNS/回环地址或你自己的测试端点。

## 不在范围内的已知限制（非漏洞）

- 单管理员设计：无多用户 / RBAC / 2FA / 登录审计 / 密码找回（见部署 Runbook）。
- 限流为单个 Worker isolate 内存计数，不跨实例共享；公网部署建议叠加 Cloudflare Access / WAF。
- SSRF 在 DoH 校验与实际连接之间存在 DNS 重绑定窗口（未做 IP 固定）；DoH 整体不可用时 fail-open（单记录族失败仍 fail-closed）。
- 渠道密钥以明文存于 D1（发送所需），API 仅返回掩码；备份默认不含密钥。
- CSP 的 `style-src` 仍允许 `'unsafe-inline'`；未使用 CSRF Token（仅同源 `Origin` + JSON `Content-Type` 校验）。
- `wrangler` / `vitest` 等开发工具链的 dev-only 依赖公告不进入生产包；生产依赖由 `npm run audit:prod` 门禁。
- 首次初始化先到先得：公开暴露前请先配置 `BOOTSTRAP_ADMIN_PASSWORD` 或启用 Cloudflare Access。

## 相关文档

[README](README.md) · [部署与已知限制](docs/deployment.md#安全加固与已知限制) · [架构安全边界](docs/architecture.md#安全边界) · [CHANGELOG](CHANGELOG.md) · [ROADMAP](ROADMAP.md)
