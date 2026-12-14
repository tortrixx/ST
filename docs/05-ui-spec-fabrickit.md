# 05 — 极简黑白单色 UI 规范与 FabricKit 组件映射

> 本文档严格依据 [`https://fabrickit.org/docs`](https://fabrickit.org/docs)（以及注册表 `https://fabrickit.org/r/theme.json`）与工作区中实际安装的 [`src/components/fabricui/`](../src/components/fabricui/)、[`src/client/styles/tokens.css`](../src/client/styles/tokens.css) 与 [`src/client/App.tsx`](../src/client/App.tsx) 编写，确保所有组件名称、导出符号与主题令牌 100% 实证可查。

---

## 1. 极简黑白调视觉设计原则（R3）

1. **纯中性灰阶层次**：放弃彩色渐变、背景毛玻璃、拟物投影（`--fabric-shadow: none`），完全通过 Dark/Light 单色阶梯表面与 `1px` 极细边框（`--fabric-hairline` / `--fabric-edge`）构建信息层级。
2. **高对比单色操作焦点**：主动作按钮与选中项采用高反差反色（Light 模式下选中态 `#1e1e1e` 底白字 `#ffffff`；Dark 模式下 `#2a2a2a` 抬升或白底黑字高对比），确保低饱和环境下的快速扫视效率。
3. **语义色严格收敛**：仅在两类临界状态使用语义色——**逾期 / 危险操作**（`--fabric-danger`）与**启用 / 成功状态**（`--fabric-success`），其余所有分类、周期、普通徽章均保持单色灰阶。
4. **等宽数字对齐（`.tabular` / `.mono`）**：所有金额、MRR/ARR、汇率、剩余天数、日期与时间列强制启用 `font-variant-numeric: tabular-nums`。
5. **零 Tailwind CSS 依赖**：所有样式由 FabricKit 原生组件 CSS 与 `src/client/styles/tokens.css` 构成，Vite 构建打包为单一本地 CSS 产物（`dist/assets/index-*.css`，无任何外部 CDN 字体或样式引用）。

---

## 2. Dark / Light `--fabric-*` 主题令牌对照表

以下令牌提取自 `https://fabrickit.org/r/theme.json` 并落盘于 [`src/client/styles/tokens.css`](../src/client/styles/tokens.css)：

| 令牌变量 | Dark 模式（默认 `[data-theme="dark"]`） | Light 模式（`[data-theme="light"]`） | 用途说明 |
|---|---|---|---|
| `--fabric-page` | `#111111` | `#ffffff` | 页面画布底层背景 |
| `--fabric-surface` | `#191919` | `#ffffff` | KPI 卡片、主内容面板底色 |
| `--fabric-panel` | `#202020` | `#fbfbfb` | 次级面板、渠道卡片、密钥盒子 |
| `--fabric-raised` | `#2a2a2a` | `#f0f0f0` | 按钮、输入框、标签浅层抬升底色 |
| `--fabric-raised-hi` | `#343434` | `#e8e8e8` | Hover 态抬升底色 |
| `--fabric-text` | `#e0e0e0` | `#1e1e1e` | 主标题与正文文本 |
| `--fabric-text-mid` | `rgb(224 224 224 / 0.6)` | `rgb(30 30 30 / 0.55)` | 次级说明、副标题 |
| `--fabric-text-dim` | `rgb(224 224 224 / 0.38)` | `rgb(30 30 30 / 0.4)` | 表头、辅助提示、空状态文案 |
| `--fabric-line` | `#4a4a4a` | `#ededed` | 分隔线与表单轮廓 |
| `--fabric-hairline` | `rgb(255 255 255 / 0.06)` | `#ededed` | 顶栏底边与列表行间 1px 细线 |
| `--fabric-edge` | `inset 0 0 1.5px rgb(255 255 255 / 0.08)` | `inset 0 0 0 1px #ededed` | 卡片内描边替代投影 |
| `--fabric-selected` | `var(--fabric-raised)` (`#2a2a2a`) | `#1e1e1e` | 分段控件/导航激活底色 |
| `--fabric-on-selected` | `var(--fabric-text)` (`#e0e0e0`) | `#ffffff` | 激活态文字色 |
| `--fabric-danger` | `#ff7a7a` | `#e7000b` | 逾期徽章、长按删除、错误提示 |
| `--fabric-success` | `#74d39b` | `#16a34a` | 投递成功、渠道启用、密钥已存 |
| `--fabric-radius` | `15px` | `15px` | 主面板/卡片圆角 |
| `--fabric-cell-radius` | `10px` | `10px` | 内部小卡片/区块圆角 |
| `--fabric-radius-sm` | `8px` | `8px` | 导航项/芯片按钮圆角 |

> **无闪烁初始化**：[`index.html`](../index.html) 在 `<head>` 中内联同步脚本，首屏渲染前即读取 `localStorage.getItem('substracker_theme')` 并设置 `<html data-theme="...">`，默认 `'dark'`。

---

## 3. `.fui` 作用域与 SPA 视口弹层规范

1. **双层 `.fui` 挂载**：[`index.html`](../index.html) 为 `<body class="fui">`，[`src/client/App.tsx`](../src/client/App.tsx) 根节点再包裹 `<div className="fui">`，确保 FabricKit 的盒模型（`.fui *, .fui *::before, .fui *::after { box-sizing: border-box; }`）与 SVG 图标着色变量（`--fabric-icon-bg`）在所有 Portal/子组件中稳定生效。
2. **全页 SPA `position: fixed` 视口覆盖**：FabricKit 原生 `sheet.css`、`dialog.css`、`drawer.css`、`command.css`、`toast.css` 面向文档演示容器使用了 `position: absolute`。因此 [`src/client/styles/tokens.css`](../src/client/styles/tokens.css) 末尾专门追加了视口锚定覆盖规则：
   - `.fui .sheet-backdrop.fui-sheet` / `.fui .sheet.fui-sheet` → `position: fixed; z-index: 60 / 61`（右侧 12px 留白，宽度 `min(480px, calc(100vw - 24px))`）
   - `.fui .drawer.fui-drawer` → `position: fixed; inset: 0; z-index: 65`
   - `.fui .dlg-backdrop.fui-dialog` / `.fui .dlg.fui-dialog` → `position: fixed; z-index: 70 / 71`（居中 `min(380px, calc(100vw - 24px))`）
   - `.fui .cmd-backdrop.fui-command` / `.fui .cmd.fui-command` → `position: fixed; z-index: 80 / 81`（顶部 `min(120px, 14vh)`，宽 `min(500px, calc(100vw - 24px))`）
   - `.fui .toasts.fui-toast` → `position: fixed; top: 20px; left: 50%; z-index: 90`
3. **唯一单色图标主题切换**：顶栏右侧仅保留单一的极简 Sun/Moon 图标按钮（带 `data-tip` 提示），配合 `⌘K` 命令面板内“Switch theme”动作完成 Dark/Light 切换，消除物理拉绳与文字按钮的功能重叠。

---

## 4. `fabrickit.org/docs` 组件映射矩阵（100% 实证核对）

工作区 `src/components/fabricui/` 已通过 `components.json`（`@fabrickit: https://fabrickit.org/r/{name}.json`）安装全部 **28 个** 组件源码文件（配套 `src/lib/fabricui/*.js` 与 `.d.ts`）。下表列出全部已安装组件的精确导出及在本项目中的映射位置：

| 组件文件（`src/components/fabricui/`） | 精确导出符号 | 本项目应用位置 / 状态 |
|---|---|---|
| `button.tsx` | `Button` | 全站主/次/幽灵/危险按钮（`OverviewPage`, `AuthGate`, `SettingsPage`, `SubscriptionSheet` 等） |
| `input.tsx` | `Field`, `FieldLabel`, `FieldHint`, `FieldError`, `FieldSuccess`, `Input`, `InputGroup`, `InputGroupInput`, `PasswordStrength` | 登录/初始化密码强度、订阅与渠道表单、总览搜索框 `InputGroup` |
| `textarea.tsx` | `Textarea`, `FieldFoot`, `FieldCount` | `SubscriptionSheet` 备注自动增高与字数计数、`ChannelSheet` Webhook 模板 |
| `select.tsx` | `Select` | 币种选择、时区选择、每日汇总小时、分类筛选、自定义周期单位、Webhook 方法 |
| `combobox.tsx` | `Combobox` | `SubscriptionSheet` 分类选择器（支持直接键入新建自定义分类 `create`） |
| `checkbox.tsx` | `Checkbox` | `ChannelSheet` 显式清空密钥勾选、`SettingsPage` 导出是否包含渠道密钥 |
| `switch.tsx` | `Switch`, `SwitchRow` | `SubscriptionSheet` 固定月末开关、`ChannelSheet` 渠道启用开关与 `@all` 开关 |
| `tabs.tsx` | `Tabs`, `Segmented` | `LogsPage` 投递/调度日志切换；`OverviewPage` 状态筛选；`SubscriptionSheet` 周期预设/策略/日历模式；`SettingsPage` 恢复模式 |
| `badge.tsx` | `Badge`, `BadgeCount`, `Tag` | KPI 单位与逾期提示、订阅紧迫度状态徽章、渠道启用状态、支付类型 `initial`/`manual`/`auto` |
| `dialog.tsx` | `Dialog` | `SettingsPage` 中 `Replace all` 全量覆盖恢复的二次确认弹窗 |
| `sheet.tsx` | `Sheet` | `SubscriptionSheet`（新建/编辑/续费/付款历史/删除）与 `ChannelSheet`（11 渠道配置） |
| `command.tsx` | `CommandMenu` | `App.tsx` 顶栏全局 `⌘K` 命令面板（视图跳转、新建订阅、切换主题、快捷检索前 15 条订阅） |
| `calendar.tsx` & `date-picker.tsx` | `Calendar`, `DatePicker` | `SubscriptionSheet` 中 `nextBillingDate` 与 `startDate` 日期选择 |
| `data-table.tsx` | `DataTable` | `OverviewPage` 核心订阅列表（内置列排序、实时搜索、10 行分页、骨架占位） |
| `chart.tsx` | `LineChart`, `BarChart`, `ChartCard`, `ChartHeader`, `ChartTitle`, `ChartFigure`, `ChartDelta`, `ChartLegend`, `ChartRange` | `AnalyticsPage` 7D/30D 现金流双线图、分类 MRR 柱状图、Run-Rate vs 实付对比图 |
| `toast.tsx` | `Toaster`, `toast` | `App.tsx` 全局挂载 `<Toaster />`，操作成败反馈 |
| `tooltip.tsx` | `TooltipProvider` | `App.tsx` 根容器包裹 |
| `accordion.tsx` | `Accordion`, `AccordionItem` | `SubscriptionSheet` 默认折叠“Advanced schedule & notes”高级选项区 |
| `hold-to-delete.tsx` | `HoldButton`, `HoldToDelete` | `SubscriptionSheet` 危险区长按删除订阅（防止误删） |
| `secret-reveal.tsx` | `SecretReveal` | `SettingsPage` 一次性明文展示轮换后的第三方 Bearer Token（`data-veil-cell` 针织遮罩滑动揭秘） |
| `skeleton.tsx` | `Skeleton`, `Loadable` | `App.tsx` 会话加载态、`OverviewPage` KPI 骨架、`LogsPage` 与 `SubscriptionSheet` 加载骨架 |
| `avatar.tsx`, `drawer.tsx`, `popover.tsx`, `progress.tsx`, `pull-cord.tsx`, `radio.tsx` | `Avatar`, `AvatarStack`, `AvatarSpeaker`, `Drawer`, `Popover`, `Progress`, `ProgressRing`, `ProgressSteps`, `PullCord`, `Radio`, `RadioGroup` | 已通过 registry 同步安装于 `src/components/fabricui/`，供后续移动端底部抽屉（`Drawer`）或预算进度环（`ProgressRing`）等扩展使用（详见 `06-deployment-and-roadmap.md`） |

---

## 5. 4 主视图 + `⌘K` + `Sheet` 线框与交互规范

### 5.1 全局框架与 `AuthGate`
- **AuthGate**：居中单卡片（`min(420px, 100%)`），当 `setupRequired === true` 时显示“Initialize workspace”（含用户名、密码+`PasswordStrength`、确认密码、时区、主币种）；已初始化时切换为极简登录框。右上角提供主题切换按钮。
- **App Topbar（Sticky 58px）**：左侧 `ST SubsTracker` 品牌标记 + 4 视图文本导航（`Overview` / `Analytics` / `Activity Logs` / `Settings`）；右侧 `Command… (⌘K)` + 单色 Sun/Moon 主题图标按钮 + `Sign out`。

### 5.2 视图 1：Overview & Subscriptions（`OverviewPage.tsx`）

```text
+-------------------------------------------------------------------------+
| Overview & Subscriptions                   [Refresh]  [+ New subscription]|
+-------------------------------------------------------------------------+
| [Upcoming (7d) · N overdue] | [MRR (normalized)] | [ARR (12x)] | [Actual]|
+-------------------------------------------------------------------------+
| [All | Active | Paused | Canceled]          [Category Select] [Search...] |
|-------------------------------------------------------------------------|
| Subscription      | Cycle       | Urgency          | Amount   | Actions |
| Cloudflare Pro    | Monthly     | [● 3d left]      | $20.00   | [Renew] |
|   Cloud · Manual  | 2026-04-01  | Alert 2026-03-29 | USD      | [Edit]  |
+-------------------------------------------------------------------------+
```

- 默认按 `active → paused → canceled` 与 `daysRemaining` 升序排列。
- 行内 `Renew` 按钮仅在 `status === 'active'` 时可点，一键调用 `POST /api/subscriptions/:id/renew`；点击整行任意区域打开 `SubscriptionSheet`。

### 5.3 视图 2：Analytics（`AnalyticsPage.tsx`）
- 顶部全宽 `ChartCard`：`LineChart` 展示未来 **7D / 30D** 每日到期金额与累计现金流曲线（`ChartRange` 切换）；主题色自动随 `theme` 切换（Dark `#e0e0e0`/`#8c8c8c`，Light `#1e1e1e`/`#737373`）。
- 中部双列 `BarChart`：左为 `Monthly recurring spend by category`（Top 10 分类 MRR）；右为 `Run-rate vs. actual spend`（`MRR Commitment` / `Actual This Month` / `YTD Monthly Avg` / `Next Nd Due`）。
- 底部全宽表：分类 MRR/ARR 明细表（`Category Breakdown`），去掉长汇率缓存表以保持分析页视觉紧凑。

### 5.4 视图 3：Activity Logs（`LogsPage.tsx`）
- 使用 `Tabs` 切换 `Delivery Logs`（时间、渠道、目标订阅、规则键 `offset_3`/`overdue`/`manual_test`、`sent`/`failed` 圆点徽章、脱敏摘要）与 `Scheduler Runs`（本地小时与窗口状态 `In window`/`Off-hour`、检查/命中/发送/自动续订计数、状态）。
- 支持基于 `nextBefore` 游标的增量分页加载（`Load older deliveries` / `Load older runs`）。

### 5.5 视图 4：Settings（`SettingsPage.tsx`）
- 采用统一单栏卡片流（`.st-settings-stack`，`max-width: 920px`），每张卡片顶部均设紧凑标题栏与状态摘要：
  1. **General & Preferences**：3 列对齐选择时区、默认币种与每日摘要小时（`Every hour` 或 `00:00–23:00`）。
  2. **Notification Channels**：双列 11 渠道卡片网格，每张卡片左侧配备单色矢量品牌图标（[`ChannelIcon.tsx`](../src/client/components/ChannelIcon.tsx)），展示启用状态与密钥配置进度，支持行内快捷 `Test` 或点击 `Configure` 打开带同款品牌图标的 `ChannelSheet`。
  3. **Security & API Token**：3 列输入管理员用户名与密码（带单色 `PasswordStrength` 指示），下方分隔出一次性 `Authorization: Bearer` 触发令牌的 `SecretReveal` 揭秘区。
  4. **Backup & Restore**：支持勾选导出渠道密钥、`Merge` / `Replace all` 模式切换与自定义 FabricKit `Choose JSON file` 触发器；选择 `Replace all` 时强制弹出 `Dialog` 二次确认。

### 5.6 右侧滑抽屉 `SubscriptionSheet`（`480px` 视口固定）
- **7 个核心可见字段**：Name → Amount + Currency → Billing cycle（`Weekly/Monthly/Quarterly/Yearly/Custom`）→ Next billing date（`DatePicker`，农历模式下实时预览农历中文日期）→ Renewal policy（`Manual`/`Auto-advance`/`Reset on pay`）→ Reminder offsets（`7d`/`3d`/`1d`/`0d`/`Mute` 芯片 + 自定义输入）→ Category（可新建 `Combobox`）。
- **编辑态增强**：顶部动作条（`Renew 1 cycle`、`Test notify`、逾期未确认时显示 `Acknowledge overdue`）、3 态 `Status` 分段控件、默认折叠的 `Accordion`（农历/公历、月末锚定开关、过期重复提醒小时、`startDate`、`notes`）、内联支付流水列表（单条 `Remove` 不回退到期日）与底部 `HoldButton` 长按删除危险区。
