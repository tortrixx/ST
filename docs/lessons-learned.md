# 工程复盘：踩过的坑与防复发清单

这份文档记录 SubsTracker v4 从重写、安全加固、前端重设计、E2E/CI 落地到独立复核过程中**真实出现过的问题**，以及它们沉淀下来的规则。目的不是追责，而是让下一个人少踩一次同样的坑。

> 使用方式：改安全边界、前端交互、测试或 CI 前，先扫一眼对应章节的清单；修完问题后，把新教训按"现象 → 根因 → 修复 → 防复发"补进对应章节（见[如何继续积累](#6-如何继续积累)）。

## 1. 安全

### 1.1 SSRF 不是"主机名黑名单"

**现象**：最初的直觉做法是对 `hostname` 做正则/黑名单，但审计（`98c9a62`）与 pre-PR 复核（`a508e0e`）连续发现缺口。

**根因**：

- 主机名可以伪装：十进制/十六进制/八进制 IPv4、IPv6 映射地址（`::ffff:127.0.0.1`）、NAT64/6to4/Teredo 内嵌私网 IPv4、`fec0::/10` 等保留段。
- 只查字面量不够：`evil.example` 可以解析到 `127.0.0.1` 或 RFC1918；解析结果与 Worker 实际连接使用的解析器可能不同。
- 自动跟随重定向 = 把校验过的 URL 换成未校验的 `Location`；跨源重定向还可能把凭据/自定义头带给第三方。
- DoH 查询本身会部分失败：只有 A 或只有 AAAA 失败时，若不拒绝，就无法排除另一族指向私网。

**修复与沉淀**（见 `src/worker/notify/ssrf.ts`、`tests/worker/ssrf-hardening.test.ts`、`tests/worker/backend-security.test.ts`）：

- 协议/凭据/本地主机名/混淆 IPv4/保留 IPv4 与 IPv6 段统一拦截；非字面量主机名经 Cloudflare DoH（A + AAAA）校验，任一解析结果为私网/保留地址即拒绝。
- **DoH 仅一记录族失败时 fail-closed；A/AAAA 全部失败（解析器整体不可用）才 fail-open**，并写入文档与测试。
- 发送时 `redirect: 'manual'` 手动跟随 ≤3 跳，每跳重新完整校验；**跨源重定向不转发凭据与自定义头**；仅 POST 的 301/302 改为 GET（PUT 保留方法/请求体），303 改 GET，307/308 保留方法与请求体；总超时 10s；响应体最多读 16KB。
- 保存、测试、恢复、发送全链路都校验；恢复备份时的渠道 URL 同样走 SSRF 校验，失败返回 `SSRF_BLOCKED`。
- 无法彻底消除的窗口（DNS 重绑定、DoH 与运行时解析器差异）**写进部署文档的"已知限制"**（README 保留入口），并给出网络层限制出口等加固建议。

**规则**：任何"用户提供 URL 的服务端请求"都必须同时考虑协议、主机、IP 字面量/解析结果、每一跳重定向、超时与响应大小；**残余风险必须显式写出来**。

### 1.2 CSRF 同源校验 + Vite 代理

**现象**：本地开发时所有写请求 403 `CSRF_BLOCKED`。

**根因**：Worker 校验 `Origin` 与"请求 URL 的 origin"一致。项目最初的 Vite 代理配置了 `changeOrigin: true`（改写 `Host`，Vite 默认其实是 `false`），Worker 看到的是 `http://127.0.0.1:8787`，而浏览器发来的 `Origin` 是 `http://localhost:5173`，两者不同源。生产环境（Worker 直接托管 SPA）没有这层代理，问题只在开发态暴露。

**修复**：`vite.config.ts` 中 `changeOrigin: false`，保留浏览器 `Host`；同时在开发文档明确"用 `localhost:5173` 或 `127.0.0.1:5173` 之一访问，不要混用"。

**规则**：开发代理要么保留 `Host`，要么在服务端显式信任代理配置；CSRF 校验不要为"让本地跑通"而放宽。非浏览器客户端（curl、第三方 Bearer）可以不带 `Origin`，但带 JSON body 时必须声明 `Content-Type: application/json`。

### 1.3 密钥脱敏要覆盖"变体"和"位置"

**现象**：错误/响应摘录里可能带出查询参数或转义后的密钥，简单"整串替换"会漏。

**根因**：密钥可能出现在 URL query（`?key=...`）、JSON 转义、URL 编码、请求头值、`bot<id>:<token>`、`Bearer ...` 等位置；而执行顺序若先截断再脱敏，长密钥会被截断成无法匹配的片段。

**修复**（`src/worker/notify/channel.ts`、`tests/worker/backend-security.test.ts`）：`redactSecrets` 收集显式密钥及其 URL 编码/JSON 转义变体、`headersJson` 值、常见 token 模式与任意查询参数值，长串优先替换为 `[REDACTED]`，再压缩空白并截断到 240 字符；响应读取上限 16KB。渠道密钥写入只入、读取只返回 `********` + `hasSecret`，留空或提交掩码不覆盖旧值，只有显式 `clearSecrets` 才清除。

**规则**：脱敏发生在**截断之前**；把"用户/密钥可能出现的所有位置"列成测试用例，而不是只测一个显式字段。

### 1.4 原子初始化与并发（CAS / batch）

**现象与根因**：

- 只检查 `setup_completed='true'` 不够：若写入一半（有 `admin_password_hash` 但无标记，或反之），系统会误判"已初始化"或允许重复初始化。并发 setup 可能都成功。
- 续订/自动推进如果"先更新账单日、再插付款流水"，两个并发请求或第二步失败会留下"日期推进了但没流水"的不一致。

**修复**（`src/worker/db/repositories.ts`、`src/worker/routes/subscriptions.ts`、`tests/worker/backend-regressions.test.ts`）：

- 初始化以 `setup_completed='true'` **且**存在 `admin_password_hash` 才算完成；用单个 D1 batch + `INSERT OR IGNORE` 抢占，根据 `meta.changes` 判断赢家；`a508e0e` 增加"只有哈希、没有标记"的孤儿状态修复。
- 续订/自动推进使用 CAS：`UPDATE ... WHERE next_billing_date = 期望值`；只有条件更新成功才写流水；进一步把条件 `INSERT ... SELECT ... WHERE EXISTS` 和更新放进**同一个 batch**，付款写失败时日期回滚。手动续订 CAS 失败返回 409 `CONFLICT`。
- 测试用的 `tests/worker/mock-d1.ts` 必须支持新 SQL 形态（条件 INSERT 等），否则单测会与真实 D1 行为分叉。

**规则**：多步写操作要么在 D1 batch 中原子完成，要么带期望条件做 CAS；测试替身必须与真实数据库语义对齐。

### 1.5 旧备份兼容与恢复校验

**现象**：新写入限制备注 ≤500，但旧版 v4 备份/旧数据里可能有 ≤2000 的备注，直接按新上限拒绝会让合法旧备份无法恢复；反过来，恢复时静默回退非法设置（币种/时区/`digestHour`）会掩盖坏数据。后续独立审计进一步发现：恢复接受的 501–2000 字符旧备注，在编辑保存时又被 500 上限拒绝——"能恢复但不能改"。**最终处理是把创建/编辑/恢复统一为 2000 字符**（本轮审计修复），而不是保留读写双上限。

**修复**（`src/worker/db/repositories.ts` 恢复校验、`src/worker/routes/backup.ts` 错误映射、`tests/worker/backend-regressions.test.ts`、`tests/worker/backend-security.test.ts`）：

- **备注统一 ≤2000**（创建/编辑/恢复一致；付款备注仍 ≤500）。教训：读写上限不一致时，恢复成功的数据必须仍然可编辑、可再次备份；否则旧数据会变成"只读陷阱"。
- 恢复前整批校验：版本、字段类型、枚举、金额有限非负、币种、日期范围（公历 1900–2100 / 农历可换算）、ISO 时间戳、付款订阅引用、渠道 URL 的 SSRF；非法 `settings` 直接拒绝而非回退默认；`replace` 空备份必须显式 `allowEmpty: true`（严格布尔）。
- 合并（merge）与替换（replace）对密钥的语义不同：merge 保留缺失/掩码密钥，replace 用不含密钥的备份会清空渠道密钥；`replace` 不清管理员凭据、令牌、日志、调度记录与汇率缓存。**这些差异必须写进用户文档**，否则用户会以为"恢复备份=完整还原"。

**规则**：优先统一读写上限；如果必须保留旧上限兼容，就要保证读取后的对象能再次通过写入校验（并补"恢复→编辑→保存"回归测试）。恢复是"全有或全无"的校验；用户可见的数据保留/清空差异必须明示。

### 1.6 会话、登出与 401 处理

- 登出若对未认证请求也轮换 `jwt_secret`，等于允许任何人远程吊销管理员会话（DoS）。修复：仅当请求携带有效会话时才轮换；未认证登出是空操作（`tests/worker/backend-security.test.ts`）。
- 畸形 Cookie 应返回 401 而不是 500；会话 Cookie 的 `Secure` 依据请求 URL 是否为 HTTPS，而不是信任可伪造的 `X-Forwarded-Proto`。
- 前端 401 集中登出**只对错误码 `UNAUTHORIZED` 生效**；改密时"当前密码错误"是 `INVALID_PASSWORD`，应保持登录并内联报错（`a508e0e`，E2E 覆盖）。

**规则**：安全相关的"清理/吊销"动作必须验证调用者身份；前端通用拦截器要按错误码细分，不能把所有 401 都当会话过期。

### 1.7 限流、输入上限与"别让未认证请求免费烧 CPU"

- 登录 60 次 / 5 分钟 / IP、初始化 20 次 / 5 分钟 / IP、`/api/notify` 120 次 / 分钟 / IP 都是 **isolate 内内存滑动窗口**：不同 isolate、冷启动不共享，只能当减速带。文档必须这样写，并建议公网部署叠加 Cloudflare Access / WAF；其余端点未限流也要如实说明。
- **已初始化时先做廉价状态检查再算 PBKDF2**：`POST /api/auth/setup` 在已完成初始化的站点上会先返回 409 `ALREADY_SETUP`，不再浪费一次密码哈希；setup 本身也按 20 次 / 5 分钟 / IP 限流（`src/worker/routes/auth.ts`、`src/worker/rate-limit.ts`、`tests/worker/backend-security.test.ts`）。未认证路径上的昂贵操作（哈希、外部请求、大 JSON 解析）都应有早退与上限。
- **请求体上限**：JSON body 上限 10 MB（`MAX_JSON_BODY_BYTES`）；声明 `Content-Length` 超限时在解析前直接 413 `PAYLOAD_TOO_LARGE`（`src/worker/app.ts`、`src/worker/http.ts`）；流式按字节读取的细节与修正见 1.11；`/api/notify` 另有 `title` ≤200、`message` ≤4000、`channelIds` ≤32 的字段上限，避免出站放大。新增错误码要同步补前端 `src/client/lib/errors.ts`、i18n 字典与中文校验模式。
- 未捕获异常只记 Worker 日志，返回通用 `500 INTERNAL_ERROR`，不泄露 SQL/堆栈。

**规则**：安全文档逐条对照代码；"已实现 / 已知限制 / 建议加固"三栏分开写；任何"解析/哈希/外呼"之前先想上限与早退。

### 1.8 安全响应头与 CSP：内联脚本是债

**背景**：审计前文档如实写着"未设置 CSP/HSTS/X-Frame-Options"；随后补齐响应头（`src/worker/http.ts`、`src/worker/app.ts`、`tests/worker/backend-security.test.ts`、`e2e/app.spec.ts` 用例 A 的响应头断言）：

- SPA/静态资源：`Content-Security-Policy`（`default-src 'self'`、`script-src 'self'`、`style-src 'self' 'unsafe-inline'`、`img-src 'self' data:`、`font-src 'self' data:`、`connect-src 'self'`、`object-src 'none'`、`base-uri 'self'`、`form-action 'self'`、`frame-ancestors 'none'`）、`X-Frame-Options: DENY`、`Permissions-Policy`、`Cross-Origin-Resource-Policy: same-origin`、`nosniff`、`no-referrer`；HTTPS 下加 `Strict-Transport-Security`。
- API 响应：`X-Frame-Options`、`Permissions-Policy`、`Cache-Control: no-store` 与 `nosniff`/`no-referrer`；超限请求体的 413 也带安全头。
- **首屏主题脚本从 `index.html` 内联 `<script>` 外置为 `public/theme-init.js`**，这样 `script-src 'self'` 不需要放开 `'unsafe-inline'`，也避免首屏主题闪烁；`style-src` 仍保留 `'unsafe-inline'`（React 内联样式与画布/图表组件需要），这是**有意的放宽项**，写在文档里而不是假装没有。
- 包装静态资源响应时注意 204/304 不能带 body；HSTS 用请求 URL 判断 HTTPS，不信任 `X-Forwarded-Proto`；本地 HTTP E2E 断言**不发送** HSTS，防止把开发环境行为写错。

**教训**：

1. 不要在 `index.html` 里堆内联脚本/事件处理器；从第一天就把脚本放 `public/` 或交给 Vite 打包，CSP 落地时只需改策略而不是改架构。
2. 响应头是"全局中间件 + 静态资源包装"两处都要覆盖；新增静态资源路径或错误响应时回归一次响应头。
3. 安全声明与实现同轮更新：补了 CSP/HSTS 后，同步改 README、`docs/architecture.md`、`docs/api.md`、`docs/deployment.md` 与本文件；审计时"文档写了但代码没做"和"代码做了但文档没写"都要修。
4. 每一条放宽的 CSP 指令（如 `style-src 'unsafe-inline'`、`img-src data:`）都要有理由与后续收紧计划（见 [ROADMAP](../ROADMAP.md)）。

**规则**：改动响应头/中间件后跑类型检查、单测与 E2E（含 header 断言）；新增限制/放宽项必须同步文档与 ROADMAP。

### 1.9 时间戳不是唯一令牌：同毫秒 CAS 与重复付款

**现象**（第二轮独立审计 P1）：续订/自动顺延用 `updated_at = nowIso` 作为条件 INSERT 的 CAS 证明。两个请求在同一毫秒、针对同一目标日期提交时，赢家行同时满足失败方的 `next_billing_date + updated_at` 条件，导致失败方虽然 UPDATE 0 行，付款 INSERT 仍然成功——返回 `conflict` 但多了一条流水。另一个 P1：`PATCH` 读取后无条件 UPDATE，可能覆盖并发续订刚推进的账单日。

**修复**：
- `PATCH /api/subscriptions/:id` 以读取到的 `updated_at` 做 `WHERE id=? AND updated_at=?` CAS，输家 409 `CONFLICT`。
- 续订/自动顺延保留 batch 内条件 INSERT，但每张付款使用本次调用生成的唯一 UUID；当 UPDATE 0 行时检查 batch 结果，若条件 INSERT 因"同毫秒命中赢家行"而写入了本次付款，按这些唯一 ID 删除后再返回冲突。MockD1 与真实 D1 都返回每条语句的 `meta.changes`，无需依赖 `changes()` 或新增列。
- 回归测试直接构造同毫秒同目标日期的两次调用，断言只留下一条付款；并注入并发 writer 验证 PATCH 409 且不覆盖对方修改。

**规则**：并发 CAS 的"证明"必须在每次尝试中唯一，或能在失败时精确补偿；不要用可能重复的秒/毫秒时间戳当 nonce。写操作返回冲突前先确认真实副作用（流水、去重键）没有泄漏。

### 1.10 错误分类：400 只给用户输入，500 留给内部

**现象**（P2）：`POST /api/restore` 捕获所有异常后都返回 400，并把 `err.message` 原样回显；当 D1 batch 抛出 `UNIQUE constraint failed: payment_records.id ...` 时，客户端收到 400 + SQL/schema 细节，误导用户且泄露内部结构。

**修复**：恢复校验统一抛 `BackupValidationError`；路由只把 `BackupValidationError` / `SsrfValidationError` 映射为 400，其余记录 `console.error` 并返回 500 `INTERNAL_ERROR` 通用文案；测试用代理 DB 强制 batch 抛 D1 错误，断言 500 且响应不含 `D1_ERROR|SQLITE|constraint|表名`。

**规则**：`catch` 里先按"错误是否由用户输入导致"分支，再决定状态码；永远不要把任意 `Error.message` 当 400 文案返回。为"内部错误路径"写测试，而不只测校验失败。

### 1.11 请求体限额必须按字节、流式读取

**现象**（P2）：第一版只检查声明的 `Content-Length`，并在 `readJsonObject` 里用 `raw.length`（UTF-16 码元）兜底。结果：无 `Content-Length` 的分块请求要完整缓冲后才返回 400（不是 413）；18.9 MB 的中文分块体因 `raw.length` 只有 6.3M 而绕过 10 MB 检查。

**修复**：`readJsonObject` 直接读取 `c.req.raw.body` 的 `ReadableStream`，按 `Uint8Array.byteLength` 累加，超 10 MB 立即 `reader.cancel()` 并返回 `tooLarge`；所有路由通过 `jsonBodyError(c, parsed)` 统一映射 413。声明长度超限仍由中间件在解析前快速拒绝。测试覆盖 11 MB ASCII 与 12 MB UTF-8（4M 汉字）两条路径。

**规则**：大小限制看**字节**且发生在**读取过程中**；`string.length` 不是字节数；把 413 映射集中到 helper，避免某个路由漏掉又返回 400。

### 1.12 转义边界：看似"系统生成"的 ID 也要转义

**现象**（P1）：Overview 的 DataTable 用 `<tr data-id="${id}">` 直接拼 HTML，而恢复备份接受任意 1–128 字符的订阅 ID。构造 `id = 'x"><img src=x onerror=...>'` 的备份即可在管理员浏览器注入标签/事件处理器；CSP 能挡住内联事件，但 DOM 注入与 `data-id` 破坏仍在。

**修复**：DataTable 对 `data-id`、空状态标题/副标题统一 `esc()`；Overview 不再重复转义搜索词（单一转义点）；恢复时把订阅/付款 ID 限制为 `[A-Za-z0-9_.:-]{1,128}`，并拒绝重复渠道 ID；E2E 拦截 API 返回恶意 ID，断言无 `<img>` 注入、无事件执行、文本仍正确显示。

**规则**：模板字符串拼 HTML 时，**所有**进入属性/文本的变量都要转义，包括 ID、键名、空状态文案；服务端同时做 schema 约束（纵深防御）。CSP 是缓解措施，不是转义替代品。

### 1.13 脱敏要覆盖路径片段与请求头裸 token

**现象**（P2）：`collectConfigSecrets` 只收集显式密钥字段、完整 URL 与查询参数值；Webhook URL 路径里的 token（`/hooks/<token>`、`/services/T…/B…/…`）和 `headersJson` 中 `Authorization: Bearer …` 的裸 token 若被上游原样回显，会进入 `responseExcerpt` / 投递日志 / 测试接口响应。

**修复**：收集 URL 路径中"像 token"的片段（≥12 字符、含数字的 ≥4 字符、或 ≥8 字符混合大小写，避免把普通路径词 `webhook` 当密钥误伤错误文案）；解析 `headersJson`，收集完整值与去掉 `Bearer/Basic/Token/ApiKey` 方案后的 token 部分；`redactSecrets` 也按同规则生成变体并扩展方案匹配。回归测试构造 401 回显裸 token 与路径片段，断言最终结果全部为 `[REDACTED]` 且错误摘要仍为 `Webhook HTTP 401`。

**规则**：脱敏清单 = 显式密钥 + 它在 URL/JSON/headers 中的所有派生形态；用"回显测试"驱动，不只看正常响应。路径片段规则要兼顾召回与误伤，普通单词不能把正常错误信息吃掉。

### 1.14 引导凭据和首次初始化：策略不能只写在表单里

**现象**（P2）：`BOOTSTRAP_ADMIN_PASSWORD='x'` 会绕过 setup 表单的 8 位下限直接创建管理员；200 字符的 `BOOTSTRAP_ADMIN_USERNAME` 也被接受。另：`/api/auth/setup` 是公开端点，原子抢占只能防止创建两个管理员，无法阻止扫描器抢先创建第一个管理员。

**修复**：`ensureBootstrapFromEnv` 校验密码 8–256、用户名 ≤64，不满足时记录不含密钥的告警并保留 setup 表单；文档明确"首次初始化先到先得"，建议先配置 bootstrap 或启用 Cloudflare Access/WAF 再公开站点；setup 早返回 409 与 20 次/5 分钟/IP 限流保留。

**规则**：校验策略应放在**所有入口共用的底层**（表单、环境变量、恢复/迁移）；对"首次初始化"这类一次性公开端点，文档必须写清抢占风险与上线顺序。

## 2. 前端

### 2.1 原生 `<dialog>` 的焦点管理

**做法**：`src/client/components/Modal.tsx` 用原生 `<dialog>` + `showModal()` 获得 top-layer、焦点陷阱与 Esc 关闭；打开时记录触发元素，关闭后恢复焦点；`html` 加滚动锁类；手机端全屏。

**踩坑**：编辑弹窗异步加载数据完成后，`focusKey` 变化会重新执行"聚焦第一个字段"。如果用户已经先聚焦了别的控件（例如"按住删除"按钮），这次聚焦会**抢走焦点**，导致键盘输入/按住操作中断，E2E 用例 C 偶发失败。

**修复**（`ca74fbe`）：仅当焦点仍在 body / dialog 本身 / 关闭按钮（即"回退焦点"）时才重聚焦；用户已经主动聚焦别的控件时保持不动。

**规则**：任何"内容加载完成后自动聚焦"的逻辑都要先判断当前焦点位置；原生 dialog 可省掉大量手写焦点陷阱，但**异步内容、嵌套弹层、关闭后焦点恢复**仍需单独测试。命令面板与弹窗不要叠加打开（`App.tsx` 统一检查 `dialog[open], .dlg[data-open], .sheet[data-open], .cmd[data-open]`）。

### 2.2 `.fui` 包装层特异性

**现象**：`solid` / 状态徽章等组件颜色与字号失效，甚至"看起来消失"。

**根因**：`tokens.css` 在组件 CSS 之后加载；一个普通的 `.fui { font-size; color; line-height }` 与组件自身单类选择器同特异性且更靠后，覆盖了组件变体；字号/行高/颜色被统一压平。修法不是到处加 `!important`。

**修复**（`a696685`）：`tokens.css` 的包装层默认值改为 `:where(.fui)` 零特异性（图标等子元素默认值同样写成 `:where(.fui) ...`），组件 CSS 中需要压过令牌的规则用 `:where(.fui-xxx, .fui-xxx *)` 限定作用域而不抬高优先级；并逐项检查 solid/status badge 在浅色与深色下都可见。

**规则**：全局包装层/重置样式一律 `:where()` 降特异性；UI 库改动至少检查"变体 × 明暗主题"组合。

### 2.3 日期选择器：监听器与语言切换

**现象**：切换语言后，日期选择器的快捷预设（Today / Yesterday 等）点击失效。

**根因**：快捷项列表的 React key 用了 `p.label`；标签随语言变化，切换语言时 key 全变 → 节点被卸载重建，日期引擎绑定在旧节点上的点击监听器随之丢失（`a696685` 修过 Esc/焦点/方向键，但语言切换路径没覆盖到）。展示文案仍用 `p.label`，只需把 key 稳定下来。

**修复**（`a508e0e`）：`key={p.days}`（按天数的稳定 key），切换语言只更新文案（`engine.setLocale(intl, placeholder)`），保留 DOM 与监听器；`src/components/fabricui/calendar.tsx` 在 locale 变化时同步引擎语言与 placeholder；受控值变化时同步引擎状态且不打断用户正在选择的区间。E2E 增加了中文日期选择器快捷项回归。

**规则**：原生 JS 引擎 + React 包装时，**"重渲染会销毁节点"的地方不能放事件监听**；语言切换后回归所有带 presets / 动态文案的交互组件。依赖语言的计算（图表系列名、表头、标签）把 `t`/`locale` 放进 `useMemo` 依赖。

### 2.4 i18n：TDZ、导入遮蔽与"存 key 不存译文"

审计清单曾把 **TDZ（暂时性死区）/ 导入遮蔽** 列为 i18n 风险点；当前结构通过以下约定规避（预防性设计，不是已发生事故的复盘）：

- 消息模块（`messages/common.ts`、`overview.ts`、`subscriptions.ts`、`settings.ts`、`analytics.ts`、`logs.ts`、`auth.ts`、`channels.ts`、`fabric.ts`）**只放纯数据**，不导入 `core`、不在模块顶层调用 `t()`；`core.ts` 单向导入 `messages`。这样避免了循环导入与模块初始化顺序导致的 TDZ（暂时性死区）风险。
- 组件里用 `const t = useT()`；注意不要用同名局部变量遮蔽导入的 `t`/`useT`，也不要在 Hook 外/模块顶层使用需要订阅语言的 `useT()`。这类问题 TypeScript 不一定报错，只会在特定渲染路径触发。
- 错误处理**存错误码/错误对象，渲染时再翻译**：`getErrorMessage(err, fallbackKey)` 在渲染时解析；已存在的内联错误也保存原始错误而非已翻译字符串，这样语言切换后错误文案会重译（`a508e0e`）。
- `zh` 的类型是 `Record<keyof typeof en, string>`，缺 key 或拼错在 `npm run typecheck` 时报错；新增 key 必须同时补中英文。
- 技术专有名词（Telegram、Bark、ntfy、MRR、D1、IANA 时区名、币种代码等）可保留英文；`aria-label`、`title`、`placeholder`、Toast、图表标签、空态与分页 `aria-label` 都要走 i18n。

**规则**：i18n 是"数据 + 运行时订阅"，不是模块级常量；不要缓存已翻译文本；每次加语言相关逻辑都验证 EN → 中文 → EN 来回切换。

### 2.5 按住删除：帧数 ≠ 时间

**现象**：E2E 用例 C 在无头 CI 上偶发按住删除不生效（按住约 1.2 秒仍判未完成）。

**根因**：进度按 `requestAnimationFrame` 帧数推进。低帧率/节流环境下 1.2 秒内到达的帧更少，进度没走完；等用户松手时判定未完成。帧循环不是可靠时钟。

**修复**（`c8b5fef`，`src/lib/fabricui/holdbutton.js`）：填充进度按 `performance.now()` 的墙钟耗时计算，并用定时器兜底确认；rAF 负责绘制与 exit/drain 动画。保留 reduced-motion 降级与键盘 Space/Enter 长按路径。

**规则**：手势/动画阈值用墙钟时间；任何可见交互都要在低帧率、无头浏览器与键盘路径下验证。

### 2.6 其他前端小坑

- **AuthGate** 加 `noValidate`，用本地化校验代替浏览器原生英文气泡（`a508e0e`）。
- **DataTable 空态操作** 通过 `onRender` 绑定；否则"清除筛选"在空工作区点击无效。
- **分析页** 在 ≤640px 把分类柱限制为最多 5 个，避免标签互相挤压；7/30 天窗口的起止日期用 `0 ≤ daysRemaining ≤ horizon`（含今天共 `horizon+1` 天）。
- **主题** 首屏渲染前由 `theme-init.js` 读取 `prefers-color-scheme` 并设置 `data-theme`；React 侧用 `matchMedia` 订阅变化；`html[lang]` 与 `document.title` 随语言切换。
- **登录/初始化页** 也要有语言切换（用户可能首次访问就需要中文）。
- **新增后端错误码**（如 `PAYLOAD_TOO_LARGE`）要同时补 `src/client/lib/errors.ts` 的 code 映射、`src/client/i18n/messages/common.ts` 的中英文条目与必要的中文校验模式；否则用户会看到英文兜底文案。

### 2.7 跟随浏览器主题与默认中文

**做法**：主题只以 `prefers-color-scheme` 为源。`theme-init.js` 在首屏前设置 `data-theme`，`useSystemTheme()` 用 `matchMedia` 订阅运行中的变化；移除 `substracker_theme` 手动覆盖，并在首屏清掉旧 key。语言把 `DEFAULT_LOCALE` 固定为 `zh`，只有用户明确切换后才写 `substracker_locale`，不再读取 `navigator.languages`。

**测试**：Playwright 上下文故意用 `locale: 'en-US'` 证明默认中文不依赖浏览器语言，用 `colorScheme: 'dark'` + `emulateMedia({ colorScheme: 'light' })` 验证两种主题与不刷新即时切换；移动端用例另外断言 40px 触摸目标与 320px 无横向溢出。

**规则**：自动偏好要有单一事实来源（媒体查询），不要把"曾经保存过的手动值"当作当前偏好；默认值测试要用与默认值相反的浏览器 locale，避免巧合通过。

### 2.8 可访问性、工具条与离线态：审计里的"小问题"

第二轮前端审计把体验问题压成可复现证据，修复如下：

- **对比度**：浅色主题 12px 元信息实际只有 2.46:1（dim 0.40），深色 dim 2.97:1。将深色 dim 调到 0.62（主要表面 ≥4.7:1，含 raised-hi）、mid 0.70；浅色 dim 0.65（≥4.7:1）、mid 0.72。改 token 前先用脚本算对比度，改后用真实页面抽测。
- **开关可访问名称**：`role=switch` 的按钮旁文字是普通 `div`，没有 `aria-label`/`labelledby`。给月末固定、渠道启用与布尔配置项补 `aria-label`，E2E 用 `getByRole('switch', { name })` 断言。
- **中文错误泄漏**：频道测试失败直接把英文适配器错误/上游摘录塞进弹窗与 toast。新增 `describeChannelFailure`：英文保留原始细节，中文按 SSRF/超时/配置无效/网络/HTTP 状态分类映射；完整内容仍进活动日志。
- **弹窗级快捷键**：`⌘/Ctrl+Enter` 只绑在内容 div 上，焦点在关闭/取消/保存按钮时不触发。把监听放到 `Modal`（`open` 时监听 window，`form.requestSubmit()`），订阅与渠道弹窗都受益；E2E 聚焦取消按钮后按 `Control+Enter` 验证。
- **确认框背景 inert**：自定义 Fabric `Dialog` 只做了 focus trap，背景仍可被程序化聚焦/读屏访问。打开时沿 DOM 祖先链给"非祖先/非背景遮罩"的兄弟节点设 `inert`，关闭/销毁时恢复。
- **tooltip 旧坐标溢出**：关闭的 tooltip 只是 `opacity:0`，仍占布局；在 1440 悬停后缩到 390，`scrollWidth` 被撑到 1270。关闭态加 `visibility:hidden`（带延迟过渡保持淡出），E2E 在缩放后断言无横向溢出。
- **离线误判**：初始 `/api/auth/session` 失败被当成未登录，显示登录表单 + 短暂 toast。改为可重试错误页（保留会话），恢复后点重试；`retry` 走同一 `loadSession`。
- **中文快捷键提示**：nav `title` 硬编码 `G then O`，非 Mac 仍显示 `⌘`。改为 `G → O` 与按平台显示 `⌘/Ctrl`。
- **旧数据可编辑性**：见 1.5，备注统一 2000。

**规则**：审计的 P2 也应当用"可复现步骤 + 真实数值/截图"确认，再决定是否值得修；默认值/令牌改动要回归明暗主题；离线状态是独立状态，不要复用登录态。

### 2.9 通知渠道：密码管理器抢字段与 Resend 发送失败

**现象**：设置渠道 API key 时浏览器自动填入站点登录用户名/密码；生产 Resend 配置里 `fromEmail` 被保存成了 `admin`，测试邮件发不出去。

**根因**：渠道弹窗是一个带 `type=password` 和提交按钮的表单，Chrome 会把它当登录/注册表单（`autocomplete="off"` 对 password 字段无效），把保存的账号密码填进 API key 和邻近邮箱字段；而 Resend API 还要求 `User-Agent`（Cloudflare Workers 的 `fetch` 不自动添加）并会校验已验证发件域名。

**修复**：密钥输入改为 `type=text` + `-webkit-text-security: disc` 掩码和显示/隐藏按钮（只有不支持该 CSS 的旧浏览器才回退 password+new-password），表单和所有字段加自动填充 opt-out；`fromEmail`/`toEmail` 改为 email 输入，启用保存与发送测试时做基本邮箱语法校验（关闭状态保留旧值，允许停用/修复，恢复旧备份不被阻塞）；Resend 请求带 `User-Agent: SubsTracker/4.0.0`，支持 `html`+`text` 双版本，失败时对未验证域名、API key 无效等给出指引。测试中样例日期用设置的时区算，不能用 UTC。

**规则**：密码管理器按字段语义（`type=password`）与表单结构猜测，不遵守 `autocomplete=off`；密钥字段不要用 password 类型或要准备更可靠的替代。外部 API 的必需请求头要核对官方文档；保存校验必须区分“可停用的旧草稿”和“可以启用的新配置”，不要让历史坏数据把自己锁在门外。另：已保存密钥是不可回显的（`********` 只是掩码，不是实际值）。不要把掩码当输入值展示或提供“显示”切换——看起来永远无效；用空值 + 占位说明已保存，输入新值后才显示切换按钮。

### 2.10 弹窗里的浮层动画会改变 scrollHeight

**现象**：新建订阅弹窗点分类下拉时，整个弹窗短暂出现滚动条/移位，动画结束才恢复。

**根因**：Combobox 的 WebGL 布帘动画 canvas 比列表多出 `PAD=80px`，超过 `.st-modal__body` 的底部约 20px，导致滚动容器 `scrollHeight` 从 591 变 611；`clip-path` 只裁剪绘制，不裁剪可滚动溢出（`overflow: clip` 带 clip margin 也同样挡不住）。这是浮层动画本身产生的溢出，不是数据或分类选项的问题。

**修复**：Select / Combobox 统一退出 WebGL，复用日历的 140ms CSS 透明度 + 4px 上移过渡；用 `cssTransition` 传入 ClothDrop 跳过 WebGL 创建；关闭过渡结束后仍调用 onHidden（若过渡中重新打开则跳过）。E2E 在点击下拉后轮询 modal body 的 `scrollHeight`，断言不增长且无 `data-cloth`。

**规则**：凡是在滚动容器内的浮层动画，都应检查打开期间容器的 `scrollHeight` / clientWidth 是否变化；不要靠裁切或 `scrollbar-gutter: stable` 掩盖溢出，去掉造成溢出的那一层。下拉优先轻量 CSS 过渡；日历已走过同样的修复。移动端邮件要同时增大字号并允许 600px 容器在窄屏为 100% 宽，不能只缩小留白。

### 2.11 修共享动画只改一个控件，用户会在第二个控件上再次遇到

**现象**：Select/Combobox 退出 WebGL 后，用户点击新建订阅的「高级日程、备注与历史」仍明显卡顿、弹窗出现横竖滚动条和位置跳动。AGY 独立复测又发现：关闭态的 DatePicker 在展开的手风琴里留下 217px 幽灵滚动区；设置页先选「全部替换」再选文件后，确认 Dialog 焦点掉到 `BODY`、Escape 失效且垂直偏心 10px；390px 日志页的 Tabs 把表格整张撑出卡片（566px 宽），右侧列被裁切而无法滚动；Tabs 自身切换仍有大尺寸 WebGL 布帘。

**根因**：上次只改了两处已知实现，没有盘点同一原语的所有活跃调用。手风琴仍是全尺寸 `ClothDrop`（canvas 以内容再加 160px 绘制，并逐帧写高度、读 `getBoundingClientRect`）；`visibility:hidden` 的 DatePicker 仍占布局，在 `.acc__body` 的 `overflow: visible` 下进入滚动容器的 overflow；Dialog 的 `pop()` 在纹理未就绪时先隐藏再异步显示，打开后立即 `focus()` 会丢焦点，根 `keydown` 监听无法接住；Tabs 的 grid item 是 `min-width: auto`，窄屏下被内容顶宽；其 canvas 与 CommandMenu / Toast 的 WebGL 同样会创建大纹理并同步布局。

**修复**：手风琴彻底移除 `ClothDrop`，用 CSS grid-row `0fr → 1fr`（180ms）和 `min-height:0` 保持布局；只在日历/Select/Combobox 真正展开时用 `:has(...)` 临时恢复 overflow，关闭的 `cal__body` 设 `display:none`；Dialog / CommandMenu / Tabs / Toast 传 `cssTransition: true` 跳过 WebGL；Dialog 用 `translateY(-50%)` 居中、Escape 挂到 `document` 并校验 `isOpen`；Tabs 的 `.tabpanel` / `.tabpanel__body` 加 `min-width: 0`，日志表格在卡片内 `overflow-x:auto`；模态滚动区加 `overflow-x: hidden` + `scrollbar-gutter: stable` 仅作纵深防御，订阅弹窗顶边按最高允许高度的居中点锚定（展开时不再整框上跳 35px）。E2E 新增 J（逐帧 scrollWidth/无 cloth、无幽灵 scrollHeight、先选模式再选文件的真实焦点链路、390px Tabs 宽度/内部滚动），G 和 D 补手机手风琴与命令菜单断言。

**第二轮复审追加**：AGY 实测发现，把 `gl` 设为 null 后 `ClothDrop.pop()`/`slide()` 在 `reduce/!gl` 分支之前早退，漏了 `token++` 与 `cancelAnimationFrame(uraf)`，所以 CommandMenu 在关闭 140ms 内重开、确认 Dialog 在 Escape 后 40ms 再 Enter 时，旧 `unpop` rAF 会把新面板的 `data-visible` 移除，出现“遮罩亮着、面板隐身、焦点掉到 BODY”。修复是把 token/取消动画/清 fadeT 移到早退之前；D 和 J 加快速重开回归。复审判定上轮全部 P1/P2 已解决，但新增这个 P2，本轮必须验证。另：0fr grid 轨道仍计入子项 padding，收起态 `.acc__inner` 的 10+13px padding 会多出 23px 空白，改为 padding 仅在 `[data-open]` 下存在并过渡；J 断言收起 item 高=38px。

**规则**：共享原语出问题时，先枚举所有活跃调用及各自生命周期（`new ClothDrop`、`ClothSheet`/`Veil` 等），逐个判断是否会进入滚动容器、弹层或焦点链，再决定轻量化/保留；「只修报障的那一个」不算修完。回归测试必须重放导致故障的**状态顺序**（如先选 restore mode、再 setInputFiles）、两个入口（新建+编辑）和两个视口（1440+390），并测量动画全过程中的 `scrollWidth`/`scrollHeight`，而非只看最终态。判断是否修干净用「是否还有 `data-cloth` / WebGL context / 每帧写读」，不要只看帧耗时（无头硬件快会掩盖结构性回归）。

## 3. 测试与 CI

### 3.1 E2E 并发与数据隔离

**现象**：两次 `npm run e2e` 同时运行时，互相清空或污染对方的 D1，表现为随机失败。

**根因**：共享端口与持久化目录；脚本在探测端口前就 `rm -rf` 了数据库目录，可能清掉正在运行的另一实例的数据。

**修复**（`a508e0e`、`scripts/e2e-server.mjs`、`playwright.config.ts`）：

- E2E 固定 `127.0.0.1:8788`，持久化目录按端口派生为 `.wrangler/e2e-<port>`，与本地开发 `.wrangler/state`、5173/8787 完全隔离。
- 启动顺序：**先探测端口是否空闲 → 再清库 → 迁移 → 启动 Worker**；端口被占用直接报错退出，而不是悄悄覆盖。
- `workers: 1`、`fullyParallel: false`；用例按 A–H 串行依赖状态（同一轮初始化→创建→操作→登出）。
- E2E 不依赖预置数据；选择器优先 role / accessible name / `data-testid`，避免像素断言；CI 通过 `E2E_SKIP_BUILD=1` 复用已构建的 `dist/`。
- 本地默认用已安装 Chrome（`PW_CHANNEL` 可覆盖），CI 用 Playwright Chromium；失败视频需要 ffmpeg（CI 的 Chromium 安装已包含，本地 Chrome 需 `npx playwright install ffmpeg`）。

### 3.2 Playwright 与 runner 系统版本

**现象**：CI 的 E2E job 在 `ubuntu-latest` 上失败，quality job 正常。

**根因**：流水线运行时 `ubuntu-latest` 已指向 Ubuntu 26.04，而 Playwright 1.57 没有对应的 Chromium 构建/系统依赖（`0df6c48` 的提交说明）。

**修复**（`0df6c48`）：两个 job 固定 `runs-on: ubuntu-24.04`，并在部署文档与开发文档记录原因；升级 Playwright 或 runner 前先验证 Chromium 可安装。

**规则**：不要依赖浮动 runner 标签；固定 runner 与关键 action 版本，并写清"为什么钉住"。

### 3.3 CI 供应链与 Secrets

- CI 只读权限 `permissions: contents: read`，不引用 Secrets；同分支并发取消旧运行；不缓存敏感文件。
- 部署工作流仅 `workflow_dispatch` 触发（不在 push/PR 自动部署），绑定 `environment: production`；**在安装依赖与构建之前**校验必需 Secrets 与 `D1_DATABASE_ID` 的 UUID 格式；只替换仍为占位值的 `database_id`，不覆盖真实配置；绝不回显 secret。
- **全部 GitHub Actions 固定到 commit SHA**（`actions/checkout`、`setup-node`、`cache`、`upload-artifact`、`cloudflare/wrangler-action`），并在注释里标出对应主版本；tag 可被移动，SHA 不会。
- `quality` job 增加 `npm run audit:prod`（`npm audit --omit=dev --audit-level=high`）：**生产依赖必须 0 漏洞**才允许合并；`wrangler`/`vitest` 等开发工具链的 dev-only 公告不阻塞 CI，但要在部署文档"已知限制"里说明，并作为 [ROADMAP](../ROADMAP.md) 的升级项跟踪，不能装作不存在。
- 部署工作流在 `wrangler deploy` 前可选执行远端 D1 迁移（`run_migrations` 输入，默认开启）；关闭时由操作者自行保证已迁移。

### 3.4 别把产品 bug 当 flake

E2E 用例 C 的偶发失败最终定位到两个真实产品问题（焦点抢占 + 帧数计时），不是测试本身。**重试只能掩盖问题**：CI 重试保持 `CI ? 1 : 0`，并保留失败 trace/video/screenshot 用于定位；遇到间歇失败先看视频/轨迹，再决定改代码还是改测试。修完后最好能在本地通过"降帧/并行/重复运行"复现验证。

### 3.5 测试基线与文档同步

当前基线：Vitest **15 个文件 / 139 个用例**（`tests/domain` 5 文件、`tests/worker` 7 文件、`tests/acceptance` 2 文件、`tests/client` 1 文件）；Playwright **10 个用例**（A–J）。测试数量会随审计修复继续增长：**以 `docs/development.md` 的"当前基线"和 CI 输出为准**；增删测试时同步更新该处与 `CHANGELOG.md`。README 不再硬编码测试数量，避免文档多处漂移。CI 是最终事实来源。

### 3.6 本地 SQLite ≠ 生产 D1：LIKE 与查询预算

第二轮后端审计指出两处只有生产 D1 才会暴露的问题：

- **LIKE 模式 50 字节上限**：`q` 直接拼成 `%q%`，本地 SQLite/MockD1 对 60 字节查询照常工作，生产 D1 会报错 → 500。修复：路由按 UTF-8 截断到 48 字节（留 2 字节给 `%`），并用"48 字节名称 + 60 字节查询仍能命中"回归测试固定。
- **Workers Free 每次调用 50 次 D1 查询**：调度器基础约 7 次，每条触发提醒约 2–3 次，约 12–15 条单渠道触发提醒即触顶；超出后可能跳过订阅或缺少运行记录。短期在部署文档写明预算与应对（Paid / 减少偏移与渠道），中期在 ROADMAP 做查询批量化；同时把汇率请求也加了 `redirect: "manual"`、响应上限与键值校验。

**规则**：涉及 SQL 方言/平台限额的代码路径，要查平台文档并写"生产约束"测试或至少断言截断/上限逻辑；文档写清免费额度边界，不要笼统承诺"免费额度够用"。

## 4. 流程

这次交付的节奏可以复用的部分：

1. **先审计/挑战者评审**：按"可复现证据 + 影响"定级，不凭猜测改代码；独立复核（pre-PR review、独立安全/前端审计）尽量与实现者分离。
2. **按严重级修复**：先 P0/P1（认证、SSRF、数据一致性、恢复），再体验/打磨；每个修复配一条能复现问题的回归测试（`tests/worker/backend-regressions.test.ts`、`tests/worker/ssrf-hardening.test.ts`、`tests/acceptance/challenger-regressions.test.ts` 或对应领域测试）。
3. **真浏览器 E2E**：用户可见流程用 Playwright 跑真实 Worker + 构建产物 + 隔离 D1；E2E 也承担"发现产品 bug"的职责。
4. **CI 门禁**：`audit:prod` → `typecheck` → `npm test` → `build` → `npm run e2e`；部署单独走手动工作流。
5. **复核与 CI 反馈后的二次修复**（`a508e0e`、`0df6c48`、`ca74fbe`、`c8b5fef`）：pre-PR 复核、CI runner 与 E2E 偶发失败暴露的问题分别单独提交，并在 CHANGELOG 记录。
6. **安全加固与审计并行**：CSP/HSTS/响应头、请求上限、setup 限流、CI 依赖审计与 SHA 固定等加固落地后，立刻回写 README/架构/API/部署/复盘，避免"代码已修、文档还在说没有"；独立审计（后端/前端）的发现记入 CHANGELOG 的当前版本并逐项补回归测试。
7. **文档对账**：行为、限制、测试数量与 CI 配置在同一轮更新；不把旧设计稿里的"计划"写成"已实现"。
8. **保持 PR 聚焦**：重构、新功能、格式化分开；不混入无关改动，便于 review 与回滚。

**第二轮独立审计（按 P0/P1/P2 定级，无 P0）**：在第一轮交付并开启 PR 后，再用两个只读 subagent 分头审查后端/基础设施与前端/UX，要求"每条发现给可复现步骤/行号，并如实声明未验证项"。结果没有 P0，但各有 1 条 P1（ID HTML 注入、PATCH/同毫秒并发）与一批 P2；修复后再跑一轮独立复核，把"文档漂移"也作为审查对象。经验：审计报告里的"verified solid"与"doc drift"同样有价值；修复要连带更新测试、E2E、CHANGELOG/ROADMAP/lessons 与文档计数，否则下一轮审计又会报文档不一致。

### 4.1 首次部署 Cloudflare Worker（2026-12-14 生产上线）

- **先 DNS 后绑定域名**：`742389.xyz` 原有一条 proxied `CNAME → lady.ns.cloudflare.com`，访问返回 `403` / Error 1000（DNS points to prohibited IP）。`custom_domain = true` 只负责创建 Worker 记录，不会先替你清理冲突记录；先删旧记录再部署，Cloudflare 随后自动生成 `Worker` 记录与证书（本次证书由 Google Trust Services 签发，约 1–2 分钟生效）。
- **`routes` 与 `workers_dev` 的隐式关系**：只声明 `custom_domain` 路由时 Wrangler 会关闭 workers.dev，首次部署后 `...workers.dev` 请求返回 1042；显式 `workers_dev = true` 并再部署一次后恢复。新建的 workers.dev 路由还有约 1–2 分钟传播窗口，首查 1042 不要误判为失败。
- **OAuth scope 会过期/缺失**：本机旧 wrangler OAuth 凭据刷新返回 400，且 scope 缺少 `d1:write`；重新 `npx wrangler login`（在电脑浏览器完成授权）后拿到完整 scope，`d1 create` 与部署才成功。GitHub Actions 使用 API Token 时，自定义域名还需要 `Workers Routes:Edit` 与 `Zone:Read`，不能只给 Scripts/D1。
- **初始化窗口**：Worker 一旦可公开访问，`/api/auth/setup` 就是先到先得。部署后应第一时间 `wrangler secret put BOOTSTRAP_ADMIN_PASSWORD`（支持 stdin 管道）并访问 `/api/auth/session` 触发 bootstrap，用管理员登录验证后再 `wrangler secret delete`；否则初始化表单会暴露在公网，可能被扫描器抢占。
- **真实送达要验证到"消息"层**：渠道测试返回 `ok: true` 只证明请求成功；本次用 ntfy 随机主题，再用 `https://ntfy.sh/<topic>/json?poll=1` 实际拉到测试消息才确认端到端送达。渠道测试本身不写 `delivery_logs`，只有调度期发送才写投递日志。
- **生产 Cron 只有整点自然触发；临时改 cron 有传播延迟**：Cloudflare 没有公开的手动触发生产 Cron API；`wrangler dev --test-scheduled` 只能验证本地/开发路径。本次把生产 trigger 临时改为 `* * * * *`（PUT 成功）后，约 4 分钟才出现首次运行；恢复 `0 * * * *` 后旧配置仍继续传播到约 15:48Z（共 12 次运行，随后确认停止）。好处是实地验证了 `scheduled → D1 → ntfy` 的超时/429 重试与“成功后写去重键”行为（第 4 次成功，之后全部 deduped）；代价是需清理测试日志并等待收敛。想快速验证逻辑用本地；生产确认可等自然整点，或接受临时提前触发的清理成本。
- **HTTP → HTTPS 是 zone 级开关**：Worker 发的 HSTS 只出现在 HTTPS 响应里，首次访问仍可能走 HTTP。在 Dashboard → SSL/TLS → Edge Certificates 打开 Always Use HTTPS（本次开启后几秒生效，HTTP 返回 301）；改完等几秒再验证，别把传播延迟当成配置失败。
- **Cloudflare 默认注入的 Web Analytics 会撞上严格 CSP**：免费 zone 可能默认开启 Web Analytics 自动注入，边缘在 HTML 里插入 `static.cloudflareinsights.com/beacon.min.js`，被本项目的 `script-src 'self'` 拦截（页面功能正常，但控制台报 CSP 错误、请求失败）。部署后用无头/真实浏览器检查 console 可发现；本项目选择在 Web Analytics → Manage site 把 RUM 设为 **Disable**，而不是放宽 CSP。
- **仓库占位 ID 与手动部署**：`database_id` 保持占位让 CI 注入；本地手动部署要在工作区临时写入真实 ID，部署后还原占位再提交。不要为了"以后方便"把真实 DB ID 提交进仓库，否则部署 workflow 的占位校验会拒绝运行。

## 5. 防复发检查清单

### 安全改动

- [ ] 用户提供的 URL：协议、主机、IP 字面量/解析、逐跳重定向、超时、响应大小是否全覆盖？跨源重定向是否剥离凭据/自定义头？
- [ ] 多步写操作是否原子/CAS？失败路径是否会留下半成品？
- [ ] 密钥/令牌是否只写、掩码、日志脱敏（含变体）且脱敏在截断前？
- [ ] 恢复/导入是否整批校验（含 SSRF、引用、类型、范围、旧数据兼容）？空替换是否需要显式确认？
- [ ] 安全"吊销/清理"动作是否验证调用者身份？错误码是否区分（如 `UNAUTHORIZED` vs `INVALID_PASSWORD`）？
- [ ] 未认证/昂贵路径是否有早退、限流与请求体/字段上限（如已初始化时 setup 先返回 409 再限流、10 MB JSON 上限、`/api/notify` 字段上限）？
- [ ] 响应头是否覆盖 SPA/静态资源与 API（CSP、XFO、HSTS 仅 HTTPS、`Permissions-Policy`、CORP、`nosniff`、`no-referrer`、`no-store`）？新脚本是否外置以保持 `script-src 'self'`？有没有把放宽的 CSP 指令写进文档？
- [ ] 文档中的"已实现"是否逐条有代码与测试对应？残余风险是否如实列出？
- [ ] 是否同步更新 `docs/architecture.md`、`docs/api.md`、`docs/deployment.md` 与 `[Unreleased]`？

### 前端改动

- [ ] 新交互/颜色/焦点改动在深色+浅色、1440+390 下各看一遍；对比度用数值验证
- [ ] 新增开关/图标按钮有可访问名称；自定义弹层背景 inert、tooltip 关闭态不占布局
- [ ] 初始加载失败有重试态（不要复用登录态）；弹窗级快捷键在所有焦点位置生效
- [ ] 中文界面不泄漏原始英文服务端/适配器错误；技术细节留在活动日志

- [ ] 弹窗：原生 dialog 焦点恢复、异步内容加载不抢焦点、嵌套弹层不叠加、手机端全屏/滚动锁？
- [ ] 样式：是否用 `:where()` 避免包装层覆盖组件变体？明暗主题与所有变体都看过？
- [ ] 带原生引擎的组件：语言切换/重渲染后监听器是否还在？受控值同步是否打断用户操作？
- [ ] i18n：所有可见文案/`aria-label`/`title`/`placeholder` 走字典？`zh` 是否覆盖 `en`？错误是否存 key/对象而非已翻译字符串？EN→中文→EN 实际切过？
- [ ] 手势/动画：阈值是否基于墙钟时间？低帧率、无头浏览器、键盘路径是否可用？
- [ ] 键盘/可访问性：快捷键在输入框/弹窗内是否按预期禁用？Tab/焦点顺序、`aria-*` 是否跟随语言？
- [ ] 移动端（390×844）：底部导航、卡片列表、无横向溢出、弹窗按钮可达？

### 测试与 CI 改动

- [ ] 涉及 D1/SQLite 方言、平台限额、并发、字节长度的路径有专门回归（不只在本地 SQLite 通过）
- [ ] 新增错误分支测试：恢复内部错误、请求体分块/多字节超限、同毫秒重复提交
- [ ] 涉及租户/用户数据 ID 的恢复/导入必须限制字符集并做 HTML 转义回归

- [ ] 修 bug 有能复现的回归测试；领域逻辑放 `tests/domain`，路由/调度放 `tests/worker`，关键流程放 `tests/acceptance`，用户交互放 `e2e/`。
- [ ] 新增 SQL 形态是否同步更新 `tests/worker/mock-d1.ts` 并有覆盖？
- [ ] E2E 是否隔离端口与持久化目录？是否先探测端口再清库？是否依赖预置数据？
- [ ] 是否在低帧率/重试/重复运行下验证过间歇失败？是否看过 trace/video 再判定为 flake？
- [ ] CI 是否保持最小权限、无 Secrets 泄露、全部 action 固定 SHA、runner 固定版本；是否跑 `npm run audit:prod`（生产依赖 0 漏洞），dev-only 公告是否在文档与 ROADMAP 中说明？
- [ ] 测试数量变化是否同步 `docs/development.md` 与 `CHANGELOG.md`（README 不再硬编码测试数量）？
- [ ] 新增错误码/限制是否同步前端错误映射、i18n 与 API 文档？

### 部署与运维

- [ ] 绑定自定义域名前是否清理了目标主机名上冲突的 A/AAAA/CNAME？`routes` / `workers_dev` 是否明确，部署输出是否列出预期入口？
- [ ] 生产 Edge：Always Use HTTPS、TLS 版本、HSTS/CSP 等是否用 `curl` 实际验证（含 HTTP 301 与 API `no-store`）？
- [ ] 首次部署是否先设 `BOOTSTRAP_ADMIN_PASSWORD` 并在初始化后删除？管理员凭据是否只在本地忽略文件/密码管理器？
- [ ] 是否等过一次真实整点 Cron，核对 `scheduler_runs`、`delivery_logs` 与渠道实际收件（而非只看测试按钮）？
- [ ] 验证用的测试订阅、测试渠道、下载的备份文件是否清理？Worker 与 D1 是否无遗留旧记录/旧 CNAME？

### 文档与流程

- [ ] 行为变化是否同时更新对应文档与 `[Unreleased]`？
- [ ] 是否新增了需要记录的"踩坑"条目？检查清单是否需要补一项？
- [ ] PR 是否聚焦、描述写清"改了什么/怎么验证/影响面"？

## 6. 如何继续积累

- **每次审计、事故或非平凡 bug 修复后**，在本文件对应章节追加一条：**现象 → 根因 → 修复（文件/commit）→ 防复发措施**；不需要长篇大论，3–6 行即可。
- **发版回顾时**：把 `[Unreleased]` 中值得记住的修复沉淀到本文件；检查清单里过时的项删掉、新坑补上。
- **PR 模板 / 贡献指南**中的安全、i18n、测试检查项与本文件保持一致，不重复维护两套规则。
- **只写真实发生过的事**：未验证的猜测标注为"待验证"或先做实验；不要把"计划"写成"教训"。
- 相关文档：[CHANGELOG](../CHANGELOG.md) · [ROADMAP](../ROADMAP.md) · [贡献指南](contributing.md) · [架构](architecture.md) · [部署与安全限制](deployment.md#安全加固与已知限制)
