# QuickNote M5 报告 — Gitee 手动双向同步

- 日期：2026-11-20
- 基线：M4 commit `6b1afd4`
- 范围：Gitee 私有仓库配置、Token 安全存储、首次克隆/初始化、同步预览、双向同步、冲突处理、删除传播、同步历史
- 结论：**M5 功能完成，真实 Tauri E2E 22/22 通过，等待用户验收。未进入 M6。**

## 1. 本次完成内容

### 1.1 Gitee 配置与 Token

- 仓库 URL、Gitee 用户名、默认分支、设备名称配置。
- Token 使用 Windows Credential Manager（service `QuickNote.Gitee`，account `gitee:default`）。
- 支持保存/更新 Token、删除 Token、断开仓库连接。
- 前端只获得 `configured` 状态，不返回 Token 明文；Token 输入框使用密码类型。
- 测试连接通过 `git ls-remote --symref/--heads` 读取默认分支、分支列表与空仓库状态。

### 1.2 首次连接

- 克隆已有仓库：选择空目录，检查远端与默认分支，克隆后切换工作区；非空目录拒绝，绝不覆盖或清空。
- 本地笔记库连接远端：预览提示初始化；确认后 `git init -b <branch>`，补充 `.gitignore`（不覆盖已有），空远端推送初始提交。
- 远端已有内容且本地无 Git 历史：阻止自动合并，提示改用克隆方式，不强制覆盖远端。
- 本地已有 Git 历史但无共同历史：返回 `GIT_MERGE_CONFLICT`，不合并、不推送。

### 1.3 同步中心

- 主窗口顶部“同步”按钮与侧栏“同步中心”入口。
- 托盘菜单“同步中心”显示主窗口并导航到 `/sync`。
- 展示：仓库名称、地址、当前分支、连接状态、Token 状态、最近同步时间、设备名称、Git 仓库状态。
- 数量：本地待上传、远端待获取、冲突数量。
- 操作：测试连接、同步预览、开始同步（二次确认）、取消同步、查看冲突、查看历史。
- 预览按新增/修改/删除/重命名分组，删除单独显示；二进制文件带标记。
- 同步失败、保存失败、快捷键等错误均使用统一 toast 与错误码。

### 1.4 双向同步

- 同步前：主窗口 `flushActiveTableEdit()` + `session.flush()`；Rust 请求快速窗口 flush 并等待回报（8 秒超时）。
- `git fetch --prune origin` 后比较 `HEAD`、`origin/<branch>`、`merge-base`。
- 本地变化：工作区状态（porcelain v2）+ 本地提交差异（diff merge-base..HEAD）。
- 远端变化：diff merge-base..origin/branch。
- 冲突：同一路径双方修改、远端删除 vs 本地修改、本地删除 vs 远端修改、双方新增同一路径。
- 执行：暂存允许同步的文件 → 提交 `QuickNote sync: <device> <timestamp>` → 仅远端领先 `merge --ff-only` → 双方分叉普通 merge → 普通 push。
- 推送后再次 fetch 并比较 HEAD/tracking ref，不一致时在结果中警告。
- 取消：同步阶段检查取消标志；已开始的 Git 命令由超时控制。

### 1.5 冲突中心

- 冲突列表显示路径与二进制标记。
- 对话框显示本地版本、远端版本、基础版本（merge-base）与手动合并编辑区。
- 操作：保留本地、保留远端、另存为两个文件、保存合并内容。
- 所有操作二次确认；写入前备份本地文件到 `%APPDATA%\QuickNote\sync\backups\<hash>\<timestamp>\`。
- 二进制文件禁止文本合并，只允许保留一方或另存副本。
- 解决方式持久化；全部冲突解决后才允许同步；成功同步后清除。
- `save-both` 将远端版本保存为 `<原名> (远端副本).md`，保留本地原文件。

### 1.6 删除与历史

- 本地删除、远端删除均在预览中单独列出。
- 远端删除不覆盖本地未提交修改（冲突阻止）。
- 本地回收站副本位于 AppData，不参与 Git 提交。
- 同步历史记录时间、设备、结果、新增/修改/删除/拉取/推送数量，最多 50 条，不含正文。
- 历史文件：`%APPDATA%\QuickNote\sync\<workspace-hash>-history.json`。

## 2. 安全设计

### 2.1 Token

- 存储：Windows Credential Manager，不写入 `config.json`、日志、仓库文件、崩溃报告。
- 注入：Rust 读取 Token 后设置 Git 子进程环境变量：
  - `GIT_CONFIG_COUNT=1`
  - `GIT_CONFIG_KEY_0=http.extraHeader`
  - `GIT_CONFIG_VALUE_0=Authorization: Basic ...`
- 不进入 argv，不出现在 `git` 命令行参数中；日志只记录操作结果，不记录 Token。
- E2E 已断言 `config.json` 与 `quicknote.log` 不含测试 Token。

### 2.2 Git 命令

- 所有 Git 调用使用 `std::process::Command` 参数数组与固定工作目录。
- 禁用交互提示、credential helper、GPGS 签名与 hooks；`GIT_TERMINAL_PROMPT=0`。
- 网络操作 120 秒超时，克隆 300 秒，普通操作 30–60 秒；输出限长 64KB。
- 禁止 `push --force`、`reset --hard`、`clean -fd`；仓库内未出现这些命令。
- 仓库级互斥锁；重复同步返回 `GIT_REPOSITORY_BUSY`。
- 远端 URL 只允许 Gitee HTTPS；拒绝 URL 内嵌用户名/Token、查询参数和片段。
- 发布版默认拒绝本地路径远端；调试构建或显式设置 `QUICKNOTE_ALLOW_LOCAL_REMOTE=1` 时仅对自动化测试开放。

### 2.3 数据保护

- 同步失败、冲突、网络中断、取消都保留本地文件。
- 冲突解决前备份本地文件；远程覆盖只发生在用户明确选择“保留远端”后。
- 不自动清理未跟踪文件；`.env`、日志、临时文件、密钥文件被跳过且不删除。
- 笔记正文仍只由 Markdown 文件保存，同步不引入 SQLite 正文副本。

## 3. 修改/新增文件

后端：

- `src-tauri/src/git/sync.rs`：预览、执行、冲突详情、克隆、远端信息、敏感文件规则与集成测试。
- `src-tauri/src/git/auth.rs`：HTTPS Basic 认证头与环境变量注入，Token 调试输出脱敏。
- `src-tauri/src/git/runner.rs`：auth 注入、二进制输出、错误分类测试。
- `src-tauri/src/commands/sync.rs`：同步状态/预览/执行/取消/历史/冲突命令。
- `src-tauri/src/commands/git.rs`：远端配置/测试/断开/克隆。
- `src-tauri/src/commands/security.rs`：Token 写入/删除。
- `src-tauri/src/services/sync.rs`：历史、冲突解决方案、备份、Token/配置辅助。
- `src-tauri/src/services/config.rs`、`domain/dto.rs`、`domain/error.rs`、`state.rs`、`windows/mod.rs`、`lib.rs`、`capabilities/default.json`。

前端：

- `src/features/sync/SyncCenter.vue`：同步中心、预览、冲突对话框、历史、克隆。
- `src/services/git.service.ts`、`sync.service.ts`、`security.service.ts`。
- `src/features/notes/MainWindow.vue`、`SidebarNav.vue`、`SettingsView.vue`、`QuickCaptureView.vue`、`app/router.ts`、`types/api.ts`。

测试与文档：

- `tests/e2e/m5-flow.mjs`：真实 Tauri M5 E2E 22 项。
- `tests/e2e/ipc-smoke.mjs`：未配置同步错误断言。
- `docs/M5_REPORT.md`、`docs/GIT_SYNC_SPEC.md`、`docs/IPC_CONTRACT.md`、`docs/ARCHITECTURE.md`、`docs/DATA_MODEL.md`、`CHANGELOG.md`、`.ai/PROJECT_STATE.md`、`.ai/TASKS.md`。

## 4. 测试结果

### 4.1 前端与 Rust

| 检查 | 结果 |
|---|---|
| `npm run format:check` | 通过 |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 通过：8 个文件、63 个测试 |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：105 个测试 |

Rust 同步集成测试使用临时本地 bare remote，覆盖：

1. 首次初始化并推送。
2. 克隆到空目录 / 拒绝非空目录。
3. 本地新增、修改、删除上传。
4. 远端新增、修改、删除拉取。
5. 不同文件双向合并。
6. 同一文件冲突阻止且保留本地。
7. 远端删除 vs 本地修改冲突。
8. 二进制冲突标记。
9. 本地版本解决冲突后推送。
10. 冲突详情本地/远端/基础版本。
11. 未跟踪/敏感文件不提交但保留。
12. 未完成 merge 阻止。
13. 无共同历史阻止。
14. 取消与网络失败保留本地。
15. 远端信息与默认分支。
16. 仓库级互斥（现有测试）。
17. 错误分类（认证、网络、权限、index.lock、超时）。

### 4.2 真实 Tauri E2E

`npm run test:e2e:m5`：**22/22 通过**。

覆盖：同步中心加载、配置与 Token 不入 config/日志、测试连接、首次预览、初始化推送、历史、远端新增拉取、同一文件冲突、冲突对话框、保留本地、预览删除、删除传播、克隆命令、两个文件冲突、保留远端、另存为两个文件、快速窗口同步前 flush、取消接口、Token 删除。

全量回归：`npm run test:e2e` = M1 10/10、M2 19/19、M3 48/48、M5 22/22、M4 24/24，合计 **123/123**。

### 4.3 发布版

- `npm run tauri build`：通过；NSIS `QuickNote_0.1.0_x64-setup.exe`，**3.77 MiB**。
- 发布版 EXE 启动正常，系统托盘与 `Ctrl+Shift+N` 注册成功。
- 发布版 M5 E2E：**22/22 通过**（CDP 9227、`tauri.localhost`，本地 bare remote 需设置 `QUICKNOTE_ALLOW_LOCAL_REMOTE=1`）。
- 发布版复测中发现并修复一个仅发布版出现的 Git 子进程问题：发布版为 Windows GUI 子系统、没有控制台，Git for Windows（MSYS2）偶发以 `0xC000013A`（`STATUS_CONTROL_C_EXIT`）退出，导致 `git status`/`git fetch`/`ls-remote` 随机失败。修复方式为所有 Git 子进程使用 `CREATE_NO_WINDOW` 创建标志，不再尝试分配控制台；开发版与发布版行为一致，修复后开发版 123/123、发布版 M5 22/22 均通过。

## 5. 截图

- `.screenshots/m5-sync-preview.png`：同步中心与首次同步预览。
- `.screenshots/m5-sync-conflict.png`：冲突列表与同步中心。
- `.screenshots/m5-conflict-dialog.png`：本地/远端/基础版本与解决按钮。
- `.screenshots/m5-sync-history.png`：同步历史。

## 6. 安全审计结果

| 审计项 | 结果 |
|---|---|
| Token 是否进入 config.json | 否；E2E 断言 |
| Token 是否进入日志 | 否；E2E 断言 |
| Token 是否进入 argv | 否；通过子进程环境变量注入 |
| Token 是否返回前端 | 否；只返回 configured |
| 是否使用 `push --force` | 否；代码中不存在 |
| 是否使用 `reset --hard` / `clean -fd` | 否；代码中不存在 |
| Git 是否使用 Shell 字符串 | 否；全部参数数组 |
| 是否有仓库级互斥 | 是；`RepoLockRegistry` |
| 是否禁用 hooks | 是；`core.hooksPath` 指向不存在目录 |
| 是否验证远端 URL | 是；仅 Gitee HTTPS（调试构建本地路径例外） |
| 冲突是否自动选边 | 否；必须用户确认 |
| 失败是否删除本地数据 | 否；所有失败保留本地 |
| 未跟踪文件是否清理 | 否；跳过但不删除 |
| 冲突解决是否备份 | 是；AppData `sync/backups` |
| 同步历史是否含正文 | 否 |
| AppData 是否进入仓库 | 否 |

## 7. 未完成事项

- 真实 Gitee 私有仓库、真实 Token、网络中断与权限不足的人工验收。
- SSH 远端（第一版明确不支持）。
- Git LFS / 大仓库性能优化。
- 文件系统 watcher（继续使用 3 秒轮询检测外部修改）。
- 克隆 UI 的原生目录选择器未纳入 E2E；克隆命令链路已自动化。
- 逐行 diff / 三方合并可视化；当前为并排全文与手动合并区。
- 同步取消在 push 已开始后不能强制中断，只能等待超时。
- 托盘菜单“同步中心”真实点击的人工确认（命令链路已实现）。

## 8. 已知风险与限制

1. 冲突检测保守：同一路径双方修改即阻止自动合并，即使 Git 可能自动合并不同 hunk。
2. 冲突解决使用用户确认的 `-X ours`；同一文件非冲突 hunk 的远端变化可能被本地版本覆盖，需用户在合并区确认。
3. 只支持 HTTPS；Gitee Token 必须与用户名配合使用。
4. 发布版不允许本地路径远端；调试构建的本地路径仅用于测试。
5. 无共同历史时不会自动合并，需克隆或人工处理。
6. 大二进制文件进入普通 Git 历史，仓库体积可能增长。
7. 同步历史最多 50 条；更久历史通过 Git 查看。
8. 本地回收站副本不参与删除传播；只同步工作区删除行为。
9. Git 子进程依赖 Windows 控制台行为：发布版已通过 `CREATE_NO_WINDOW` 规避 MSYS2 无控制台退出码；若用户环境中的 Git 发行版仍有异常，需要在诊断日志中查看 `code/stderr`。
10. 自动化测试仅使用临时本地 bare remote；真实 Gitee HTTPS、Token 失效、网络中断与权限不足仍需人工验收。

## 9. 下一步建议（M6）

1. 使用真实 Gitee 私有仓库完成端到端人工验收：Token、网络中断、权限不足、多设备。
2. 增强冲突差异视图（逐行 diff / 三方合并）。
3. 评估 Git LFS 与大仓库性能。
4. watcher 与 3 秒轮询并用评估。
5. 安装/升级/卸载数据保护测试与用户手册。
6. 物理中文输入法与真实 OS 拖拽人工回归。

## 10. 是否需要用户决策

- 是否接受“同一路径双方修改即停止自动同步”的保守策略。
- 是否需要第一版支持 SSH（当前只支持 HTTPS）。
- 是否需要引入 Git LFS（会改变仓库对象存储方式）。
- 真实 Gitee 验收使用哪个私有测试仓库。

M5 到此停止，等待用户验收，不进入 M6。
