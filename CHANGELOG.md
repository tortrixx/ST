# Changelog

本文件记录 SubsTracker 的重要变更。格式遵循 [Keep a Changelog 1.1.0](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)；在标准分类外增加 Docs / CI / Tests 等小节，并用“第二轮独立审计”小节归组审计修复。

- 版本号以 `package.json` 与 Git tag 为准；`4.0.0` 是相对上游 [`wangwangit/SubsTracker`](https://github.com/wangwangit/SubsTracker) v3 的**不兼容重写**，数据与 API 均不向后兼容。
- 每个已发布版本按 `Added` / `Changed` / `Fixed` / `Security` / `Docs` / `CI` / `Removed`（以及 `Tests`）分类（无变更的类别可省略）；`[Unreleased]` 始终保留给下一个发布前的修复。
- 本文件的 4.0.0 条目由 PR [#1](https://github.com/tortrixx/ST/pull/1) 引入，包含内部审计、pre-PR 复核、两轮独立审计（按 P0/P1/P2 定级，无 P0）与安全加固（CSP/响应头、请求上限与初始化限流、CI 依赖审计与 Actions SHA 固定等）的全部修复。

## [Unreleased]

### Added

- **生产部署配置**：`wrangler.toml` 增加自定义域名 `742389.xyz`（`custom_domain = true`）与 `workers_dev = true`；线上实例 <https://742389.xyz>（备用 <https://substracker.szn624334.workers.dev>），Worker `substracker` + D1 `substracker-db`（APAC）+ 每小时 Cron。
- 部署文档新增「本仓库线上实例」「自定义域名与 workers.dev」「上线验证记录」；补充 Edge 配置（Always Use HTTPS、Web Analytics 自动注入与 CSP 冲突）以及 `Workers Routes:Edit` / `Zone:Read` Token 权限说明。
- `docs/lessons-learned.md` 新增首次部署 Cloudflare Worker 的踩坑记录与部署检查清单。

### Changed

- **极简几何品牌徽标（BrandMark + Favicon）**：设计并替换纯文字 `"ST"` 徽标，新增极简循环轨迹与追踪圆点几何标志 [BrandMark.tsx](src/client/components/BrandMark.tsx) 与同步配色的 [public/favicon.svg](public/favicon.svg)，覆盖顶栏、登录/初始化卡片、错误边界与浏览器标签图标（自适应明暗与 `prefers-reduced-motion`），并重新生成全部 7 张控制台预览截图。
- **活动日志重设计与全站交互打磨**：发送记录精简为 4 列（工作区时区时间、目标与可读提醒规则、渠道图标与名称、状态与详情），存在失败记录时自动出现"仅失败"筛选；定时任务精简列数，保留最新运行可见并自动折叠连续 ≥2 次无触发的例行检查（支持一键展开/收起，且隐藏 Tab 不再撑高空态卡片高度）。同步补全设置页初始加载失败重试与竞态保护、总览列表与分析页初始加载骨架屏、以及付款记录按工作区时区格式化；新增 `tests/client/logs.test.ts` 与 E2E 用例 K（当前基线 Vitest 17 文件 / 160 项，Playwright 14 项）。
- 接入 [Kubai Icons](https://icons.kubai.design/)（`kubai-icons-react`，MIT）线性动态图标，覆盖顶栏/移动端导航、命令搜索、退出、刷新、新建订阅、备份导入导出、弹窗关闭、日期选择器、渠道密钥显隐及活动日志双色空状态；按调用方单图标拆包并把 `LogsPage` 纳入按需加载（保持首包 `<500 kB`），同步 `--kl-bg` 明暗背景混合、`prefers-reduced-motion` 降级、E2E 动效/对比度回归与全部 7 张控制台预览截图。
- 明暗主题改用黑白灰，保留到期和反馈状态色。总览、详情与邮件共用七天边界，现金流增加虚线标识。分析、设置和订阅弹窗按需加载，移除仅两处使用的图标依赖。
- 空订阅备份替换需单独勾选，换文件或模式即失效。修复详情失败后沿用旧草稿、多行同时续订时提前解锁、跨日快速续订丢失编辑、退出后过时响应回写及年初至今月均计算问题。汇率响应按字节限流，异常数据回退缓存。
- 增加到期分界、现金流、弹窗重试、恢复确认、汇率和邮件回归。当前 Vitest 156 项，Playwright 13 项。

- **亮暗主题改为跟随浏览器**：按 `prefers-color-scheme` 自动选择并监听运行中的变化（无需刷新）；移除顶栏 / 登录页的主题按钮、命令菜单的切主题入口及 `substracker_theme` 手动持久化，`theme-init.js` 在首屏前按媒体查询设置 `data-theme` 并清理旧 key；`theme-color` 按配色方案提供两套 meta。
- **语言默认简体中文**：首次访问不再读取 `navigator.languages`（即使浏览器是 `en-US` 也显示中文）；显式 `EN / 中文` 切换仍写入 `substracker_locale`，`<html lang>`、标题、日期与图表语言同步更新。
- **移动端 UI 打磨**：`viewport-fit=cover` + 安全区留白覆盖顶栏、底部导航和全屏弹窗；≤720px 的按钮/输入/选择器/日期触发器放大到 40–44px，输入字号 16px 以免 iOS 自动缩放；通知渠道卡片操作区换行、图表高度收敛、表格卡片操作按钮 40px、底部导航增加当前项指示线；顶栏移除主题按钮后 ≤640px 控件更宽松。
- **Resend 邮件模板重做（纯白单栏）**：采用 `640px` 纯白单栏编辑布局（无灰底外壳与圆角边框卡片，支持 Outlook MSO 96 DPI 兼容与隐藏摘要防重复折叠）；包含 `SubsTracker · 订阅管理` 眉标、标题、导语与顶部细线、状态胶囊（`已过期 N 天` / `今天到期` / `N 天后到期`）、并排展示到期日期和金额，随后列出明细（农历日期、续订策略、分类、备注）与纯文本回退；`/api/notify` 非结构化消息按普通段落渲染；页脚在 Cron、`/:id/test-notify`、Resend 渠道测试与 `/api/notify` 全链路统一展示 `发送时间` 与 `当前时区`（含 `UTC+0`/DST 格式化及无效值回退）；渠道测试发送「已过期 2 天 / 今天到期 / 3 天后到期」三条示例订阅预览。内联样式改用单引号字体栈（防止截断 `style` 属性），并保持 5 字符 HTML 转义与 `Object.hasOwn` 安全查表。
- **Resend 邮件移动端可读性**：`@media only screen and (max-width:680px)` 下将 `640px` 容器切换为 `width:100%` 并收紧内边距为 `24px 20px`，同步适配标题（`22px`）、订阅名（`17px`）、明细标签（`78px` / `13.5px`）、明细值（`15px`）、导语（`15px`）、正文段落（`15.5px`）与页脚（`12.5px`），配合 `word-break:break-word;overflow-wrap:anywhere` 防止窄屏横向溢出。
- 2026-12-14 首次生产部署：浏览器 OAuth 登录 → 远程 D1 迁移 → 构建 → `wrangler deploy`；部署后立即用 `BOOTSTRAP_ADMIN_PASSWORD` 完成管理员初始化并删除该 secret，管理员凭据不入仓库。
- 删除 `742389.xyz` 原有冲突 CNAME（指向 `lady.ns.cloudflare.com`，导致 Error 1000），由 Worker 自定义域名记录接管；Zone 开启 Always Use HTTPS，并关闭 Cloudflare Web Analytics 自动注入，避免与 `script-src 'self'` CSP 冲突。
- 生产 Cron 链路验证：临时将 `0 * * * *` 提前为每分钟触发后恢复（传播期间共 12 次运行）；实测 ntfy 超时/429 重试、第 4 次成功后的去重与真实送达，随后清理测试订阅、渠道、日志与测试备份；首个自然整点运行待 2026-12-15 00:00 CST 观察。

### Fixed

- **通知渠道 API key 被浏览器自动填充**：渠道弹窗表单设 `autocomplete="off"`，密钥输入改为文本输入 + CSS 文本掩码（加显示/隐藏按钮），不再使用 `type=password`，并带专用 `name` 与 1Password/LastPass/Bitwarden 忽略提示（旧浏览器才回退到 password + new-password）；邮箱/文本字段也加忽略提示。浏览器不再把站点登录用户名/密码填入 `fromEmail`、API key 或 URL 密钥字段。Resend 的 `fromEmail`/`toEmail` 改为 email 输入并新增字段提示。
- **Resend 发信失败**：`/emails` 请求补上 Resend API 必填的 `User-Agent` 头（Cloudflare Workers 的 `fetch` 不自动添加，会被拒绝为 403 / 1010）；同时补上 `html` 模板载荷和 `text` 回退，启用保存和发送测试时校验 `fromEmail`/`toEmail` 语法必须是合法邮箱（空值可保存为草稿；关闭状态与旧备份保留原值以便停用/修复，避免历史数据把整批恢复卡死），拒绝被自动填充成 `admin` 这类用户名。
- **已保存密钥的显示/隐藏按钮看似无效**：API 只返回掩码 `********`（不是可逆密文），旧实现把它回填到输入框并允许切换，显示前后都是星号。现在已保存密钥输入框为空，以「已保存，输入新值以替换」占位和「已保存」徽标说明状态，不再显示无效的切换按钮；用户输入新值后才出现显示/隐藏，并用 CSS 掩码真正切换（E2E 断言计算样式 `-webkit-text-security` 在 `disc` / `none` 间变化）。
- **清除已存密钥后的测试**：渠道「发送测试」现在也传 `clearSecrets`，不再拿旧密钥测试；测试进行中锁定表单并禁用保存/关闭（`Ctrl/⌘+Enter` 也不能绕过），编辑字段或切换开关会清除旧错误；Resend 的域名未验证 / 只能发给账号邮箱 / 缺必填项 / API key 无效等失败给出可操作的中文提示。
- **新建订阅分类下拉导致弹窗滚动区抖动/变形**：Combobox 的 WebGL 布帘动画 canvas 会超出 `.st-modal__body` 约 20px（591 → 611），动画期间出现额外滚动条和布局位移。现在 Combobox 与 Select 都改用与日历一致的 140ms CSS 淡入/上移过渡，不再创建 WebGL 上下文或设置 `data-cloth`；E2E 轮询断言展开时 `scrollHeight` 不增长、无 cloth 状态，覆盖分类、货币等所有下拉。
- **「高级日程、备注与历史」再次因 WebGL 布帘而卡顿/变形（同类根因全量复查）**：手风琴的 `ClothDrop` canvas 向右溢出 56px（手机 64px）、向下溢出 308–831px，逐帧写 `body.height` 再读 `stage.getBoundingClientRect()`，使滚动容器的 `scrollHeight` 三段跳变。现手风琴改为 180ms CSS `grid-template-rows: 0fr → 1fr` 展开（无 canvas、无 WebGL、无 `data-cloth`），E2E 逐帧断言 scrollWidth 从不增加且 `scrollHeight` 只等于内容加 padding。同轮排查并修复：关闭的 DatePicker 不可见 `cal__body` 仍贡献 217px 幽灵滚动区；设置页「全部替换」确认 Dialog 在「先选替换模式、再选文件」时因异步纹理抢焦点而丢失焦点/Escape 失效；移动端日志页 Tabs 把表格撑出卡片并裁掉右侧列。Dialog / CommandMenu / Tabs / Toast 也一并跳过 WebGL（`cssTransition: true`），避免下一个同类残留；Dialog 改为 CSS 垂直居中、Escape 挂到 `document`，Tabs 补 `min-width: 0`，模态滚动区补 `overflow-x: hidden` 与 `scrollbar-gutter: stable`；订阅表单弹窗按最高允许高度的居中点固定顶边，展开手风琴时整框不再上跳 35px。第二轮 AGY 复审又实测出修复引入的 `ClothDrop.pop()`/`slide()` 快速重开竞态：无 WebGL 路径在 140ms 退场动画结束前重开 CommandMenu 或确认 Dialog 会被旧 rAF 隐藏；现先把 `token++`、取消 `uraf`/清 `fadeT` 与重置内联样式放到早退之前，并补快速重开断言。另修复闭合态 Accordion 因 `.acc__inner` 纵向 padding 让 `0fr` 轨道停在 23px 的不可见留白，闭合后 item 高度回到 38px 触发按钮本身。

### Docs

- **DeepSeek + AGY 双模型协作机制**：新增根 [AGENTS.md](AGENTS.md) 与 [docs/agy-review.md](docs/agy-review.md)，约定在关键功能、复杂重构、安全敏感改动和最终交付前，由主 Agent 通过本地只读 `agy -p` 发起独立审查；明确原始需求/审查范围输入、finding 格式、1–3 轮核实修复与复审闭环及质量门禁，并在贡献指南与 PR 模板中接入审查记录。
- **README 重构为产品首页**：精简为项目头部、产品预览、核心特性、Cloudflare 快速部署、本地开发和文档入口；徽章仅保留 CI、Release、License、Cloudflare；长表格、架构图、安全清单、快捷键与测试指标归口到 docs（README 不再记录测试数量）。
- README 增加线上实例入口、自定义域名部署前置与初始化提醒；ROADMAP 新增生产实例状态；部署 workflow 的 Token 权限注释与校验提示同步更新。
- 对齐主题跟随浏览器、默认中文与移动端优化的说明：更新 README、`docs/guide.md`、`docs/architecture.md`、`docs/development.md`、`docs/lessons-learned.md` 与 PR 模板检查项；以浅色主题重新生成 `docs/assets/` 的 6 张产品预览截图（`overview-zh.png`、`new-subscription.png`、`analytics.png`、`settings-channels.png`、`mobile-zh.png`、`overview-en.png`）并更新 README 截图描述。
- 更新渠道与邮件文档：对齐 `docs/guide.md` 与 `docs/api.md` 中的 Resend 域名/邮箱校验、`User-Agent`、Craft 风格纯白模板与 `<=680px` 响应式排版、测试示例状态文案（`已过期 / 今天到期 / 3 天后到期`）及 `/api/notify` 时区元数据说明，并重新生成桌面端与手机端邮件预览截图（`docs/assets/email-preview.png`、`docs/assets/email-mobile.png`）。

### Tests

- 新增 `tests/client/i18n.test.ts`（4 个用例）：默认简体中文（即使浏览器为英文）、存储偏好、非法值回退、显式切换持久化。
- 新增 `tests/worker/resend-email.test.ts`（24 个用例）：HTML/纯文本模板与 5 字符转义、单引号字体栈、隐藏摘要去重、时区偏移格式化（含 `UTC+0` / DST 与无效值回退）、农历行序与异常/越界农历日期回退、`fromName` 反斜杠与双引号转义、状态胶囊/示例邮件、Resend 请求头（含 User-Agent）与载荷、失败提示本地化、旧 metadata 兼容、分类/策略 `Object.prototype` 防护、邮箱校验（启用 PUT / 测试）以及 `runScheduler` / `test-notify` / `/api/notify` 端到端投递；当前 Vitest 基线 15 个文件 / 144 个用例。
- Playwright（当前 10 个用例，A–J）：上下文使用 `locale: 'en-US'` 与 `colorScheme: 'dark'`，覆盖默认中文、`prefers-color-scheme` 明暗两态与运行中即时切换、旧 `substracker_theme` 清理、手动主题入口移除；移动端断言 40px 触摸目标、堆叠渠道卡片与 320px 无横向溢出；I 用例覆盖密钥字段的自动填充 opt-out 属性、`clearSecrets` 随测试发送与保存/清理流程；B 用例新增分类/货币下拉打开过程无滚动高度增长、无 `data-cloth` 的断言；J 用例逐帧验证手风琴无横向溢出/无 cloth、无 DatePicker 幽灵高度，覆盖新建与编辑、设置确认 Dialog 的焦点/Escape/居中，以及 390px 下非空日志表格的内部滚动与 Tabs 无 cloth；G 补充手机宽度手风琴断言，D 补充命令菜单无 cloth 与同 tick 关→开断言；J 还校验确认 Dialog 40ms 内 Escape→Enter 快速重开仍可见且焦点在取消按钮、收起态手风琴高度=触发按钮、Toast 无 cloth 且能销毁。

## [4.0.0] - 2026-12-14

> 发布标签：`v4.0.0` · 合并提交：`cc766fd`（PR [#1](https://github.com/tortrixx/ST/pull/1)）

首个 v4 版本：基于上游 `wangwangit/SubsTracker` v3 的定位与思路独立重写，保留"订阅追踪 + 多渠道到期提醒"，替换为 React SPA + Hono Worker + Cloudflare D1 的单 Worker 架构。

### Added

- **全新架构**：React 19 + Vite 6 + TypeScript 前端；Hono 4 on Cloudflare Workers（静态资源 + `/api/*` + 每小时 Cron `0 * * * *`）；Cloudflare D1 8 张表（`app_settings`、`subscriptions`、`payment_records`、`notification_channels`、`reminder_dedupe`、`delivery_logs`、`scheduler_runs`、`exchange_rates_cache`）。
- **订阅与续订**：3 种状态 × 3 种续订策略（手动续订 / 自动顺延 / 按实付日重置）；每周、每月、每季、每年与自定义 1–1000 天/月/年；付款流水与“首次/手动/自动”来源；行内一键续订。
- **日历与农历**：公历日期（`YYYY-MM-DD`）与时区语义分离；月末锚定（`endOfMonth`）；内置 1900–2100 农历（含闰月、大小月钳制）；日期范围校验 1900–2100。
- **双轨提醒**：到期前偏移提醒（0–365 天、最多 10 个、默认 `[7,3,1,0]`，摘要窗口 `localHour >= digestHour`）；逾期重复提醒（1–168 小时，按小时桶，`overdueRepeatHours` 默认关闭，需在订阅中显式开启）；逐订阅错误隔离；提醒去重键仅在至少一个渠道成功时写入。
- **11 个通知渠道**：Telegram、Bark、NotifyX、Webhook、企业微信、Resend、Gotify、ServerChan、PushPlus、ntfy、WPush；渠道测试、密钥只写/掩码、`redactSecrets` 响应脱敏、Webhook 模板。
- **分析与统计**：MRR / ARR、本月/本年实付、未来 7/30 天现金流、分类 MRR/ARR；11 种币种，汇率 24h 缓存并标注 `live` / `cache` / `fallback`。
- **界面与交互**：FabricKit 黑白双主题；订阅与渠道配置改为居中弹窗（手机端全屏）；图标 + 文字顶栏导航；`⌘K` 命令菜单；快捷键 `G` + `O/A/L/S`、`N`、`⌘/Ctrl+Enter`；活动日志与调度运行记录；错误边界与 Toast。
- **完整 EN / 中文 i18n**：按领域拆分的类型化消息字典（`src/client/i18n/messages/`），`zh` 必须覆盖 `en`；语言跟随浏览器并持久化（4.0.x 起改为默认中文，见 [Unreleased](#unreleased)）；日期、金额、分类、图表、日期选择器、渠道名与 `<html lang>` 同步切换。
- **移动端**：≤920px 底部导航；≤720px 表格堆叠为卡片、弹窗全屏、KPI 两列、图表单列。
- **备份与恢复**：`version: 4` JSON 备份（合并 / 替换）；默认不含渠道密钥，可选包含；恢复前整批校验；空备份替换需显式 `allowEmpty: true`。
- **第三方通知 API**：`POST /api/notify` + Bearer 令牌（明文只显示一次，D1 只存 SHA-256），可指定 `channelIds`。
- **文档与素材**：README、`docs/{guide,development,architecture,api,deployment,contributing}.md`、`CHANGELOG.md`、`ROADMAP.md`、`docs/lessons-learned.md`、6 张界面截图（`docs/assets/`）、`LICENSE`（MIT + 上游署名）、`.dev.vars.example`、PR/Issue 模板。
- **测试与工程化**：Vitest 13 个文件 / 116 个用例（领域、Worker + 内存 D1、验收与安全回归）；Playwright 8 个真实浏览器 E2E（A–H）；`npm run typecheck` 覆盖前端、Worker 与 E2E；`npm run audit:prod` 生产依赖审计（当前 0 漏洞）纳入 CI。

### Changed

- 以 **D1 关系表** 取代 v3 的 Cloudflare KV 拼接表；接口统一迁移到 `/api/*`，前端由服务端 HTML 模板改为 SPA。
- 计费与统计口径明确化：账单日为公历日历日期；实付按设置时区归属年月；自动续订以唯一索引幂等；MRR/ARR 按周期归一化。
- 提醒窗口语义明确：偏移提醒在 `localHour >= digestHour` 后的首次 Cron 发送，当天可补发并由去重键防重；逾期重复不受摘要时间限制。
- 续订与自动推进改为乐观并发（CAS）语义；恢复自动顺延会重锚到未来周期且不补记暂停期间流水。
- 登录/初始化/通知限流为 isolate 内滑动窗口（登录 60 次 / 5 分钟 / IP，初始化 20 次 / 5 分钟 / IP，`/api/notify` 120 次 / 分钟 / IP），定位为尽力而为的减速带。
- README 与文档改为“简洁、可扫描、以代码为准”的结构，去掉大段设计文档式叙述。
- E2E 与本地开发隔离：E2E 固定使用 `127.0.0.1:8788` 与 `.wrangler/e2e-<port>` 独立 D1，不再复用 5173/8787 或 `.wrangler/state`。

### Fixed

- **后端（审计与复核修复）**：
  - 调度器逐订阅 try/catch 隔离：单条坏数据（如越界农历 `auto_advance`）只跳过该订阅，不再让整轮 Cron 失败。
  - 续订/自动推进改为 CAS 条件更新，并与付款流水写入合并为单个 D1 batch（条件 `INSERT ... SELECT ... WHERE EXISTS`），失败时账单日不会“推进但没流水”；手动续订冲突返回 409 `CONFLICT`。
  - 暂停/恢复自动顺延不再补记“幽灵”自动付款；重锚日期越界返回 400。
  - 提醒重试与 DST 跳小时：摘要窗口内后续 Cron 可补发（`digestHour=23` 时当天仅一轮）；逾期小时桶与去重键按规则隔离。
  - 续订 `paidAt` 记为实付日当地中午，正确计入历史年月；拒绝晚于今天的实付日；自动补记流水按周期起日归属。
  - 交付日志与调度运行改为 `(created_at, id)` 复合游标分页，同一时间戳不再漏/重。
  - 农历闰月按真实月序推进、按年保持月号；`1900–2100` 边界校验补齐；月末钳制与 2/29 处理修正。
  - 恢复校验补齐：币种、金额有限非负、ISO 时间戳、付款引用、`allowEmpty` 严格布尔；非法 `settings` 直接拒绝而非静默回退；订阅备注上限统一为 2000（创建/编辑/恢复一致；付款备注仍 ≤500）。
  - 初始化修复：`setup_completed` 与凭据写入原子化，可修复只有 `admin_password_hash` 的孤儿状态；并发 setup 仅一个成功；已初始化时先做状态检查并返回 409（不再白算 PBKDF2），setup 路径按 20 次 / 5 分钟 / IP 限流；请求体声明超过 10 MB 时在解析前返回 413 `PAYLOAD_TOO_LARGE`。
  - 登出仅对已认证请求轮换 `jwt_secret`（吊销所有会话），未认证调用为空操作；畸形 Cookie 返回 401 而非 500。
  - 写请求校验：`Origin` 同源 + JSON `Content-Type`；拒绝 `null`/数组/标量请求体；严格布尔与枚举校验；未知异常统一 500 通用文案。
  - SSRF 重定向修复：跨源重定向不转发凭据/自定义头；仅 POST 的 301/302 改为 GET（PUT 保留方法与请求体）；DoH 部分失败改为 fail-closed、整体故障保持 fail-open。
- **前端（UI 复核修复）**：
  - 修复 `.fui` 包装层特异性覆盖组件样式的问题（`solid`/状态徽章不可见），改用 `:where()` 零特异性默认值。
  - 日期选择器快捷项按天数作 key，切换语言后仍保留事件监听；`Escape`/焦点/方向键行为修正。
  - 弹窗异步内容加载完成时不再抢占用户已聚焦的控件（修复 E2E 偶发失败）；关闭后焦点仍恢复到触发元素。
  - 按住删除改为基于墙钟时间并保证定时器兜底，低帧率/无头浏览器下不再超时或需要更长按住。
  - 401 集中登出仅对 `UNAUTHORIZED` 生效（当前密码错误保持登录并内联报错）；AuthGate 使用 `noValidate` 走本地化校验；内联错误在渲染时解析，切换语言即时重译。
  - 命令面板在任意弹窗/确认框打开时不再叠加；空工作区的"清除筛选"等空态操作可用；分页 `aria-label` 跟随语言。
  - 分析页在小屏（≤640px）限制分类柱数量，避免标签重叠；现金流 7/30 天范围与坐标轴标签修正。
  - 新增错误码 `PAYLOAD_TOO_LARGE` 的中英文映射与常见校验模式（`message`/`title`/`channelIds` 上限）中文提示。
  - 顶栏导航、居中弹窗、手机端底部导航/卡片列表与 `⌘K` 入口重做；补充 favicon、meta、错误边界、跳过导航链接。
- **CI / 工具链**：
  - 固定 CI runner 为 `ubuntu-24.04`（Playwright 1.57 在 `ubuntu-26.04` 上无对应 Chromium 构建）。
  - E2E 启动脚本先探测端口再清库，防止并发运行互相覆盖 D1；按端口隔离持久化目录。
  - `tsconfig.e2e.json` 将 `e2e/` 与 `playwright.config.ts` 纳入类型检查。
  - 部署工作流在安装/构建前校验必需 Secrets 与 `D1_DATABASE_ID` 的 UUID 格式，拒绝覆盖已存在的非占位 `database_id`。

### Security

- 密码使用 PBKDF2-SHA256（100,000 次迭代、16 字节盐）；会话为 24h HS256 JWT Cookie（`HttpOnly; SameSite=Lax; Path=/`，HTTPS 下加 `Secure`，不信任 `X-Forwarded-Proto`）。
- 单管理员原子初始化（单 D1 batch + `INSERT OR IGNORE`）；登出/改密轮换 `jwt_secret` 吊销全部会话；`BOOTSTRAP_ADMIN_PASSWORD` 仅在初始化完成前生效。
- CSRF 防护（同源 `Origin` + JSON `Content-Type`）、不开放 CORS；请求体/枚举/布尔/范围严格校验；通用 500 不泄露 SQL/堆栈。
- SSRF 防护：协议限制、内嵌凭据/本地主机名拦截、IPv4 混淆与保留段、IPv6 转换/隧道地址拦截、Cloudflare DoH A/AAAA 解析、手动逐跳重定向 ≤3 跳、10s 超时、响应体读取上限 16KB；保存/测试/恢复/发送全链路校验。
- 密钥处理：渠道密钥只写、API 掩码返回、`clearSecrets` 显式清除；响应摘录与错误经 `redactSecrets`（显式密钥及其 URL 编码/JSON 转义变体、URL 查询参数、`headersJson` 值、常见 token 模式）脱敏并截断到 240 字符。
- 第三方触发令牌明文只显示一次，D1 仅存 SHA-256 并使用常量时间比较；`/api/notify` 限制 `title` ≤200、`message` ≤4000、`channelIds` ≤32，避免出站放大。
- 安全响应头：SPA/静态资源带 CSP（`default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data:`、`font-src 'self' data:`、`connect-src 'self'`、`object-src 'none'`、`base-uri 'self'`、`form-action 'self'`、`frame-ancestors 'none'`）、`X-Frame-Options: DENY`、`Permissions-Policy`、`Cross-Origin-Resource-Policy: same-origin`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`，HTTPS 下加 `Strict-Transport-Security`；API 响应带 `X-Frame-Options`、`Permissions-Policy`、`Cache-Control: no-store` 与 `nosniff`/`no-referrer`。首屏主题脚本从 `index.html` 内联代码外置为 `public/theme-init.js`，使 `script-src 'self'` 无需放开内联脚本。
- 输入边界：JSON 请求体上限 10 MB（按 UTF-8 字节流式检查：声明 `Content-Length` 超限在解析前 413，分块/多字节请求超限同样 413）；写接口严格布尔/枚举/范围校验；恢复前整批校验。
- 限流：登录 60 次 / 5 分钟 / IP、初始化 20 次 / 5 分钟 / IP、`/api/notify` 120 次 / 分钟 / IP；均为 isolate 内内存计数（尽力而为的减速带，其余端点未限流）。
- 安全边界与残余风险（单管理员、无 2FA/RBAC、限流按 isolate、DNS 重绑定窗口、渠道密钥明文存储、CSP 的 `style-src` 仍含 `'unsafe-inline'`、未使用 CSRF Token、开发工具链 dev-only 公告等）在 [docs/deployment.md](docs/deployment.md#安全加固与已知限制) 与 [docs/architecture.md](docs/architecture.md#安全边界) 中如实说明，并附加固建议。

### 第二轮独立审计（按 P0/P1/P2 定级，无 P0）

> 两个只读 subagent 分头审查后端/基础设施与前端/UX；结论为无 P0、2 个 P1 与一批 P2，均已修复并补回归测试。

**Security**

- **Stored HTML injection 修复（P1）**：Overview 表格的 `data-id` 与空状态标题/副标题统一 HTML 转义；恢复备份时订阅/付款 ID 限定为字母、数字与 `_ . : -`（≤128），拒绝重复渠道 ID。即使旧数据或异常 API 返回含 `"><img ...>` 的 ID，也不会注入 DOM；E2E 通过拦截 API 注入恶意 ID 验证。
- **并发一致性（P1）**：`PATCH /api/subscriptions/:id` 以 `updated_at` 做 CAS，并发修改返回 409 `CONFLICT` 且不覆盖他人写入；续订/自动顺延在“同毫秒、同目标日期”重复提交时，失败方按本次唯一付款 ID 补偿删除可能误插入的流水，避免重复付款（新增确定性回归测试）。
- **恢复错误分类**：恢复校验失败（`BackupValidationError`/SSRF）仍返回 400；写入阶段 D1/内部异常改为记录 Worker 日志并返回通用 500 `INTERNAL_ERROR`，不再把 SQL/约束细节作为 400 回显。
- **Bootstrap 策略**：`BOOTSTRAP_ADMIN_PASSWORD` 必须 8–256 位、`BOOTSTRAP_ADMIN_USERNAME` ≤64，否则忽略并告警（不打印密钥），保留正常 setup 表单，避免弱口令绕过最低密码策略。
- **请求体字节预算**：`readJsonObject` 改为按 UTF-8 字节流式读取并在超过 10 MB 时中止、返回 413 `PAYLOAD_TOO_LARGE`（覆盖无 `Content-Length` 的分块请求与多字节字符；此前 18.9 MB 中文分块体可绕过 UTF-16 长度检查）。
- **脱敏增强**：Webhook URL 路径 token 段（如 `/hooks/<token>`、`/services/T…/B…/…`）与 `headersJson` 中 `Authorization: Bearer …` 的裸 token 纳入 `collectConfigSecrets`/`redactSecrets`，上游只回显裸 token/路径片段时也会被替换为 `[REDACTED]`（新增回归测试）。
- **出站与查询边界**：汇率请求改为 `redirect: "manual"`、5s 超时、响应 ≤256 KB、仅接受 3 字母币种代码；搜索 `q` 按 UTF-8 截断到 48 字节以适配 D1 `LIKE` 50 字节上限（避免生产 D1 500）；日志 `limit` 必须为 1–100 整数、`before` 游标 ≤512 字符。
- **稳定性/健壮性**：登录/初始化/通知限流与 setup 早返回 409 保持不变；D1 Free 查询预算（50 次/调用）与首次初始化先到先得风险在文档中明确说明，并列入 ROADMAP 的批量化/引导加固项。

**Fixed（前端与文档）**

- **前端（审计修复）**：
  - 备注上限统一为 2000 字符（创建/编辑/恢复一致），恢复的旧备份不再出现“能恢复但无法保存”的死角。
  - 开关控件补充可访问名称（月末固定、渠道启用、渠道布尔字段）；自定义备份替换确认框打开时背景节点设为 `inert`。
  - 中文界面渠道/测试通知失败改为本地化提示（配置无效、SSRF 拦截、超时、上游 HTTP 状态、网络错误），不再直接显示英文适配器文案或上游摘录；英文保留技术细节便于排查。
  - `Ctrl/⌘+Enter` 改为弹窗级提交：焦点在关闭按钮、取消/保存按钮或任意字段都能保存（订阅与渠道配置共享同一 Modal 逻辑；E2E 覆盖订阅弹窗从取消按钮提交的路径）。
  - 初始加载无法连接 Worker 时显示“无法连接服务 + 重试”页面并保留会话，不再误跳登录页；恢复连接后可直接重试。
  - 对比度修复：提高深/浅主题次要文字 token（深色 dim ≥4.7:1（含 raised-hi）、mid ≥6.1:1；浅色 dim ≥4.7:1、mid ≥5.8:1），修复浅色 12px 元信息 2.46:1 的 AA 不达标问题。
  - 关闭状态的 tooltip 淡出后 `display:none` 并清除旧坐标，同时监听 resize/scroll 主动隐藏，修复悬停后缩放窗口时旧坐标把页面撑宽（390px 下可出现横向滚动）的问题；E2E 断言 tooltip 先打开再关闭后缩放无横向溢出；导航快捷键提示改为语言中立的 `G → O/A/L/S`，非 macOS 显示 `Ctrl` 而非 `⌘`。
  - 订阅/渠道弹窗的暗色提示、错误态、焦点与滚动锁保持；补齐 E2E 对上述修复的断言。
- **文档**：README 重写并新增 CHANGELOG/ROADMAP/lessons-learned；同步更新 API/架构/部署/开发/指南/贡献文档中的上限、错误码、脱敏、限额、D1 查询预算与审计结果。

**Tests（新增回归覆盖）**

- 新增回归覆盖（文件/用例总数见上方 Added）：ID/重复渠道恢复拒绝、恢复内部错误 500、bootstrap 策略、长搜索/日志分页/分块与 CJK 请求体 413、同毫秒续订与自动顺延补偿、PATCH CAS、URL 路径/请求头裸 token 脱敏、2000 字符备注编辑；Playwright 8 个 E2E 新增断言：安全响应头、离线重试、`Ctrl+Enter` 从底部按钮提交、开关可访问名称、恶意 ID 转义、中文渠道错误本地化、tooltip 缩放后无横向溢出、`G → O` 提示。

### Docs

- 重写 [README.md](README.md)：定位、截图、功能表、本地/Cloudflare 快速开始、脚本、语言与快捷键、架构图与仓库地图、安全限制、文档索引、v3 升级、致谢与许可。
- 以 6 篇聚焦文档替换旧版设计稿：[使用指南](docs/guide.md)、[本地开发](docs/development.md)、[架构](docs/architecture.md)、[API 参考](docs/api.md)、[部署与运维](docs/deployment.md)、[贡献指南](docs/contributing.md)。
- 新增 [CHANGELOG.md](CHANGELOG.md)、[ROADMAP.md](ROADMAP.md)、[docs/lessons-learned.md](docs/lessons-learned.md)，并接入 README 与贡献指南的文档索引。
- 新增 `docs/assets/` 6 张界面截图、`CONTRIBUTING.md`、`LICENSE`（MIT + 上游署名）、`.dev.vars.example` 与 `.github/` PR/Issue 模板；文档中的测试数量、提醒/恢复/DoH 语义与 CI 配置随行为变更同步更新。

### CI

- `.github/workflows/ci.yml`：`pull_request` 与 push 到 `main`/`feat/**` 触发；`permissions: contents: read`；同分支并发取消；全部 GitHub Actions（`checkout`、`setup-node`、`cache`、`upload-artifact`）固定到 commit SHA；`quality` job 跑 `npm run audit:prod`（生产依赖 0 漏洞）、typecheck、单测、构建并上传 `dist/`；`e2e` job 缓存 Playwright、安装 Chromium、构建并跑 8 个浏览器用例（含 CSP/XFO 等安全头断言，本地 HTTP 下断言不发送 HSTS），失败时上传 HTML 报告与 trace/video/screenshot（保留 14 天）。
- `.github/workflows/deploy.yml`：仅手动 `workflow_dispatch`（不在 push/PR 触发），`environment: production`，校验 Secrets、注入 `D1_DATABASE_ID`、可选远端迁移、`wrangler deploy`；`checkout`/`setup-node` 与 `cloudflare/wrangler-action` 均固定到 commit SHA。
- 新增 `.nvmrc`（Node 22）、`engines.node >= 20`、E2E 相关 npm scripts，并忽略 Playwright 产物与本地密钥文件。

### Removed

- 移除 v3 的 Cloudflare KV 数据模型与兼容导入工具（无自动迁移路径；可在 v4 中按 `version: 4` 备份格式重新导入）。
- 移除 v3 的服务端 HTML 模板页面与旧版接口；v4 只提供 `/api/*` 与 SPA。
- 移除旧版右侧抽屉式订阅/渠道面板（替换为居中弹窗）与旧版密集设计文档 `docs/01–06`。
- 不再引入运行时外部 UI 依赖/CDN；表格、日历、图表、命令菜单等由本地 FabricUI 组件与原生 JS 引擎提供。

## 参考

- [PR #1：v4 重构、前端体验、i18n、后端安全与 CI/E2E](https://github.com/tortrixx/ST/pull/1)
- [上游项目 `wangwangit/SubsTracker`（v3，MIT）](https://github.com/wangwangit/SubsTracker)
- [README](README.md) · [ROADMAP](ROADMAP.md) · [经验教训](docs/lessons-learned.md) · [贡献指南](docs/contributing.md)
