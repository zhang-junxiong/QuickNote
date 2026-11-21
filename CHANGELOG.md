# Changelog

本项目从 M1 起记录用户可见变化与里程碑交付。技术验证阶段（Phase 0 / 0.5 / 0.6）的详细证据见 `docs/TECH_SPIKE_REPORT.md`、`docs/TECH_SPIKE_PHASE_05_REPORT.md`、`docs/TECH_SPIKE_PHASE_06_REPORT.md`。

## [M5.2-C1] - 2026-11-21

### Added

- `ProviderId`、`ProviderCapabilities`、`CloudError`、`AuthChallenge`、`LoginOutcome`、`TokenSet`、`RepositoryPage`、`GitCredential`。
- `AccountProvider`、`RepositoryProvider`、`GitCredentialProvider` Trait 与 `ProviderRegistry`。
- `GitHubProvider`、`GitHubGitCredentialProvider`，复用现有 `GitHubClient`。
- `AccountService`、`CredentialService`、`RepositoryService`；`CloudService` 保留为兼容 Facade。
- 旧账户状态迁移测试、单条坏记录容错测试、Provider 注册与未注册错误测试。

### Changed

- `CloudService` 内部委托给 Registry 与三个服务；Tauri 命令、参数与 DTO 不变。
- `poll_login` 通过 Provider Trait 执行，登录会话仍由 `AccountService` 持有。
- 绑定时的远端写权限探测改用 Provider 的 Git 凭据，不再硬编码 `x-access-token`。
- `accounts.json` 逐条解析；旧 `needsreauth` 自动归一化为 `needs_reauth`。

### Fixed

- 历史值 `status: "needsreauth"` 读取失败的问题；读取兼容、保存统一 `snake_case`。
- 单条账户记录损坏会清空整个账号列表的问题；现在只跳过损坏记录。
- 迁移前保留 `accounts.json.pre-m5.2-c1.bak`，每次保存保留 `accounts.json.bak`。

### Security

- 迁移不读取、不删除、不重写 Windows Credential Manager 中的 Token。
- 未知 Provider 返回 `CLOUD_UNSUPPORTED`，不伪造登录成功。
- `SecretString` 继续覆盖 device code、Access/Refresh Token 与 Git 凭据；Token 不进入前端/JSON/日志。
- Gitee `gitee:default` PAT 与 `config.json` 保持不变，未强制迁移。

### Tests

- `cargo test`：130/130 通过。
- `cargo fmt --all`、`cargo clippy --all-targets -- -D warnings`：通过。
- `npm run typecheck`、`npm run lint`、`npm run test`：通过（63/63）。
- `npm run test:e2e`：M1 10、M2 19、M3 48、M5 22、M4 24，合计 123/123。
- Mock GitHub E2E：13/13。
- 真实 GitHub 回归：账号、仓库列表、绑定摘要、Fetch/预览、Push、同步后复预览、Token 不落 JSON/日志，9/9。
- `npm run tauri build`：通过；NSIS 5.13 MiB。

### Documentation

- 新增 `docs/M5_2_C1_REPORT.md`、`docs/M5_2_PROVIDER_MIGRATION_RESULT.md`。
- 更新 `docs/M5_2_PROVIDER_ARCHITECTURE.md`、`docs/M5_2_ACCOUNT_DATA_MODEL.md`、`docs/IPC_CONTRACT.md`、`docs/ARCHITECTURE.md`。

### Not implemented

- Gitee OAuth / Broker / Gitee Provider（仍待 M5.2-C）。
- 真实 Device Flow、真实 Token 刷新、真实 Clone 本轮未重跑（NOT_TESTED）。
- 程序化撤销 GitHub 授权。

## [M5.2-B] - 2026-11-21

### Added

- GitHub App Device Flow 登录：授权码、复制、打开 GitHub、倒计时、取消。
- 多 GitHub 账号：UUID、重复登录更新、账号状态、Token 过期、绑定数量、退出保护。
- GitHub App 安装检测：`/user/installations`、安装仓库与用户仓库合并。
- GitHub 仓库列表：搜索、私有/只读、默认分支、更新时间、分页。
- 软件内创建个人/组织私有仓库。
- 工作区绑定：`cloud/bindings/<workspace-hash>.json`、权限/分支/远端检查、`origin` 设置、解绑。
- 云端账户页面 `/cloud` 与侧栏入口；同步中心显示云端账号/仓库/凭据模式。
- Token 自动刷新与轮换；Windows Credential Manager `QuickNote.Cloud`。
- 错误码：`CLOUD_PROVIDER_NOT_CONFIGURED`、`CLOUD_AUTH_REQUIRED`、`CLOUD_AUTH_STATE_MISMATCH`、`CLOUD_REPO_PERMISSION_DENIED`、`CLOUD_REPO_CREATE_FAILED`、`CLOUD_RATE_LIMITED`、`CLOUD_NETWORK_ERROR`、`CLOUD_UNSUPPORTED`、`CLOUD_ACCOUNT_HAS_BINDINGS`。
- `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_SLUG` 配置读取（公开 Client ID，无 Secret/Private Key）。
- Mock GitHub E2E 13 项；Rust 云端测试 12 项；截图 7 张。

### Changed

- `sync_preview` / `sync_execute` 从 `CloudService::resolve_sync_context` 获取 `GitAuth`；M5 同步算法不变。
- `sync_get_status` 增加云端 Provider、账号、仓库与绑定模式字段。
- 同步中心“仓库名称/地址/分支/凭据”优先使用云端绑定。
- M5 Gitee PAT 保留，无绑定时行为不变。

### Security

- Client Secret、Private Key、Installation Token 不进入 EXE；Device Flow 不需要。
- Access/Refresh Token 只存 Credential Manager；JSON 只存引用与过期时间。
- 测试断言 `accounts.json` 与日志不含 Token。
- Refresh 先写 Refresh 再写 Access；网络失败保留旧凭据；`invalid_grant` 标记重新授权。
- 有绑定时禁止删除账号。

### Fixed

- 同步引擎远端 URL 校验原先只允许 Gitee，导致 GitHub 绑定后无法预览/同步；新增 `validate_sync_remote_url` 支持 Gitee/GitHub HTTPS，`preview`、`execute`、`remote_info` 使用。
- `AccountStatus` 序列化由 `needsreauth` 修正为 `needs_reauth`，与前端和设计一致。
- Vault 写入失败时标记 `needs_reauth`，不再继续使用未安全保存的 Token。

### Tests

- `cargo test`：126 项通过（108 + 12 云端 + 1 项 GitHub 远端校验 + 5 项 Token 生命周期）。
- `npm run test:e2e:m5.2b`：13/13 通过（Mock GitHub + 本地 bare remote）。
- `npm run test:e2e`：M1 10、M2 19、M3 48、M5 22、M4 24，合计 123/123。
- 真实 GitHub（M5.2-B.1）：Device Flow、用户资料、安装检测、仓库列表、个人私有仓库创建、Git Clone/Fetch/Push、Token 刷新与 App 内同步通过；自然过期/撤销/多账号/组织仓库/只读仓库待验证。
- 发布版 M5 E2E：22/22。

### Documentation

- 新增 `docs/M5_2_B2_REPORT.md`、`docs/M5_2_PROVIDER_MIGRATION_PLAN.md`。
- 修正 M5.2-B 报告旧结论，更新真实/Mock 分栏与测试数字。

### Not implemented

- Gitee OAuth / Broker（M5.2-C）。
- Provider Trait 抽象与 Registry（M5.2-C 前置）。
- 真实 GitHub 授权、真实 Git HTTPS、真实 Token 刷新与权限不足验证。
- 程序化撤销 GitHub 授权（需要 Client Secret）。
- 从 GitHub 克隆到新目录的云端克隆 UI。
- GitHub 组织仓库真实创建验证。

## [M5] - 2026-11-20

### Added

- Gitee 私有仓库配置：仓库 URL、用户名、Token、默认分支、设备名称。
- Token 安全存储：Windows Credential Manager（`QuickNote.Gitee` / `gitee:default`），支持更新与删除，前端不读取明文。
- 连接测试：读取远端默认分支、分支列表与空仓库状态。
- 首次连接：克隆到空目录；已有笔记库初始化 Git；空远端推送初始提交；非空且无共同历史时阻止覆盖。
- 同步中心：仓库信息、连接状态、设备、最近同步、本地/远端/冲突数量、预览、执行、取消、历史。
- 双向同步：本地新增/修改/删除/重命名、远端新增/修改/删除、不同文件双向合并、普通 Push。
- 同步预览：删除单独显示；二进制标记；冲突路径；被跳过的敏感/本地文件。
- 冲突中心：本地/远端/基础版本、手动合并编辑区、保留本地、保留远端、另存为两个文件；所有操作二次确认。
- 同步历史：时间、设备、结果、新增/修改/删除/拉取/推送数量，最多 50 条，不含正文。
- 同步前保存：主窗口与快速窗口 flush 成功后才预览/执行。
- 托盘“同步中心”入口与主窗口同步入口。
- 错误码 `SYNC_NOT_CONFIGURED`。
- M5 E2E 22 项与临时 bare remote Rust 集成测试。

### Changed

- `git_configure_remote`、`git_test_remote`、`sync_preview`、`sync_execute`、`sync_cancel` 从占位实现变为正式实现。
- 同步仅远端领先使用 `merge --ff-only`；双方分叉普通 merge，避免无意义合并提交。
- `.gitignore` 在首次初始化时补充本地数据/敏感文件规则（不覆盖已有文件）。
- 状态栏里程碑更新为 M5；设置页新增同步中心入口。

### Fixed

- 发布版（Windows GUI 子系统、无控制台）Git for Windows 偶发 `0xC000013A`（`STATUS_CONTROL_C_EXIT`）导致同步随机失败；所有 Git 子进程改用 `CREATE_NO_WINDOW` 创建标志。

### Not implemented

- SSH 远端（第一版只支持 HTTPS）。
- 真实 Gitee 仓库、真实 Token、网络中断与权限不足的人工验收。
- Git LFS、大仓库性能优化。
- 文件系统 watcher（保留 3 秒轮询）。
- 逐行 diff / 三方合并可视化。

### Tests

- `npm run test`：63 个前端测试通过。
- `cargo test`：105 个 Rust 测试通过（含临时 bare remote 同步集成测试）。
- `npm run test:e2e:m5`：22/22 通过。
- `npm run test:e2e`：M1 10/10、M2 19/19、M3 48/48、M5 22/22、M4 24/24，合计 123/123。
- 发布版 EXE：M5 E2E 22/22 通过（CDP 9227、`tauri.localhost`）。

## [M4] - 2026-11-20

### Added

- 独立快速记录窗口 `quick-capture`：CodeMirror 6 行内渲染、表格、代码块、图片粘贴、自动保存、保存并继续、保存并关闭、打开主窗口。
- 全局快捷键 `Ctrl+Shift+N`：启动注册、用户修改、注销旧键、冲突提示、连续触发复用同一窗口；窗口隐藏到托盘后仍有效。
- 系统托盘：打开 QuickNote、快速记录、同步占位（M5）、退出 QuickNote；左键单击显示主窗口。
- 主窗口关闭按钮隐藏到托盘；设置页新增快捷键设置与“退出 QuickNote”。
- 退出协调：向主窗口与快速窗口发送 flush 请求，全部成功才退出；失败或 8 秒超时取消退出并提示。
- 快速窗口创建/保存后通知主窗口刷新笔记列表；主窗口支持 `Ctrl+N` 新建。
- 错误码 `SHORTCUT_CONFLICT`；`AppConfig.quickCaptureShortcut` 与 `ShortcutStatus` DTO。
- `useEditorAssets` 共用图片粘贴/拖放/链接打开逻辑，主窗口与快速窗口行为一致。
- 快速记录文件名为 `快速记录 YYYY-MM-DD HH-mm-ss.md`，默认 `Inbox`，同名自动追加序号。
- M4 E2E 24 项：窗口复用、真实 OS 快捷键、快捷键冲突、自动保存、图片粘贴、表格关闭提交、保存失败阻止关闭、右上角关闭提交、隐藏到托盘、双窗口并行编辑、同文件 revision 冲突、SVG CSP、200% 缩放、退出阻塞与成功退出。

### Changed

- `system_show_quick_window`、`system_register_shortcut`、`system_unregister_shortcut` 从占位实现变为正式实现。
- `system_quit` 改为退出协调入口，不再直接 `app.exit(0)`。
- 主窗口关闭按钮不再直接关闭应用，而是保存后隐藏到托盘。
- 数据模型文档与实际文件名规则统一：标题作为文件名，快速记录使用时间戳标题。
- 图片相对路径规则统一为“相对当前笔记目录”，由 `qnasset` 在 Rust 侧安全解析。

### Not implemented

- Gitee 双向同步（M5）。
- 文件系统 watcher（保留 3 秒轮询；M4 未影响保存稳定性）。
- 托盘菜单真实点击的自动化；已通过托盘命令链路、全屏截图与人工操作验证。
- 物理中文输入法人工验收仍待用户完成（M4 已用 CDP composition + 真实窗口回归）。
- 表格单块源码切换、行列拖动、单元格多选。

### Tests

- `npm run test`：63 个前端测试通过。
- `cargo test`：75 个 Rust 测试通过。
- `npm run test:e2e`：M1 10/10、M2 19/19、M3 48/48、M4 24/24，合计 101/101。
- 发布版 EXE：M4 E2E 24/24；NSIS 安装包 3.61 MiB。

## [M3] - 2026-11-20

### Added

- Typora 式行内渲染：标题、粗体、斜体、删除线、行内代码、引用、链接、图片、表格、代码块。
- 标记隐藏与恢复：光标进入标题/强调/链接/引用/图片时显示 Markdown 标记或源码。
- 表格 Inline Widget：默认隐藏源码、单元格直接编辑、Tab/Shift+Tab、末格 Tab 新增行、增删行列、列对齐、撤销/重做、长表格分页。
- 图片 Widget：即时渲染、尺寸、失败提示、点击进入源码。
- 图片安全协议 `qnasset`：允许工作区内 `../assets`，拒绝绝对路径、协议 URL、越界路径与越界符号链接。
- 剪贴板图片：`Ctrl+V`、工具栏“粘贴图片”；图片保存为 PNG 到 `assets/images/`。
- 文件拖放：Tauri DragDrop → 导入 → 插入相对路径。
- 代码块：语言标识、语法高亮、复制代码、围栏隐藏、块内编辑、离线语言资源。
- 链接：普通点击编辑、Ctrl+点击打开、悬停 URL、右键打开/复制/编辑。
- 链接安全：仅允许 http/https/mailto，前后端双重校验。
- 行内/源码模式切换（Compartment，不改文档与撤销历史）。
- 恢复中心：展示、恢复、删除恢复草稿。
- 窗口关闭前提交当前表格单元格输入。
- M3 E2E 48 项、M3 单元测试、发布版 EXE 全量 E2E 验证。

### Changed

- 正式编辑器默认行内渲染，CodeMirror 6 生产 chunk 拆分为编辑器主包 + 按需语言包。
- 图片附件统一保存到工作区 `assets/images/`。
- 新增 `@codemirror/language-data`、`arboard`、`image`、`percent-encoding`、`url`、`open` 依赖。
- 状态栏里程碑更新为 M3。

### Not implemented

- 快速记录窗口与全局快捷键（M4）。
- Gitee 双向同步（M5）。
- 文件系统 watcher（保留 3 秒轮询）。
- 物理中文输入法人工验收、真实 OS 拖拽手势人工验收。
- 表格单块源码切换、行列拖动、单元格多选。
- 引用式链接打开、图片 alt/title 弹窗编辑。

### Tests

- `npm run test`：59 个前端测试通过。
- `cargo test`：66 个 Rust 测试通过。
- `npm run test:e2e`：M1 10/10、M2 19/19、M3 48/48。
- 发布版 EXE：M3 E2E 48/48。
- `npm run tauri build`：NSIS 安装包 3.48 MiB。

## [M2] - 2026-11-20

### Added

- 工作区只读预览：选择目录后展示文件夹数、Markdown 数、其他文件数与样例，确认后才切换。
- 文件夹树：层级展开/收起、文件夹筛选、全部笔记/最近编辑/置顶/回收站视图。
- 笔记新建、读取、编辑、重命名、移动到文件夹、删除到回收站、从回收站恢复。
- 600ms 防抖自动保存、`Ctrl+S` 立即保存、底部保存状态。
- 串行保存队列、SHA-256 revision 校验、Rust 工作区/文件写锁、原子写入。
- 外部修改 3 秒轮询；冲突时暂停自动保存，提供“载入磁盘版本”与“另存为副本”。
- 恢复草稿：编辑后约 1 秒写入 AppData，打开笔记时提示恢复或丢弃；保存成功自动清理。
- 窗口关闭前自动保存；保存失败阻止关闭并提示。
- 回收站：复制并校验 SHA-256 后删除原件；同名恢复自动使用 `-restored` 后缀。
- 置顶与最近编辑元数据，保存在 AppData，不写入笔记仓库。
- 标题与正文中文全文搜索、文件夹筛选、结果高亮、增量索引、损坏自动重建、手动重建入口。
- 工作区预览、新建、重命名、移动、删除确认对话框与右键菜单。
- M2 E2E 测试（19 项）与前端保存队列/会话测试（11 项）。

### Changed

- `workspace_select_root` 改为返回只读预览，确认后由 `workspace_set_root` 切换。
- `NoteSummary` 增加 `pinned` 与 `lastOpenedAt`；`SearchHit` 增加 `modifiedAt` 与 `matchInTitle`。
- CodeMirror 6 从只读预览开放为正式 Markdown 源码编辑。
- M1 的未实现命令测试改用 `sync_execute`（Gitee 同步仍在 M5）。
- 新建笔记使用标题作为文件名，同名自动追加序号。

### Not implemented

- 完整 Typora 式行内渲染、表格/图片/代码块 Widget（M3）。
- 快速记录窗口与全局快捷键（M4）。
- Gitee 双向同步（M5）。
- 文件夹新建/删除/重命名、拖放移动、实时文件监听、独立恢复中心。

### Tests

- `npm run test`：19 个前端测试通过。
- `cargo test`：55 个 Rust 测试通过。
- `npm run test:ipc`：10/10。
- `npm run test:e2e:m2`：19/19。
- `npm run tauri build`：NSIS 安装包生成。

## [0.1.0] - 2026-11-20

### Added

- 建立 QuickNote 正式工程：Tauri 2 + Vue 3 + TypeScript strict + Vite + Rust。
- 建立前端分层：`app`、`features`、`services`、`stores`、`types`、`styles`。
- 建立 Rust 分层：`commands`、`domain`、`services`、`filesystem`、`git`、`security`、`windows`。
- 统一错误 DTO 与错误码（`WORKSPACE_NOT_CONFIGURED`、`PATH_OUTSIDE_WORKSPACE`、`NOT_IMPLEMENTED` 等）。
- 统一前端 IPC 封装 `invokeCommand` 与错误归一化 `normalizeApiError`。
- 文件日志与敏感信息脱敏；日志位于应用配置目录，不写入笔记仓库。
- 原子写入工具（临时文件 + flush/sync + 原子替换）。
- 工作区路径规范化、Windows 保留名检查与路径穿越防护。
- Windows 凭据管理器封装接口（`CredentialStore` + `WindowsCredentialStore`）。
- Git CLI 安全调用封装：参数数组、固定工作目录、超时、输出限长、交互提示禁用、错误分类。
- 仓库级 Git 互斥锁基础实现。
- CodeMirror 6 正式依赖与 Editor Adapter；撤销历史默认深度 100；源码为唯一数据源。
- 主窗口 UI 骨架：顶部工具栏、左侧导航、笔记列表、只读编辑器、底部状态栏、亮/暗主题基础结构。
- 设置页：主题、工作区状态、前后端诊断。
- 编辑器挂载试验页：可编辑的临时缓冲区与撤销/重做。
- 测试体系：Vitest 单元测试、Rust 单元测试、CDP 前后端通信冒烟测试。
- ESLint、Prettier、rustfmt、Clippy、TypeScript strict 配置。
- 单实例插件，降低多 WebView2 实例争用用户数据目录的风险。

### Not implemented

- 笔记新建、保存、自动保存、重命名、移动、回收站（M2）。
- 标题/正文搜索（M2）。
- 完整 Typora 式行内渲染、表格/图片/代码块 Widget（M3）。
- 快速记录窗口与全局快捷键（M4）。
- Gitee 双向同步（M5）。

以上命令已建立接口契约，调用时返回明确的 `NOT_IMPLEMENTED`，不伪装成功。

### Preserved

- `spike/` 下 Phase 0 / 0.5 / 0.6 技术验证工程与证据未删除、未覆盖。
- `docs/TECH_SPIKE_REPORT.md`、`docs/TECH_SPIKE_PHASE_05_REPORT.md`、`docs/TECH_SPIKE_PHASE_06_REPORT.md` 未修改。
