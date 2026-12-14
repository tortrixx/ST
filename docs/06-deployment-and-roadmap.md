# 06 — 部署运维手册、免费额度测算与演进路线图

> 本文档面向**个人零成本自托管**与**生产环境长期运行**两类场景，提供 Cloudflare Free Tier 资源精算、Wrangler 部署与 Secrets 引导规范、D1 备份恢复 Runbook、CI/CD 流水线以及分阶段演进路线图。

---

## 1. 个人免费额度精算 vs. 生产环境配置

### 1.1 Cloudflare Free Tier 容量核验（个人使用 $0/月）

| 资源项 | Cloudflare Free Tier 限额（参考） | 个人部署实际消耗（~50 条订阅、2 渠道） | 裕度评估 |
|---|---|---|---|
| **Workers Static Assets** | 静态资源请求**不计入** Worker CPU/调用配额 | 页面加载与 JS/CSS 资产由边缘直出 | 极充裕 |
| **Workers API + Cron 请求** | 100,000 次请求/天（CPU 10ms/请求） | 24 次 Cron/天 + 日常几十次 API 访问（< 500 次/天） | **< 0.5%** 额度 |
| **Cron Triggers** | 免费计划支持至少 3 个 Cron Triggers | 仅使用 **1 个**（`0 * * * *`） | 满足 |
| **Cloudflare D1 存储** | 5 GB / 数据库 | 50 订阅 + 1,000 条保留日志 < 2 MB | **< 0.1%** 额度 |
| **Cloudflare D1 读写行** | 500 万行读/天、10 万行写/天 | 每小时 Cron 扫描约 50 行订阅 + 少量日志写入与裁剪 | **< 1%** 额度 |

### 1.2 个人环境 vs. 生产环境关键差异

| 配置维度 | 个人部署 | 生产部署 |
|---|---|---|
| **访问域名** | `https://substracker.<subdomain>.workers.dev` | 自定义域名 + Cloudflare Proxied HTTPS |
| **初始化密码管理** | 首次打开 Web UI `AuthGate` 手动创建 | 可通过 `BOOTSTRAP_ADMIN_PASSWORD` 无人值守注入，首次登录后删除该 Secret |
| **访问控制加固** | PBKDF2-SHA256 + `HttpOnly` Cookie + SSRF 防护 | 叠加 Cloudflare WAF Rate Limiting（保护 `/api/auth/login` 与 `/api/notify`）或 Cloudflare Access |
| **通知渠道密钥** | 存于 D1，定期导出含密钥加密备份 | 同样存于 D1，导出备份建议关闭 `includeChannelSecrets` 或离线加密保管 |

---

## 2. 完整部署与 Secrets 运维流程

### 2.1 前置环境与数据库初始化

```bash
# 1. 登录 Cloudflare CLI
npx wrangler login

# 2. 创建远程 D1 数据库（记录返回的 database_id）
npx wrangler d1 create substracker-db
```

将输出的 `database_id` 填入 [`wrangler.toml`](../wrangler.toml)：

```toml
[[d1_databases]]
binding = "DB"
database_name = "substracker-db"
database_id = "<替换为真实 UUID>"
migrations_dir = "migrations"
```

### 2.2 执行 D1 迁移与构建发布

```bash
# 1. 对远程 D1 执行建表迁移（migrations/0001_init.sql）
npx wrangler d1 migrations apply substracker-db --remote

# 2. 运行类型检查、自动化测试与前端构建
npm run typecheck
npm test
npm run build

# 3. 发布 Single Worker + dist/ Static Assets + Hourly Cron
npx wrangler deploy
```

### 2.3 `BOOTSTRAP_ADMIN_PASSWORD` 安全引导规范

在无头/自动化流水线首次部署时，可通过 Wrangler Secret 注入初始管理员凭证，避免未初始化窗口期被他人抢注 `/api/auth/setup`：

```bash
# 可选：自定义初始用户名（默认 admin）
npx wrangler secret put BOOTSTRAP_ADMIN_USERNAME
# 必填（若启用引导）：强随机管理员密码
npx wrangler secret put BOOTSTRAP_ADMIN_PASSWORD
```

安全不变量（见 `src/worker/auth/middleware.ts`）：
- `ensureBootstrapFromEnv()` 仅在 `setup_completed !== 'true'` **且** `admin_password_hash` 不存在时执行一次原子写入（`tryBootstrapAdmin`）。
- 初始化完成后，即使在面板改密，再次触发也不会被环境变量覆盖；**建议在确认首次登录成功后执行 `npx wrangler secret delete BOOTSTRAP_ADMIN_PASSWORD`**，做到运行期零明文秘密残留于 Worker 环境变量。

---

## 3. D1 迁移、JSON 备份与灾备 Runbook

### 3.1 应用内 JSON 备份与恢复（推荐日常使用）
- **导出**：进入 `Settings → Backup & Restore`，点击 `Export JSON backup`（默认 `GET /api/backup?includeChannelSecrets=0` 不含渠道密钥；迁移环境时可勾选 `Include notification channel secrets in export`）。导出载荷始终剔除 `admin_password_hash`、`jwt_secret` 与 `third_party_token_hash`。
- **合并恢复（`mode: 'merge'`）**：按 ID Upsert 订阅、流水与渠道；若导入 JSON 中的渠道密钥为空或掩码，则自动保留当前数据库已有密钥。
- **全量替换（`mode: 'replace'`）**：先清空 `payment_records`、`subscriptions`、`notification_channels`、`reminder_dedupe` 再原子写入；后端强制防空保护（无 `allowEmpty: true` 拒绝空替换），前端额外弹出 `Dialog` 二次确认。所有校验（含渠道 URL 的 SSRF 安全校验，命中即返回 `400 SSRF_BLOCKED`）均在 `db.batch()` 之前完成，失败即整批拒绝。

### 3.2 D1 底层快照备份与导出（CLI）

```bash
# 导出远程 D1 完整 SQL 快照
npx wrangler d1 export substracker-db --remote --output="./backup-$(date +%F).sql"

# 查看 D1 迁移状态
npx wrangler d1 migrations list substracker-db --remote
```

---

## 4. CI/CD 自动化流水线模板（GitHub Actions）

以下流水线可直接落地于 `.github/workflows/deploy.yml`：

```yaml
name: Verify and Deploy SubsTracker

on:
  push:
    branches: [main]
  pull_request:

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run typecheck
      - run: npm test
      - run: npm run build

  deploy:
    needs: verify
    if: github.ref == 'refs/heads/main' && github.event_name == 'push'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run build
      - name: Apply D1 Migrations
        uses: cloudflare/wrangler-action@v3
        with:
          apiToken: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          accountId: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
          command: d1 migrations apply substracker-db --remote
      - name: Deploy Worker & Static Assets
        uses: cloudflare/wrangler-action@v3
        with:
          apiToken: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          accountId: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
          command: deploy
```

---

## 5. 可观测性与日志留存策略

1. **自动留存裁剪（`pruneOldLogsAndDedupe`）**：每次 Cron 运行结束自动执行原子批处理清理，防止 D1 无限膨胀：
   - `reminder_dedupe`：删除 `expires_at < now` 的过期去重键。
   - `delivery_logs`：仅保留**最近 30 天**且不超过**最新 1,000 条**记录。
   - `scheduler_runs`：仅保留**最近 30 天**且不超过**最新 500 条**记录。
2. **实时运行排障**：
   - 应用内：`Activity Logs` 页面直接查看 `Delivery Logs`（含 `redactSecrets` 脱敏后的错误原因与 240 字符 HTTP 响应摘要）和 `Scheduler Runs`。
   - 命令行实时尾随日志：`npx wrangler tail --format pretty`。
   - 本地触发 Cron 调试：在 `wrangler dev --local --test-scheduled` 下请求 `GET http://127.0.0.1:8787/__scheduled?cron=0+*+*+*+*`。

---

## 6. 分阶段演进路线图（Roadmap）

| 阶段 | 目标与范围 | 关键交付项 |
|---|---|---|
| **Phase 1（已完成基线）** | 完整架构重构、领域引擎、D1 全栈实现与文档集 | `src/domain/*`、`migrations/0001_init.sql`、`src/worker/*`、React 19 + FabricKit 4 视图前端、8 个测试文件共 47 个自动化测试通过（22 领域 + 10 Worker + 15 端到端/回归）、`README.md` + `docs/01`–`06` |
| **Phase 2（体验与渠道增强）** | 进一步降低人工录入成本与移动端操作密度 | 1) 利用已安装的 FabricKit `Drawer` 组件为移动端（`<640px`）提供底部手势抽屉；<br>2) CSV / Wallos / Apple 账单导入向导；<br>3) 单订阅级别通知渠道路由过滤（指定某订阅仅发 Bark/Telegram） |
| **Phase 3（预算管控与团队扩展）** | 从个人记账演进到小团队 SaaS 资产台账 | 1) 结合已安装的 FabricKit `ProgressRing` 实现月度预算水位警戒线；<br>2) 多成员只读/编辑角色（`users` 表 + RBAC 中间件）与 Webhook 签名校验；<br>3) D1 多周期账单归档与年度财务报表导出（CSV/PDF） |
