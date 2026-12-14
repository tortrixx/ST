# 04 — 核心订阅逻辑、参考借鉴与端到端用户动线

> 本文档完整阐述 SubsTracker v4 如何借鉴大厂产品与优质开源项目的成熟模式，将原版复杂易错的订阅状态、日期周期、提醒引擎与财务统计重构为清晰、无歧义的纯函数领域引擎（`src/domain/`），并给出可量化的简化对比。

---

## 1. 大厂与开源参考来源及借鉴映射（R4）

| 参考来源 | 核验来源 URL | 借鉴的具体订阅逻辑与用户动线模式 |
|---|---|---|
| **Stripe Customer Portal** | [`https://docs.stripe.com/customer-management`](https://docs.stripe.com/customer-management) | 1) **状态机收敛**：仅保留 `active` / `paused` / `canceled` 三态（取代 `isActive × autoRenew × subscriptionMode` 8 组合）；<br>2) **续费策略透明化**：区分自动顺延（`auto_advance`）与手动确认（`manual_renew`）；<br>3) **内联账单抽屉**：在订阅详情 `Sheet` 内直接查看与管理支付流水，消除多弹窗跳转。 |
| **Apple Subscriptions (HIG)** | [`https://developer.apple.com/design/human-interface-guidelines/in-app-purchase`](https://developer.apple.com/design/human-interface-guidelines/in-app-purchase) | 1) **紧迫度优先总览**：首屏顶部聚焦“7 天内即将到期”与固定支出汇总，订阅列表默认按状态与剩余天数升序排列；<br>2) **操作边界收敛**：暂停、取消、手动续费与长按删除集中在详情面板内完成，表格外层仅保留高频 `Renew` 与 `Edit`。 |
| **Linear** | [`https://linear.app/docs`](https://linear.app/docs) | 1) **纯中性灰阶层次**：以微弱对比度阶梯表面与 `1px` 细线替代彩色卡片与阴影；<br>2) **全局命令面板 `⌘K`**：在任意视图一键创建订阅、跳转页面、切换主题或打开某条订阅详情；<br>3) **分组设置树**：设置页按“常规偏好 / 通知渠道 / 安全与 API Token / 备份恢复”左右双栏分区。 |
| **Vercel** | [`https://vercel.com/docs/pricing`](https://vercel.com/docs/pricing) | 1) **等宽数字对齐（`tabular-nums`）**：金额、汇率、剩余天数与账单日期采用等宽数字列对齐；<br>2) **零冗余状态徽章**：以纯黑白单色 `Badge` 为主，仅在逾期/成功临界点引入极简红/绿圆点语义。 |
| **Wallos (`ellite/Wallos`)** | [`https://github.com/ellite/Wallos`](https://github.com/ellite/Wallos) | 1) **MRR/ARR 归一化财务口径**：明确区分“按周期折算到主币种的经常性承诺成本”与“实际已支付流水”；<br>2) **主币种切换 + 汇率缓存**：支持用户选定 `defaultCurrency`（`CNY`/`USD` 等 11 币种）统一折算；<br>3) **周期预设快捷**：将“周/月/季/年 + 自定义天/月/年”合二为一，消除重复输入。 |

---

## 2. 订阅状态机与续费策略（3 态 × 3 策略）

### 2.1 三态生命周期（`SubscriptionStatus`）

```mermaid
stateDiagram-v2
  [*] --> active: 新建订阅（默认）
  active --> paused: 暂停追踪（不发提醒、不计入 MRR/ARR）
  paused --> active: 恢复追踪（重新参与提醒与 MRR/ARR）
  active --> canceled: 取消归档（保留历史支付流水）
  paused --> canceled: 取消归档
  canceled --> active: 重新启用
```

- 仅 `status === 'active'` 的订阅参与：① Cron 到期评估与通知发送；② `mrrNormalized` / `arrNormalized` 汇总；③ `POST /api/subscriptions/:id/renew` 续费（`paused` 或 `canceled` 状态调用 `/renew` 会被后端返回 `409 Conflict` 拦截，提示先恢复为 `active`）。

### 2.2 三种正交续费策略（`RenewalPolicy`）

| 策略值 | 前端展示 | 适用场景 | 周期推进语义 |
|---|---|---|---|
| `manual_renew`（默认） | `Manual` | 需要人工确认是否续费的云主机、会员、域名 | 到期不自动顺延，持续触发提醒；用户点击 `Renew` 后，新周期起点为 **`max(nextBillingDate, paidAtYmd)`**（保证按固定账单日对齐，若已逾期很久则从支付日顺延）。 |
| `auto_advance` | `Auto-advance` | 银行卡/支付宝自动扣款且不想每次手工点的服务 | 到期当天（`daysRemaining === 0`）先保留不推进以便发出到期提醒；到期次日及之后由 Cron 自动顺延至 `>= today`，并幂等写入 `kind = 'auto'` 流水。 |
| `reset_on_pay` | `Reset on pay` | 按实际付款日起算新周期的弹性服务（如按次续充） | 到期不自动顺延；用户点击 `Renew` 时，新周期起点直接取 **`paidAtYmd`**（实际支付日）。 |

---

## 3. Civil Calendar Date 与周期推算算法

### 3.1 `YYYY-MM-DD` 日历日期模型（`src/domain/time.ts`）

所有账单日（`nextBillingDate`, `startDate`, `periodStart`, `periodEnd`）均作为 **Civil Calendar Date（`YYYY-MM-DD` 字符串）** 存储与运算，不与 Unix 时间戳或浏览器本地时间混算：
- 今日日期 `today = todayYmd(now, settings.timezone)` 通过 `Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23' })` 提取目标时区年月日。
- 剩余天数统一由 `diffCalendarDays(today, nextBillingDate)` 通过 `Date.UTC(y, m - 1, d) / 86_400_000` 整数相减得到，确保修改用户时区时仅影响“今天”的判定，**绝不会使已存账单日发生 ±1 天漂移**。

### 3.2 公历月末钳制 vs. `endOfMonth` 锚定（`src/domain/billing.ts`）

对于 `calendarType === 'solar'`：
- `day` 单位：`addDaysYmd(ymd, intervalValue * cycles)`。
- `month` 单位：计算 `totalMonths = year * 12 + (month - 1) + intervalValue * cycles`，求目标年月及当月最大天数 `maxDay = daysInSolarMonth(targetYear, targetMonth)`：
  - 若 `endOfMonth === true`：直接落到 `maxDay`（例如 `2026-02-28 + 1 month -> 2026-03-31`）。
  - 若 `endOfMonth === false`（默认月末钳制）：`targetDay = Math.min(day, maxDay)`（例如 `2026-01-31 + 1 month -> 2026-02-28`；`2024-01-31 + 1 month -> 2024-02-29`）。
- `year` 单位：`targetYear = year + intervalValue * cycles`，`targetDay = Math.min(day, daysInSolarMonth(targetYear, month))`（`2024-02-29 + 1 year -> 2025-02-28`），且 `endOfMonth` 在非公历月模式下自动归一化为 `false`。

### 3.3 1900–2100 农历查表与闰月推进（`src/domain/lunar.ts`）

- 内置 `LUNAR_INFO`（201 项 16/17-bit 位编码，覆盖 1900–2100 年，基准日 `1900-01-31`）：低 4 位记录闰月序号（`0` 表示无闰月），bit 16 记录闰月天数（30/29），bits 15..4 记录正月至腊月天数。
- `advanceBillingDate` 在 `calendarType === 'lunar'` 时：① 将公历 `YYYY-MM-DD` 转为农历 `{ year, month, day, isLeap }`；② 执行 `addLunarPeriod`（若目标年存在相同闰月则保留 `isLeap`，否则回落平月，且日数钳制到目标农历月最大天数 29/30）；③ 通过 `lunarToSolar` 映射回公历 `YYYY-MM-DD`。

---

## 4. 双轨提醒引擎与 Cron 评估顺序（`src/domain/reminders.ts`, `scheduler.ts`）

每次整点 Cron（`0 * * * *`）按以下严格顺序执行：

1. **阶段 A — 到期日保护与 `auto_advance` 有界追赶**：
   - 计算 `initialDaysRemaining = diffCalendarDays(today, sub.nextBillingDate)`。
   - **当 `initialDaysRemaining === 0`（到期当天）时，故意不推进周期**，确保用户配置的 `offset = 0`（到期当天）提醒能够在当日 `digestHour` 正常触发。
   - 仅当 `sub.renewalPolicy === 'auto_advance'` 且 `initialDaysRemaining < 0` 时，调用 `catchUpAutoAdvance` 循环推进至 `nextBillingDate >= today`（单次上限 `MAX_CATCHUP_CYCLES_SOLAR = 120` / `MAX_CATCHUP_CYCLES_LUNAR = 60`），同时清空 `overdueAcknowledgedAt = null`，并在 D1 中通过 `db.batch()` 更新订阅及 `INSERT OR IGNORE` 幂等写入 `kind = 'auto'` 流水。

2. **阶段 B — 双轨提醒候选生成（`evaluateSubscriptionReminders`）**：
   - **轨道 1：日级偏移提醒（受 `digestHour` 门控）**
     - 校验规则：`reminderOffsetsDays` 为降序去重整数数组，元素范围 `[0, 365]`，最多 `10` 条（默认 `[7, 3, 1, 0]`，`[]` 表示静音）。
     - 仅当 `digestHour === null || localHour === digestHour` 且 `daysRemaining ∈ reminderOffsetsDays` 时触发。
     - 去重键：**`${sub.id}:offset_${daysRemaining}:${sub.nextBillingDate}`**（48h TTL）。
   - **轨道 2：小时级过期重复提醒（不受 `digestHour` 限制）**
     - 校验规则：`overdueRepeatHours` 为 `null` 或整数 `[1, 168]`。
     - 当 `daysRemaining < 0`、`overdueRepeatHours !== null` 且 `overdueAcknowledgedAt === null` 时，每小时 Cron 均独立检查。
     - 时间桶：`epochHour = Math.floor(now.getTime() / 3_600_000)`，`bucket = Math.floor(epochHour / overdueRepeatHours)`。
     - 去重键：**`${sub.id}:overdue:${bucket}`**（TTL 为 `max(48, overdueRepeatHours * 2)` 小时）。

3. **阶段 C — 成功驱动去重与下次提醒派生**：
   - 仅当本次投递中**至少有 1 个已启用渠道发送成功（`status === 'sent'`）**时，才写入 `reminder_dedupe`；若全部渠道失败，下次整点可自动重试。
   - 列表视图中的 `nextReminderDate` 由 `deriveNextReminderDate` 实时派生：选取 `reminderOffsetsDays` 中满足 `offset <= daysRemaining` 的最大偏移量，返回 `addDaysYmd(nextBillingDate, -offset)`。

---

## 5. 财务归一化口径（MRR/ARR 与实际支出）

依据 `src/domain/currency.ts`，系统同时向用户提供两套清晰分离的财务口径：

### 5.1 经常性承诺支出（MRR / ARR Run-Rate）
仅统计 `status === 'active'` 且 `amount !== null` 的订阅。先通过汇率表将原币种折算到 `defaultCurrency`（`converted = (amount / fromRate) * toRate`），再按周期归一化为月度费用：

$$\text{normalizeToMonthly} = \begin{cases} \dfrac{\text{converted} \times (365 / 12)}{\text{intervalValue}} & \text{if } \text{intervalUnit} = \text{day} \\ \dfrac{\text{converted}}{\text{intervalValue}} & \text{if } \text{intervalUnit} = \text{month} \\ \dfrac{\text{converted}}{12 \times \text{intervalValue}} & \text{if } \text{intervalUnit} = \text{year} \end{cases}$$

$$\text{mrrNormalized} = \sum \text{normalizeToMonthly}, \qquad \text{arrNormalized} = \text{mrrNormalized} \times 12$$

### 5.2 实际已支付流水（Actual Ledger Spend）
`computeActualSpentInTimezone` 将所有 `payment_records` 的 `paidAt` 映射到用户设置的 `settings.timezone` 当地年月，过滤 `amount !== null` 的记录并折算到 `defaultCurrency`，分别累加本月实付（`actualSpentThisMonth`）与本年实付（`actualSpentThisYear`）。

### 5.3 汇率获取与三层降级（`getExchangeRatesWithCache`）
1. **D1 缓存（24h 有效）**：查询 `exchange_rates_cache WHERE base_currency = 'CNY'`，若未过期直接返回（`source: 'cache'`）。
2. **在线拉取**：请求 `https://api.frankfurter.dev/v1/latest?base=CNY`（5s 超时），合并基准兜底表后回写 D1（`source: 'live'`）。
3. **兜底降级**：网络异常时优先使用旧缓存，否则回落到内置 11 币种静态汇率表 `FALLBACK_EXCHANGE_RATES`（`source: 'fallback'`）。

---

## 6. 端到端核心用户动线（User Flows）

1. **零障碍冷启动引导**：首次访问 → `GET /api/auth/session` 返回 `setupRequired: true` → `AuthGate` 自动探测浏览器时区 → 填写管理员账号密码并原子初始化 → 自动登录进入总览页。
2. **2 步新增订阅**：点击顶部 `New subscription`（或按 `⌘K` 输入 `New`）滑出右侧 `SubscriptionSheet` → 填写 **7 个核心可见字段**（名称、金额+币种、周期预设 `Weekly/Monthly/Quarterly/Yearly/Custom`、下次到期日、续费策略、提醒偏移芯片 `7d/3d/1d/0d/Mute`、分类）→ 点击 `Create subscription` 立即入库并重算 MRR/ARR。
3. **1 步极速续费与详情处置**：总览表格按紧迫度（`active` 且剩余天数升序）排列，行内点击 `Renew` 一键完成当期手动续费并记账；点击行内任意位置打开 `SubscriptionSheet`，可查看完整付款历史、执行 `Test notify`、`Acknowledge overdue` 静音重复告警或长按 `HoldButton` 删除。
4. **`⌘K` 全局命令流**：在任何视图按下 `⌘K`（或点击顶部 `Command…` 触发器），直接模糊搜索订阅名称/币种/状态、跳转 4 个主视图或切换黑白主题。

---

## 7. 可量化简化对比汇总

| 简化指标 | 原版 `SubsTracker` | 重构后 `SubsTracker` v4 | 简化幅度 / 收益 |
|---|---|---|---|
| **初始表单可见字段** | 18 个字段/开关全部平铺 | 7 个核心字段 + 1 个折叠 `Accordion` 高级区 | **-61.1%** 初始认知负载 |
| **状态与续费组合** | `2 × 2 × 2 = 8` 种组合 | `3` 互斥状态 + `3` 清晰策略（互不冲突） | **-62.5%** 状态歧义 |
| **模态框嵌套层级** | 5 个叠加弹窗（列表/表单/续费/流水/编辑流水） | **1 个**统一侧滑 `SubscriptionSheet` 内联完成 | 弹窗层级 **-80%** |
| **前端页面文件与体积** | 6 个独立 HTML（7,456 行 / ~359 KB）+ 外部 CDN | 单页 React 19 SPA（4 主视图），零外部 CSS CDN | **100%** 消除跨页重载与 CDN 风险 |
| **新建/续费点击步数** | 手工算到期日 + 配置多规则（4~7 步） | 周期预设 + 芯片预设一键创建（2 步）；行内一键续费（1 步） | 核心动线 **≤ 2 步** |
| **底层状态与同步机制** | 13 类 KV 前缀 + 双份提醒同步 + 60s 无 CAS 迁移锁 | 8 张 D1 规范化表 + 标准 SQL 迁移 + 部分唯一索引 | **100%** 消除索引竞态与双写同步 |
