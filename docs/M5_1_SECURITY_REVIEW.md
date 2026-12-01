# QuickNote M5.1 同步安全复核报告

- 日期：2026-11-21
- 基线：M5 commit `6b2a886`
- 范围：Gitee 手动双向同步的凭据、Git 子进程、状态判断、冲突、删除、未跟踪文件、并发与取消
- 方法：静态代码审计 + 现有自动化回归 + 针对发现的最小修复与新增测试
- 说明：本阶段未连接真实 Gitee 仓库，未读取或索取真实 Token；所有新增验证仍使用临时本地 bare remote。

## 1. 结论摘要

| # | 检查项 | 结论 | 风险等级 | 本轮处置 |
|---|---|---|---|---|
| 1 | Token 进入日志、异常或子进程诊断 | 已加固 | 低 | 修复 `Authorization: Basic` 未完全脱敏的缺口 |
| 2 | Git 环境变量注入的泄露面 | 可接受，存在边界 | 低 | 记录残余风险；Token 不进 argv/文件/日志 |
| 3 | Fetch 后本地/远端状态判断 | 已加强 | 中 → 低 | 修复嵌套父仓库误识别；补充“本地无提交 + 远端有内容”预览警告 |
| 4 | 普通 Push 的 non-fast-forward 处理 | 通过 | 低 | 无代码修改 |
| 5 | 冲突备份完整性 | 通过（有边界说明） | 低 | 文档化备份范围与 Git 历史可恢复性 |
| 6 | 删除操作误删除风险 | 通过 | 低 | 无代码修改 |
| 7 | 未跟踪文件是否始终保留 | 通过 | 低 | 增加首次扫描 5000 文件上限的明确提示 |
| 8 | 同步与笔记自动保存并发 | 可接受，存在边界 | 低 | 文档化；建议 M6 评估同步期间暂停编辑 |
| 9 | 主窗口与快速窗口全部 Flush | 通过 | 低 | 无代码修改 |
| 10 | 取消同步留下未完成 Git 状态 | 通过（有边界说明） | 低 | 文档化安全取消点 |

未发现会导致本地笔记丢失、未确认覆盖远端、Token 明文落盘或强制推送的缺陷。发现并修复 3 个安全问题与 1 个静默截断提示问题。

## 2. 逐项复核

### 2.1 Token 是否可能进入日志、异常输出或子进程诊断

**结论：已加固。** Token 的存储、传输、日志链路如下：

- 存储：Windows Credential Manager（service `QuickNote.Gitee`，account `gitee:default`）。`config.json` 只保存用户名、仓库 URL、分支、设备名与最近同步时间，不保存 Token。
- 前端：`security_credential_status` 只返回 `configured`；Token 输入框为 `type=password`，保存后立即清空绑定值。
- 进程：Token 仅由 Rust 读取，通过子进程环境变量 `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_0` / `GIT_CONFIG_VALUE_0` 注入 Git；不进入 argv、工作区文件、Git 配置或仓库对象。
- 日志：`logging.rs` 对所有日志行调用 `security::redact::redact`；`AppError` 的 `message` 与 `details` 也经过脱敏。`GitAuth` 的 `Debug` 实现将 token 显示为 `<redacted>`。
- 诊断：Git 失败时记录 `args`、退出码、`timed_out` 与 stderr；`args` 不包含认证头，stderr 不包含 `http.extraHeader`。

**发现的缺口：** 原脱敏规则只匹配 `token/password/authorization` 等键值，遇到 `Authorization: Basic <base64>` 时只会把 `Basic` 替换为 `***`，base64 凭据仍会保留。虽然当前代码不会主动记录该头，但一旦未来诊断信息包含它，就会泄露可逆的凭据。

**修复：** `src-tauri/src/security/redact.rs` 新增 Basic 认证头规则，先于通用键值规则处理；新增单元测试 `redacts_basic_authorization_header` 断言 base64 不再出现。

**残余风险：** Git 的 HTTPS 传输会启动 `git-remote-https` 子进程，该子进程继承同一环境变量。同一 Windows 用户下的其他进程理论上可读取其环境块。这是环境变量注入方案的固有限制；单用户桌面场景风险低。M6 可评估改用 Git credential helper 或受限句柄方案。

### 2.2 Git 环境变量注入是否存在不必要的泄露风险

**结论：可接受。**

- `GitAuth::apply` 只设置 `GIT_CONFIG_COUNT=1`、`GIT_CONFIG_KEY_0=http.extraHeader`、`GIT_CONFIG_VALUE_0=Authorization: Basic ...`，不写临时文件、不改全局/仓库配置。
- 子进程统一设置 `GIT_TERMINAL_PROMPT=0`、`GIT_ASKPASS=""`、`SSH_ASKPASS=""`、`GCM_INTERACTIVE=never`、`stdin=null`，避免交互式凭据输入与弹窗。
- `core.hooksPath` 指向仓库内不存在的目录，配合 `--no-verify`，避免执行用户仓库 hooks；`credential.helper=` 清空继承的 helper；`commit.gpgsign=false`。
- 应用不记录环境变量快照，不生成崩溃转储上传；日志中不会出现 `GIT_CONFIG_VALUE_0`。
- 使用 `CREATE_NO_WINDOW` 创建 Git 子进程，避免发布版无控制台时 MSYS2 的 `0xC000013A` 退出（M5 修复）。

**残余风险：** 同 2.1 的进程环境继承。当前不接受 Token 中的换行/控制字符，避免环境变量注入畸形内容。

### 2.3 Fetch 后的本地和远端状态判断是否正确

**结论：已加强。** 现有流程：

1. `git fetch --prune origin` 更新 `origin/<branch>`，不修改本地分支。
2. 通过 `merge-base HEAD origin/<branch>` 计算共同祖先；ahead/behind 由 `rev-list --left-right --count` 得出。
3. 无共同历史（双方都有提交）→ 阻止自动合并，返回 `GIT_MERGE_CONFLICT`，不推送。
4. 远端为空 → 允许首次推送；仅远端领先 → `merge --ff-only`；双方分叉且无冲突 → 普通 merge。
5. Fetch 失败时预览返回警告且 `canAutoSync=false`，不进入执行。

**发现 1：嵌套父仓库误识别。** 原 `is_repository` 只检查 `rev-parse --is-inside-work-tree`。若用户笔记目录位于另一个 Git 仓库的子目录中，会返回 true，QuickNote 会把父仓库当作笔记仓库，可能给父仓库设置 `origin`、提交并推送父仓库内容。

**修复：** `is_repository` 改为读取 `git rev-parse --show-toplevel`，规范化后必须与工作区根目录完全一致；位于父仓库内时按“未初始化”处理，`git init` 会在笔记目录创建独立仓库。新增测试 `ignores_parent_repository_as_workspace`。

**发现 2：本地仓库无提交、远端已有内容。** 预览会列出远端文件，但没有提示不能自动合并；用户点击同步后才会收到“无法计算本地与远端的共同历史”。

**修复：** 预览对该状态增加“本地仓库尚无提交，远端已有内容；不能自动合并，请改用克隆方式或先手工处理”，并将 `canAutoSync` 置为 false；执行侧仍保持原有的阻止逻辑。新增测试 `preview_blocks_local_repo_without_commits_when_remote_has_content`。

**性能观察（未修改）：** 预览在 fetch 前额外调用 `ls-remote` 判断远端是否为空；真实 Gitee 网络下会增加往返时延。该行为不影响安全，建议 M6 评估复用 fetch 结果。

### 2.4 普通 Push 是否正确处理 non-fast-forward

**结论：通过。**

- 推送固定为 `git push origin HEAD:<branch>`，代码与测试中不存在 `--force`、`--force-with-lease`。
- stderr 包含 `non-fast-forward` 或 `rejected` 时返回 `GIT_MERGE_CONFLICT`，提示“远端在同步期间有新提交，已停止推送，请重新预览”；不重试、不覆盖、不改写历史。
- 推送后再次 fetch，比较本地 `HEAD` 与 `origin/<branch>`；不一致时在结果中警告用户重新预览。
- 仓库级互斥锁覆盖预览与执行，避免同一仓库并发写。

**验证：** 集成测试覆盖推送后远端变化、分叉与冲突场景；`push` 分支由代码审查确认。

### 2.5 冲突备份是否完整

**结论：通过，边界已明确。**

- `keep-remote`：先把本地文件复制到 `%APPDATA%\QuickNote\sync\backups\<workspace-hash>\<timestamp>\`，再原子写入远端内容。
- `save-both`：先备份本地文件，再把远端版本写成 `<原名> (远端副本).md`，本地原文件保留。
- `save-merged`：先备份本地文件，再写入用户确认的合并内容。
- `keep-local`：不修改本地文件，因此不产生备份；远端版本仍保存在 `origin/<branch>` 与后续合并提交的父提交中，可由 Git 历史恢复。
- 二进制冲突：`ConflictDetail` 返回 `isBinary=true` 且不返回文本内容，UI 禁用文本合并，只允许保留一方或另存副本。
- 所有解决动作在 UI 中需要二次确认。

**边界：** 备份只复制本地文件到 AppData，不额外复制“远端版本文件”；远端内容依赖 Git 对象保留。对需要脱离 Git 的归档场景，用户应在处理冲突前自行复制。

### 2.6 删除操作是否存在误删除风险

**结论：通过。**

- 删除进入同步的唯一来源是 `git status --porcelain=v2` 的 `D` 记录；QuickNote 不会主动对工作区执行删除。
- `stage_local_changes` 只对 `status` 返回的路径执行 `git add -A -- <path>`，不会遍历或清理其他文件。
- 远端删除与本地修改同时存在 → 冲突，停止自动同步；本地删除与远端修改同时存在 → 冲突。
- 双方都删除 → 不视为冲突，合并后保持删除（符合预期）。
- 代码中不存在 `git clean`；未跟踪文件不会被删除。
- 应用内删除先进入 AppData 回收站，回收站副本不参与 Git 提交；Git 历史可恢复已提交删除。

### 2.7 未跟踪文件是否始终保留

**结论：通过。**

- 同步不会删除未跟踪文件；`git clean` 与自动清理均不存在。
- `.quicknote/`、`.git/`、`*.tmp`、`*.log`、`.env`、`*.key`、`*.pem`、`*.pfx`、`*.p12`、`id_rsa*` 被列入 `blockedFiles`，跳过提交但保留在磁盘；预览会显示“已跳过不允许同步的文件”。
- 普通未跟踪笔记按设计作为“新增”提交并上传；这是 QuickNote 的同步语义，不是清理。
- 首次同步前的本地扫描上限为 5000 个文件。原实现静默截断，本轮增加预览警告：“本地文件超过 5000 个，预览仅列出前 5000 个；同步执行时会处理全部允许同步的文件”。

**边界：** 扫描阶段跳过符号链接；仓库初始化后，Git 可能把符号链接本身作为文件项处理。Windows 下创建符号链接需要额外权限，风险低。

### 2.8 同步期间是否可能与笔记自动保存并发

**结论：可接受，存在边界。**

- 预览与执行前都会调用 `flushActiveTableEdit()` + `session.flush()`，并等待快速窗口的 flush 回报（8 秒超时）。
- 执行期间没有全局“暂停编辑”锁；用户仍可在快速窗口继续输入，触发 600ms 防抖保存。
- 笔记保存使用临时文件 + 原子替换，Git 只会读到旧版本或新版本，不会读到半写文件。
- 最坏情况：本次提交包含保存前的内容，下一次预览会显示新的本地修改；不会丢失数据，但本次结果计数可能滞后。

**建议（M6）：** 同步执行期间可考虑临时禁用编辑或获取笔记写锁，进一步保证“预览即提交”的一致性。

### 2.9 快速窗口和主窗口是否全部 Flush

**结论：通过。**

- 主窗口在同步中心内直接执行 `flushActiveTableEdit()` 与 `session.flush()`，失败即取消。
- 快速窗口通过 `system_flush_quick_window`：Rust 发送 `quicknote-request-sync-flush`，快速窗口提交表格输入并保存后调用 `system_sync_flush_ready`；`SyncFlushCoordinator` 带 generation 校验，8 秒超时视为失败。
- 任一窗口失败：同步中心取消预览/执行；Rust 向主窗口发送 `quicknote-sync-flush-failed`。
- M5 E2E 覆盖“同步前 flush 快速窗口未保存内容”。

### 2.10 取消同步是否会留下未完成的 Git 状态

**结论：通过，边界已明确。**

- `sync_cancel` 设置 `AtomicBool` 取消标志，并取消正在等待的 flush。
- 执行在关键安全点检查取消：开始、fetch 前、fetch 后、提交后、合并前。取消返回 `OPERATION_CANCELLED`，不推送。
- 合并失败会执行 `git merge --abort`；不会留下半合并状态。
- 若取消发生在合并完成后、推送前：本地可能留下一个已完成的合并提交，属于本地历史，不会覆盖远端；下次同步会正常处理。
- 若程序在合并过程中退出：`MERGE_HEAD`/`rebase-merge`/`index.lock` 会被 `merge_operation_in_progress` 检测，预览与执行均阻止继续，直到用户处理。
- 已开始的 fetch/push 不能强制中断，只能等待超时；这是已知限制。

## 3. 本轮最小修改

| 文件 | 修改 | 目的 |
|---|---|---|
| `src-tauri/src/security/redact.rs` | 新增 Basic 认证头脱敏规则与测试 | 防止 `Authorization: Basic <base64>` 泄露 |
| `src-tauri/src/git/sync.rs` | `is_repository` 使用 `--show-toplevel` 并要求与工作区根目录一致；新增测试 | 防止把父仓库当作笔记仓库操作 |
| `src-tauri/src/git/sync.rs` | 本地无提交 + 远端有内容时预览警告并禁止自动同步；新增测试 | 状态判断与用户提示一致 |
| `src-tauri/src/git/sync.rs` | 首次扫描超过 5000 个文件时明确提示 | 避免静默截断预览 |
| `tests/e2e/m5-flow.mjs` | 固定 `waitForTimeout` 改为等待实际预览内容 | 预览含真实网络/fetch 时避免测试竞态 |

未修改同步提交、合并、推送、冲突解决与备份逻辑。

## 4. 禁止项静态检查

| 检查 | 结果 |
|---|---|
| `git push --force` / `--force-with-lease` | 代码中不存在 |
| `git reset --hard` | 代码中不存在 |
| `git clean -fd` | 代码中不存在 |
| Token 进入 argv | 否；只通过环境变量注入 |
| Token 进入 config.json / 日志 / 仓库 | 否；E2E 与脱敏测试覆盖 |
| 自动选择冲突一方 | 否；必须用户确认 |
| 覆盖未确认的用户文件 | 否；克隆要求空目录，初始化不覆盖已有文件 |
| 同步失败删除本地笔记 | 否；所有失败路径保留本地文件 |
| Git 命令使用 Shell 字符串 | 否；`git` 只通过 `Command` 参数数组执行 |
| 仓库级互斥 | 是；`RepoLockRegistry` 非阻塞获取 |

## 5. 测试结果

| 检查 | 结果 |
|---|---|
| `cargo fmt --all` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | **108 通过**（M5 的 105 项 + 新增 3 项） |
| 开发版 `npm run test:e2e` | **123/123**（M1 10、M2 19、M3 48、M5 22、M4 24） |
| `npm run test:e2e:m5` | 22/22 |
| 发布版构建与 M5 E2E | 见第 6 节 |

新增测试：

1. `security::redact::tests::redacts_basic_authorization_header`
2. `git::sync::tests::ignores_parent_repository_as_workspace`
3. `git::sync::tests::preview_blocks_local_repo_without_commits_when_remote_has_content`

## 6. 发布版复核

- `npm run tauri build`：通过；NSIS 安装包 3.77 MiB（与 M5 一致）。
- 发布版 M5 E2E：**22/22 通过**（CDP 9227、`tauri.localhost`、`QUICKNOTE_ALLOW_LOCAL_REMOTE=1`）。
- 结论：M5.1 的安全修复已包含在发布版二进制中，未引入回归。

## 7. 残余风险与建议

| 优先级 | 风险 | 建议 |
|---|---|---|
| 中 | Git 子进程环境中的 Basic 头可被同用户进程读取 | M6 评估 credential helper 或受限凭据传递 |
| 低 | 同步期间仍可编辑，提交计数可能滞后 | M6 评估同步期间暂停编辑/写锁 |
| 低 | 冲突备份不含独立“远端版本文件” | 文档说明；必要时 M6 增加远端副本备份 |
| 低 | 首次扫描 5000 文件上限 | 已提示；M6 可改为分页/可配置 |
| 低 | 预览不显示文件大小、类型与大附件警告 | 见 `M5_1_ACCEPTANCE_PLAN.md` 的最小修改方案 |
| 低 | 真实 Gitee 网络、Token 失效、权限不足未自动化 | 按 `M5_1_ACCEPTANCE_PLAN.md` 人工验收 |

## 8. 验收建议

1. 使用私有测试仓库，按 `M5_1_ACCEPTANCE_PLAN.md` 完成单机、双机与故障注入验收。
2. 验收期间不要向任何代理或聊天工具提供真实 Token；Token 只输入 QuickNote UI。
3. 验收失败时保留日志（`%APPDATA%\QuickNote\logs\quicknote.log`）、同步历史与截图；不要使用 force push 或 `reset --hard` 修复。
4. 若发现新问题，记录错误码与操作步骤，回到开发流程修复，不直接改用户仓库历史。
