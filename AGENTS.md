# Agent 协作约定

> **作用域**：以下“主 Agent”流程只适用于 DeepSeek 主 Agent 会话。由 `agy` 启动的独立审查 Subagent 是审查角色：不得执行本文件的“发起审查 / 修复源码 / 补测 / 复审”指令，不得修改、创建或删除文件，也不得再次调用 `agy`；只按当次只读审查提示词工作。

本仓库采用 DeepSeek + AGY 的双模型协作机制：**DeepSeek 是主 Agent**，负责需求分析、代码实现、任务调度、问题修复与最终交付；本地 Antigravity CLI（`agy`）只作为**独立审查 Subagent**，不直接修改业务源码。

## 何时调用 AGY

在以下情况、最终交付前主动发起独立审查：

- 新功能或重要行为变化；
- 复杂重构、跨模块改动；
- 安全敏感代码（认证、权限、输入校验、脱敏、SSRF、CSP、调度与数据一致性等）；
- 上述修复后的复审。

错别字、纯文案等极小改动可以不调用，但交付时要说明原因。默认做 1–3 轮“审查 → 核实 → 修复 → 复审”，避免无意义的循环和过度工程化。

## 调用规范

1. 开始前确认本机 CLI 参数：`agy --help`；使用非交互的 `agy -p`（`--print`）模式，并在仓库根目录运行。`-p` 必须带提示词参数（当前 CLI 不支持纯文本 stdin）。
2. 不要使用 `--dangerously-skip-permissions`，也不要把 `--mode plan` 当作只读沙箱。`-p` 模式下未获许可的工具会被直接拒绝并中断本轮。使用 `--disable-slash-commands --sandbox`、通过 `--settings` 传入**本次会话专用**的只读命令 allow 规则，并按 [docs/agy-review.md](docs/agy-review.md) 的 `mktemp` 命令骨架在仓库外创建临时 settings / prompt / 输出文件（权限 600，结束后删除）。只放行本次所需的只读命令前缀（如 `command(git diff)`、`command(npm run typecheck)`）；不要出现 `command(git)` 或放行写盘 / 自动批准的命令。权限被拒时只补最小只读命令前缀；检查 stdout 非空且 stderr 没有权限报错，无输出的调用不算完成审查。
3. 审查请求必须包含：**用户原始需求、项目路径、审查范围与必要约束**。让 AGY 自己阅读相关源码、Git Diff 和测试用例并验证；不要把主 Agent 的审查结论或倾向提前告诉它，避免认知锚定。调用前检查工作树与审查范围的差异（含未跟踪、未暂存、已暂存和已提交：`git status --short`、`git diff`、`git diff --cached`、`git show`、`git diff <base>...HEAD`），确认不会把敏感内容交给它；若本机有 `.dev.vars`、`.wrangler/` 等被忽略文件，另查 `git status --ignored --short` 或改用干净 worktree。
4. 不得向 AGY 传递密钥、token、Cookie、`.env*`、`.dev.vars*`、`*.local`、`.wrangler/`、本地 SQL / 备份导出内容或生产数据；不得要求或允许它部署、写生产数据、推送或做破坏性操作。提示词与原始输出都保存在仓库外，使用受限临时文件并在用完后删除，不要提交。
5. 要求每项发现包含：严重度（P0–P3）、已确认或待验证、`文件:行号`、原因与影响、复现条件/证据、修复建议。严重度口径、提示词模板与完整流程见 [docs/agy-review.md](docs/agy-review.md)。

## 闭环与门禁

- 逐项核实 findings，不盲从；确认的问题修复并补回归测试，不采纳的写明理由。不要为了审查意见引入无关重构或新依赖。
- 主 Agent 在修复后、复审与交付前执行：`npm run audit:prod`、`npm run typecheck`、`npm test`、`npm run build`；UI 改动加 `npm run e2e`。`--sandbox` 下不运行 `audit:prod`（无外网）、`build`（写 `dist/`）和 `e2e`，由主 Agent 在沙箱外验证，AGY 将其列为未覆盖范围。
- 关键修复后，用当前 diff 再次调用 AGY 复审：确认原问题是否解决、是否引入新问题。
- 不得通过删除测试、降低断言标准、忽略异常或绕过安全检查来让测试通过。
- 已确认的 P0/P1（高危安全漏洞或严重功能缺陷）解决前不得交付；P2/P3 逐项决定，不修要记录理由与剩余风险。
- AGY 调用失败、权限被拒、测试无法运行或审查未完成时，必须明确说明，不得伪造审查结果。
- 最终汇报包含：**实际调用次数、发现的问题与处理情况、测试结果、剩余风险、交付结论**。

AGY 的结论是建议，不替代主 Agent 的独立判断、CI、现有测试或人类 review；未经明确授权不执行生产部署或数据写入。
