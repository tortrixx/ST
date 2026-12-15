# AGY 独立审查

本仓库使用 **DeepSeek 主 Agent + 本地 Antigravity CLI（`agy`）独立审查 Subagent** 的协作流程。主 Agent 对需求分析、实现、任务调度、修复与交付负责；AGY 只负责审查、验证和提出建议，不直接修改业务源码。

## 何时必须调用

关键功能实现、复杂重构、安全敏感代码修改，以及最终交付前，都要主动调用 AGY。安全敏感改动包括认证、权限、输入校验、脱敏、SSRF、CSP、Cron 调度与数据一致性。修复关键问题后还要复审。

错别字、纯文案等极小改动可以跳过，但最终说明要写明。默认做 1–3 轮“审查 → 核实 → 修复 → 复审”；如果新一轮只是在重复同样的问题，就停止循环。

## 审查范围

要求 AGY 主动质疑现有实现，通过源码分析、实际测试和可复现证据验证；不要接受空泛的优化建议。重点检查：

- 功能正确性、业务逻辑与需求实现是否完整；
- 潜在 bug、边界条件、异常处理与并发问题；
- 安全漏洞、权限控制、输入校验与敏感数据泄露；
- 性能瓶颈、资源浪费及不合理的实现方式；
- 架构设计、代码质量与长期可维护性；
- 测试覆盖盲区、回归风险，以及现有测试没有发现的问题。

每项发现须包含：严重度、`文件:行号`、问题原因、影响、复现条件/实际证据、修复建议，并标注**已确认**或**待验证风险**；没有发现时也要明确说明。

严重度口径：P0 为必须立即阻断的严重漏洞或数据损坏；P1 为已确认的高危安全问题、严重功能缺陷或核心数据一致性问题；P2 为普通 bug、边界问题、重要测试盲区或维护性问题；P3 为低风险改进。已确认的 P0/P1 必须修复并复审，未解决不得交付；P2/P3 由主 Agent 核实后逐项决定，不修要写明理由与剩余风险。

## 调用前准备

1. 先确认本机 CLI 参数：`agy --help`。使用 `agy -p`（`--print`）非交互模式，在仓库根目录运行。`-p` 需要提示词参数，不能依赖纯文本 stdin。
2. **不要把 `--mode plan` 当作只读模式，也不要使用它发起审查。** 它会在 prompt 前展开 `/plan` 系统指令、要求创建 plan artifact；与 `--disable-slash-commands` 同用时 CLI 会直接提示 plan has no effect。也不要使用 `--dangerously-skip-permissions`。
3. 非交互 `-p` 模式无法弹出权限确认：未被允许的 tool 会被 auto-deny，stderr 会提示 `no output produced`，命令仍可能 exit 0。这不代表审查通过。通过 `--settings` 传入**本次会话专用**的只读命令 allow 规则，并用 `--sandbox` 做终端限制。示例权限文件（放在仓库外临时目录；按当次审查缩小）：

   ```json
   {
     "permissions": {
       "allow": [
         "command(git status)",
         "command(git diff)",
         "command(git log)",
         "command(git show)",
         "command(git ls-files)",
         "command(git ls-tree)",
         "command(git rev-parse)",
         "command(git grep)",
         "command(rg)",
         "command(npm test)",
         "command(npm run typecheck)"
       ]
     }
   }
   ```

   示例中的 git 都是只读子命令，不要使用 `command(git)`、`write_file` 或通配权限；遇到权限拒绝时只补具体只读命令。实测 `--sandbox` 内 `npm test` / `npm run typecheck` 可通过；`npm run audit:prod` 因沙箱无外网而失败（403），`npm run build` 会写入 `dist/`。这两项（以及 E2E）由主 Agent 在沙箱外执行，AGY 将其列为未覆盖范围。`--sandbox` 不是文件隔离，工作区文件仍可读；调用前预检与只提供脱敏 diff 仍然是必要步骤。`--settings` 与全局权限的合并语义可能随 CLI 版本变化（本次日志只显示传入的 allow 列表）；如果本机全局配置放行了更宽的命令，改用干净的临时 worktree，或在该版本支持的 `permissions.deny` 中拒绝写入工具。

   使用 `mktemp -d` 创建权限 700 的仓库外临时目录（`umask 077` 下目录内文件为 600），把提示词与 settings 写入其中，并从该目录读取输出：

   ```bash
   umask 077
   tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/substracker-agy.XXXXXX")"
   # 将提示词写入 "$tmp_dir/prompt.md"，将上面的权限示例写入 "$tmp_dir/settings.json"
   agy --print-timeout 15m --disable-slash-commands --sandbox \
     --settings "$tmp_dir/settings.json" \
     -p "$(cat "$tmp_dir/prompt.md")" \
     > "$tmp_dir/review.out" 2> "$tmp_dir/review.err"
   ```

   `-p` 的参数会在进程列表中可见，因此提示词绝不能写入密钥、生产凭据或其他敏感数据。检查 `review.out` 非空且 `review.err` 没有权限拒绝或错误；确认输出后删除临时目录（`rm -rf "$tmp_dir"`），不要提交。如果 stdout 为空或出现权限报错，这次没有审查结果：按 stderr 加一条最小只读 allow 规则后重试（或缩小为静态源码审查），并在汇报中计入这次失败尝试。
4. 准备独立的审查提示词（仓库外临时文件）：
   - **用户原始需求原文**，不要只写自己的总结；
   - 项目路径、分支、commit 与审查范围（相关路径、`git diff <base>...HEAD`；必要时把 diff 保存到临时文件并给出路径）；
   - 必须遵守的约束与已运行的验证（如有）；
   - 要求 AGY 自己读取源码、Git Diff 与测试；可在 allow 范围内运行只读验证命令，并把没有运行的部分列为未覆盖范围。
5. 调用前检查工作树与审查范围的差异（含未暂存、已暂存与已提交）：`git status --short`、`git diff`、`git diff --cached`、`git diff <base>...HEAD`，确认没有把本地凭据、临时配置或备份带入审查。`git status` 不显示被 `.gitignore` 忽略的敏感文件；如果本机存在 `.dev.vars`、`.wrangler/` 等，可用 `git status --ignored --short` 确认，或改用干净的 `git worktree` / `git archive` 副本发起审查。**绝不能传给 AGY**：密钥、token、Cookie、`.env*`、`.dev.vars*`、`*.local`、`.wrangler/` 内容、本地 SQL 或备份导出，以及生产数据。不要让 AGY 部署、写生产数据、推送或做破坏性操作。
6. **不要把主 Agent 的审查结论或倾向提前告诉 AGY**，避免认知锚定。只给需求和约束；复审时加入上一轮 finding 原文与当前 HEAD，但不要先断言“已修复”。

## 提示词模板

````text
你是本项目的独立代码审查 Subagent。主 Agent 已完成初步实现；请独立审查，不要假设实现正确。
AGENTS.md 是主 Agent 的指令；你只执行本提示词中的只读审查任务，不要发起 AGY 审查，也不要修复或提交代码。

原始需求（原文）：
<粘贴用户原始需求>

项目路径：<absolute/path/to/repo>
审查版本：<branch / commit / working tree>
审查范围：
- <相关路径、模块或文件>
- 以 git diff <base>...HEAD 与当前工作树为准，并阅读相关源码与测试

约束：
- 只读审查：不要修改、创建或删除仓库中的任何文件；不要提交、推送、部署或写入数据库；不要调用生产服务。
- 不要读取或输出 .env*、.dev.vars*、*.local、.wrangler/、密钥文件、Cookie、本地 SQL/备份或生产数据。
- 只执行下方「本次允许的只读命令」中列出的命令；不在列表里的验证列为未覆盖范围，不要尝试绕过权限。
- 不要根据作者说明假设实现正确。用源码、Git Diff、测试或实际命令结果作为证据。
- 每项发现都必须给出：严重度（P0–P3）、已确认/待验证、文件:行号、原因、影响、复现条件或实际证据、建议修复。
- 不要给泛泛的优化建议；区分已确认问题与待验证风险。没有问题就明确说没有。

请重点检查：功能正确性与需求完整性；潜在 bug、边界、异常和并发；安全漏洞、权限、输入校验和敏感数据泄露；性能与资源；架构与可维护性；测试盲区与回归风险。

本次允许的只读命令：<从本次 --settings 的 permissions.allow 原样列出>

请报告实际运行的验证命令与结果、未覆盖的验证范围，最后给出门禁结论（可交付 / 修复后交付 / 不可交付）。
````

复审时沿用同一模板，加入上一轮 finding 原文和当前 HEAD；不要先断言“已修复”。请 AGY 逐项确认原问题是否解决，并检查是否引入新的问题。

## 核实与闭环

1. 主 Agent 完成初步实现和自测。
2. 调用 AGY 获取独立审查结果，原始输出保存在仓库外临时文件；用后删除，不提交。
3. 逐项核实 findings，可通过源码、测试或复现步骤独立确认；不要盲从，也不要不看理由就拒绝。
4. 修复确认的问题并补回归测试；不采纳的 finding 写明理由。不要为此引入无关重构或依赖。
5. 执行仓库门禁：`npm run audit:prod`、`npm run typecheck`、`npm test`、`npm run build`；UI 改动加 `npm run e2e`。AGY 未覆盖的验证由主 Agent 补齐。
6. 关键修复后再次调用 AGY 复审。
7. 最终汇报：实际调用次数（包含失败/无输出的尝试）、发现的问题及处理、测试结果、剩余风险、交付结论。若 AGY 不可用、调用失败、权限被拒或审查未完成，也必须如实说明。

审查建议不替代主 Agent 的判断、CI、现有测试或人类 review。未获明确授权不执行生产部署或数据写入。

## 质量门禁

- 不得通过删除测试、降低断言标准、忽略异常或绕过安全检查来让测试通过。
- 不得为了优化做无关重构或引入不必要的依赖。
- 已确认的 P0/P1（高危安全漏洞或严重功能缺陷）解决前必须阻止交付。
- 不得向 AGY 传递密钥、生产凭据或其他敏感数据。
