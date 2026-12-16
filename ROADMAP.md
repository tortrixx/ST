# 路线图

> 这是有意为之的**方向**，不是交付承诺。优先级会随真实使用反馈、维护者精力与安全审计结果调整；已发布的变更见 [CHANGELOG.md](CHANGELOG.md)。

## 原则

1. **个人 / 轻量自托管优先**：单管理员、一个 Worker + 一个 D1 就能跑；不为了"企业功能"牺牲部署简单性。
2. **安全声明以代码为准**：没做的防护不写在文档里；残余风险明确列出，而不是假装不存在。
3. **真实浏览器验证**：用户可见的行为要有 Vitest 回归；关键流程要有 Playwright 真实 Worker + 真实浏览器覆盖。
4. **默认简洁，按需增强**：新能力优先做成可选/可关闭，不引入外部运行时依赖或 CDN。
5. **文档与代码同一次提交**：行为、API、部署或安全边界变化时同步更新文档与 CHANGELOG。

状态图例：`[x]` 已交付 · `[ ]` 计划中 · `💡` 探索/待讨论

## 已交付：v4.0.0（2026-12-14）

基于上游 [`wangwangit/SubsTracker`](https://github.com/wangwangit/SubsTracker) v3 的独立重写，已通过 PR [#1](https://github.com/tortrixx/ST/pull/1) 合并到 `main` 并发布 `v4.0.0`；变更见 [CHANGELOG.md](CHANGELOG.md#400---2026-12-14)、发布见 [Releases](https://github.com/tortrixx/ST/releases)。

- [x] 单 Worker（静态资源 + `/api` + 每小时 Cron）+ D1 8 表架构
- [x] 订阅、续订策略、付款流水、公历/农历账单与 1900–2100 边界
- [x] 双轨提醒（提前偏移 + 逾期重复）与去重、补发、逐订阅错误隔离
- [x] 11 个通知渠道、密钥只写/掩码、响应脱敏、SSRF 校验与重定向防护
- [x] MRR / ARR / 实付 / 未来 7·30 天现金流、11 种币种与汇率缓存
- [x] 完整 EN / 中文 i18n、居中弹窗、命令菜单与快捷键、移动端底部导航
- [x] JSON 备份/恢复（合并 / 替换、严格校验、旧备份备注兼容）
- [x] 原子初始化、登出/改密吊销会话、CSRF、严格输入校验与 10 MB 请求体上限、登录/初始化/通知限流
- [x] 安全响应头：CSP、`X-Frame-Options: DENY`、HSTS（仅 HTTPS）、`Permissions-Policy`、`Cross-Origin-Resource-Policy`、`nosniff`、`no-referrer`；首屏主题脚本外置 `public/theme-init.js`
- [x] Vitest 13 文件 / 116 用例；Playwright 8 个浏览器 E2E；CI（`audit:prod` + quality + e2e，Actions 固定 SHA）与手动部署工作流
- [x] 两轮独立审计（后端/前端）与 pre-PR 复核：无 P0，2 个 P1 与全部 P2 已修复并补回归——HTML ID 转义与恢复 ID 字符集、PATCH CAS/同毫秒续订补偿、恢复 400/500 分类、bootstrap 策略、UTF-8 字节流式 413、URL 路径/请求头裸 token 脱敏、搜索/分页/汇率边界、对比度/开关标签/中文错误/弹窗快捷键/离线重试
- [x] 文档集：README、使用/开发/架构/API/部署/贡献指南、CHANGELOG、ROADMAP、经验教训、SECURITY

## 已上线：生产实例（2026-12-14）

- [x] 线上地址 <https://742389.xyz>（备用 <https://substracker.szn624334.workers.dev>）；Worker `substracker` + D1 `substracker-db`（APAC）+ 每小时 Cron
- [x] 自定义域名与边缘：清理冲突 CNAME、Worker 自定义域名记录与证书、Always Use HTTPS（HTTP 301 → HTTPS）；CSP/HSTS/CORP 等由 Worker 发送
- [x] 真实浏览器端到端冒烟：管理员初始化与登录、新建并续订测试订阅、ntfy 测试通知实际送达、JSON 备份导出；生产 Cron 触发已注册（`0 * * * *`），并通过临时提前触发验证了 `scheduled → D1 → ntfy` 的失败重试与成功去重（已恢复原计划，首个自然整点运行待观察；详见 [上线验证记录](docs/deployment.md#上线验证记录)）
- [x] 验证后清理测试订阅、测试渠道、测试备份文件与测试日志（最终 D1：订阅/付款/渠道/日志为 0，设置保留）；管理员凭据仅由维护者本地保管（`.wrangler/` 已忽略），首次登录后建议改密
- [ ] 配置 GitHub Actions 部署 Secrets（`CLOUDFLARE_API_TOKEN` 含 Workers Routes:Edit / Zone:Read、`CLOUDFLARE_ACCOUNT_ID`、`D1_DATABASE_ID`）并演练一次 `Deploy (manual)`；当前生产为本地 OAuth + `wrangler deploy` 手动部署
- [ ] 可选加固：Minimum TLS Version 提到 1.2、Cloudflare Access / WAF、为 `www.742389.xyz` 增加跳转入口

## Now：v4.0.x — 质量底座与持续加固

目标：4.0.0 已完成两轮独立审计与独立复核；接下来把"能跑"提升为"可持续维护"，并继续处理审计中确认的中长期风险。

### 安全加固

- [ ] 收紧 CSP：用 nonce/hash 去掉 `style-src 'unsafe-inline'`，评估 CSP 报告（report-only → enforce）与 Cloudflare 侧追加策略
- [ ] SSRF 纵深：连接层 IP 固定，或提供"仅允许固定可信主机/网段"的严格模式；评估 DoH 与运行时解析器差异
- [ ] 分布式限流：评估 Durable Objects / Cloudflare Rate Limiting / D1 计数，替换 isolate 内内存计数（保留本地降级），覆盖 login / setup / notify
- [ ] 登录保护增强：失败退避、可选 Turnstile、按账号/组合维度限流；评估一次性 setup token 或强制 bootstrap，进一步降低首次初始化被抢占的风险
- [ ] 依赖升级：升级 `wrangler` 4 / `vitest` 等以消除 dev-only 公告（`sharp`、`ws`、`zod`、`tinypool` 等传递依赖）；评估 overrides、Dependabot/Renovate 与升级回归
- [ ] 为安全边界补充威胁模型短文（信任边界、攻击面、已知残余风险）
- [ ] 调度器查询批量化：合并去重查询/投递日志/去重写入，降低 D1 查询数，让 Workers Free 套餐在更多触发提醒下仍留有余量（当前约 12–15 条单渠道触发提醒接近 50 次查询上限，已在部署文档说明）
- [ ] 恢复与导入的进一步防误操作：备份摘要/校验和、可选加密备份（需先设计密钥管理）

### 质量与工程

- [x] 接入 Kubai Icons 线性动态图标并统一明暗主题与无障碍动效体验
- [x] 统一控制台和邮件的到期状态，增加明暗主题与七天边界回归，空列表替换前单独确认。
- [x] 浏览器偏好与移动端打磨：主题跟随 `prefers-color-scheme`（含运行中切换）、默认简体中文、移动端安全区/触摸目标/渠道卡片/图表优化
- [x] 通知渠道体验：密钥字段防浏览器密码自动填充、Resend 缺失 User-Agent/邮箱校验修复、简约 HTML 邮件模板（含纯文本回退、三条示例订阅测试预览）
- [ ] 接入 ESLint + Prettier（或 Biome）并纳入 CI；先自动格式化基线，避免与新功能混在一起
- [ ] Vitest 覆盖率基线与阈值（核心 `src/domain/`、`src/worker/` 优先）
- [ ] 可访问性审计与修复：键盘全流程、焦点顺序、对比度、`axe` 自动检查（本轮已修次要文字对比度、开关可访问名称、自定义确认框背景 inert、tooltip 缩放溢出；仍需自动化 axe 与全流程复核）
- [ ] 跨浏览器 E2E：Chromium 之外补 Firefox / WebKit（至少冒烟关键流程）
- [ ] 视觉回归（可选）：为关键页面 × 明暗主题 × EN/中文建立截图基线，先处理字体渲染噪声再决定是否进 CI
- [ ] 测试基线数字（文件/用例数）变更时自动同步文档与 badge
- [ ] 持续打磨：Analytics 小屏标签、CSP 收紧、开发体验、离线/错误提示与更多设备尺寸回归等小问题

### i18n

- [ ] 检查脚本：缺失 key、未使用 key、硬编码用户可见文案（`zh` 必须覆盖 `en` 已由类型保证）
- [ ] 复数/相对时间/长文本溢出检查（中英文长度差异）
- [ ] 语言包目录与贡献说明（为社区新增语言留出路径，不预先承诺具体语言）

## Next：v4.1+ — 体验与可运维性

目标：降低上手与迁移成本，补齐"长期自托管"的运维能力。

### 产品

- [ ] 通用导入：CSV / 表格导入，缓解 v3 升级与批量迁移痛点
- [ ] 订阅批量操作（多选暂停/续订/删除）与更顺手的筛选/排序
- [ ] 提醒免打扰时段与"稍后提醒"（snooze），保持当前双轨语义可解释
- [ ] 更多币种/手动汇率覆盖与历史汇率（评估数据源与缓存策略）
- [ ] 备份体验：本地定时导出提示、备份文件校验摘要、可选加密备份（需先设计密钥管理）
- [ ] 渠道模板与更多常见 Webhook 预设（保持 11 个官方渠道的测试覆盖）

### 安全

- [ ] 2FA：TOTP 或 WebAuthn（含恢复码流程；注意单管理员场景的锁定风险）
- [ ] 登录审计与异常提示（最近登录、失败次数）
- [ ] 可选"渠道密钥加密存储"（评估 Worker 侧密钥管理与迁移复杂度）
- [ ] CSRF Token 作为 Origin + Content-Type 之外的纵深（兼容现有脚本/第三方客户端）

### 可观测性与运维

- [ ] 结构化日志 + 可选 Sentry/Logpush 接入钩子（默认不启用，不引入强制外部依赖）
- [ ] 调度失败/连续失败告警（可复用通知渠道或独立 webhook）
- [ ] 健康检查扩展（数据库可用性、最近调度状态）与状态页示例
- [ ] 保留策略可配置（日志/运行记录天数与条数）
- [ ] 部署模板：Cloudflare "Deploy to Cloudflare" / 一键脚本；保持手动 `wrangler deploy` 与 GitHub Actions 两条路径可用

## Later / 探索（💡）

以下方向价值明确但改动大，需要先讨论设计与安全影响：

- [ ] 💡 多用户与 RBAC（管理员/只读/成员）、每用户数据隔离与审计日志
- [ ] 💡 共享工作区与订阅分摊（家庭/小团队场景）
- [ ] 💡 更完整的记账能力（发票、税务、预算）——除非有清晰边界，否则不扩张
- [ ] 💡 原生移动应用 / PWA 离线能力（当前移动 Web 已可用）
- [ ] 💡 其他通知渠道与插件式适配器（需同时满足 SSRF、脱敏、测试与文档要求）

### 明确的非目标

- 不做多租户 SaaS 托管服务；本项目面向自托管个人/小团队。
- 不重新引入运行时外部 UI 依赖/CDN，不把单 Worker 拆成需要额外数据库/队列的架构。
- 不提供 v3 KV 数据的一键自动迁移（可在文档指导下重建或按 v4 备份格式导入）。
- 不在未修复漏洞公开披露前讨论利用细节（见 [贡献指南](docs/contributing.md)）。

## 如何提议

1. **先开 Issue 讨论**：用 [Feature request 模板](https://github.com/tortrixx/ST/issues/new?template=feature_request.md) 说明问题、使用场景与期望行为；涉及安全的问题不要公开提 Issue，按 [SECURITY.md](SECURITY.md) 私下报告。
2. **小步 PR**：从 [贡献指南](docs/contributing.md) 开始；一个 PR 只做一件事，带测试与文档更新。
3. **优先级参考**：安全与数据正确性 > 现有功能缺陷 > 低门槛体验改进 > 新功能 > 大规模重构。
4. **维护者会定期对账**：把已完成项移到 [CHANGELOG.md](CHANGELOG.md)，把新想法补进本文件；完成项保留勾选记录而不是删除。

## 相关文档

- [CHANGELOG.md](CHANGELOG.md) — 已发布变更与 `[Unreleased]`
- [SECURITY.md](SECURITY.md) — 漏洞报告与披露约定
- [docs/lessons-learned.md](docs/lessons-learned.md) — 已踩过的坑与防复发清单
- [docs/contributing.md](docs/contributing.md) — 开发、测试与 PR 约定
- [docs/deployment.md](docs/deployment.md#安全加固与已知限制) — 当前安全边界与加固建议
- [docs/architecture.md](docs/architecture.md) — 架构与数据模型
