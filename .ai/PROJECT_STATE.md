# QuickNote 项目状态

## 项目基线

- 名称：QuickNote
- 平台：Windows 10/11 x64
- 桌面：Tauri 2.12.7
- 前端：Vue 3.5 + TypeScript 6.0 strict + Vite 8.3
- 后端：Rust 1.100
- 编辑器：**CodeMirror 6（2026-11-20 正式冻结）**；Typora 式行内渲染，源码唯一权威
- 存储：用户选择的本地文件夹，普通 Markdown 文件；不使用 SQLite 作为正文副本
- 快速记录：主窗口内新建 + 全局快捷键独立窗口（M4）
- 同步：手动 Gitee 双向同步（M5）
- 默认快捷键：Ctrl + Shift + N

## 当前阶段

**M5.2-C1 统一 Provider 架构迁移已完成；等待用户验收。Gitee OAuth/Broker 尚未开始。**

- Gitee 配置、Token 安全存储、连接测试、克隆/初始化、同步预览、执行、取消、冲突中心、同步历史已实现。
- M5 真实 Tauri E2E 22/22 通过；全量 E2E（M1/M2/M3/M5/M4）合计 123/123 通过。
- M5.1 完成同步安全复核：修复 Basic 认证头脱敏缺口、嵌套父仓库误识别、无本地提交预览警告，并增加 5000 文件扫描上限提示。
- M5.2-A 完成 Gitee OAuth、GitHub App、仓库 API、Git HTTPS 与 Client Secret 方案验证。
- M5.2-B 完成 GitHub Device Flow、多账号、安装检测、仓库列表/创建、工作区绑定与 M5 Git 认证接入。
- M5.2-B.1 使用真实 GitHub App 完成 Device Flow、API、私有仓库创建、Git Clone/Fetch/Push、Token 轮换与 App 内同步。
- M5.2-B.2 完成文档统一、Token 生命周期补测（网络异常/invalid_grant/Vault 失败/并发刷新）与 Provider 迁移计划；修复 `needs_reauth` 序列化与 Vault 失败状态。
- M5.2-C1 完成 Provider Trait/Registry、GitHub 适配器、Account/Credential/Repository 服务拆分、账户旧状态兼容迁移；CloudService 保留 Facade，IPC/DTO 不变。
- 真实第二账号、只读仓库、App 未安装、撤销授权、自然 8 小时过期仍为 NOT_TESTED。

- 正式工程代码位于仓库根目录。
- 远程仓库：`https://github.com/zhang-junxiong/QuickNote`（私有），M1/M2 已推送。
- 技术验证 PoC 与报告保留在 `spike/` 与 `docs/TECH_SPIKE_*`，未删除、未覆盖。
- M2 使用 JSON 搜索索引，未引入 SQLite；Markdown 仍是唯一权威正文来源。
- M3 行内渲染、表格、图片、代码块、链接与恢复中心已进入正式工程。

## 已确定决策

1. 产品名称 QuickNote。
2. 仅以 Windows 桌面软件为首发目标。
3. 默认 Typora 式所见即所得编辑。
4. 支持切换源码模式。
5. 用户自行选择笔记根目录。
6. 快速记录同时支持主界面和独立快捷窗口。
7. Gitee 同步由用户手动触发。
8. 本地 Markdown 是正文唯一权威来源。
9. Vditor 不作为正式编辑器内核。
10. Milkdown 不作为首选。
11. CodeMirror 6 + 行内渲染为正式编辑器内核。
12. 表格使用行内渲染，点击单元格编辑，Tab/Shift+Tab 导航。
13. 链接交互：Ctrl + 点击打开，普通点击编辑。
14. 撤销历史默认 100 步。
15. 图片允许相对路径，最终解析文件必须位于笔记根目录内。
16. 文件写入使用临时文件 + 原子替换；自动保存使用 revision 校验与串行队列。
17. Git 写操作使用仓库级互斥；Token 使用 Windows 凭据管理器。
18. 搜索索引位于 `%APPDATA%\QuickNote\index\<workspace-hash>.json`，可重建，不写入笔记仓库。
19. 回收站、恢复草稿、置顶/最近编辑元数据位于 `%APPDATA%\QuickNote`，不写入笔记仓库。
20. 保存与新建/重命名/移动/删除共用工作区结构锁，防止保存复活已移动或已删除文件。
21. 外部修改检测采用 3 秒轮询；冲突必须用户手动选择载入磁盘版本或另存副本。
22. 新建笔记使用标题作为文件名，同名自动追加 `-2`、`-3`，不覆盖。
23. 表格默认以 block Widget 就地替换源码；单元格提交只替换单元格 range，增删行列只替换表格块。
24. 图片通过 `http://qnasset.localhost/?note=<note>&src=<src>` 加载；允许工作区内 `../assets`，canonicalize 后必须位于根目录内。
25. 图片附件统一保存到工作区 `assets/images/`，插入相对笔记目录的路径。
26. 链接只允许 http/https/mailto；前端与 Rust 双重校验。
27. 行内/源码模式通过 CodeMirror Compartment 切换，不重建 EditorView、不改撤销历史。
28. 长表格每页 100 行；长代码块依赖 CodeMirror 视口虚拟化。
29. M3 保留 3 秒轮询，文件系统 watcher 推迟到 M6 评估。
30. 快速窗口 label 固定为 `quick-capture`；重复触发快捷键只复用并聚焦，不创建重复窗口。
31. 快速记录默认写入 `Inbox/快速记录 YYYY-MM-DD HH-mm-ss.md`；“保存并继续”创建下一条时间戳笔记。
32. 主窗口关闭按钮保存后隐藏到托盘；彻底退出只能通过托盘菜单、设置页退出按钮或 `system_request_quit`。
33. 退出协调由 Rust `QuitCoordinator` 管理；全部窗口 flush 成功才 `app.exit(0)`，失败或 8 秒超时取消退出。
34. 全局快捷键使用 `tauri-plugin-global-shortcut`；配置项 `quickCaptureShortcut` 默认 `Ctrl+Shift+N`；冲突返回 `SHORTCUT_CONFLICT` 并恢复旧键。
35. 快速窗口与主窗口共用 `useEditorAssets` 与 note-session；不另建保存服务。
36. Gitee 同步仅支持 HTTPS；Token 存 Windows Credential Manager，经子进程环境变量注入 Git，不进入 argv/日志/配置。
37. 同步使用 fetch + merge-base 比较；同一路径双方修改、删除对修改、二进制冲突均停止自动同步。
38. 仅远端领先使用 `merge --ff-only`；双方分叉普通 merge；已确认冲突方案后才允许 `-X ours`。
39. 同步提交信息为 `QuickNote sync: <device> <timestamp>`，不含正文。
40. 同步历史、冲突解决方案和冲突备份位于 AppData `sync/`，不写入笔记仓库。
41. 发布版默认拒绝本地路径远端；调试构建或显式 `QUICKNOTE_ALLOW_LOCAL_REMOTE=1` 允许本地 bare remote，仅用于自动化测试。
42. `.quicknote/`、日志、临时文件、`.env`、密钥文件不参与同步，但不会删除用户文件。
43. 仅当工作区根目录等于 Git 仓库根目录（`rev-parse --show-toplevel`）时才视为笔记仓库；嵌套在父仓库中的笔记目录会独立初始化，避免误操作父仓库。
44. 日志与错误 DTO 脱敏覆盖 `Authorization: Basic <base64>`；Token 只经子进程环境变量注入。
45. 首次同步扫描超过 5000 个文件时在预览中明确提示；本地仓库无提交且远端有内容时禁止自动同步并提示改用克隆。
46. 云端账户采用 Provider 抽象：Git Sync Engine 只依赖 `GitAuth`，不直接依赖 Gitee/GitHub OAuth 实现。
47. GitHub 使用 App Device Flow（EXE 不含 Client Secret）；Gitee 使用 OAuth Broker 持有 Client Secret；PAT 永久保留。
48. 多账号使用 UUID；Token 只存 Windows Credential Manager，JSON 仅保存账号元数据与 Credential Reference。
49. 一个工作区只绑定一个远端仓库；绑定固定 accountId，不随 UI 当前账号切换。
50. M5.2-A 仅做验证与设计；未修改产品代码、M5 同步逻辑或 Git 历史。
51. GitHub 使用 App Device Flow；EXE 只配置公开 Client ID（`GITHUB_APP_CLIENT_ID`），不使用 Client Secret、Private Key 或 Installation Token。
52. 云端 Token 存 Windows Credential Manager（`QuickNote.Cloud` / `<uuid>:access`、`:refresh`）；JSON 只保存元数据与引用。
53. 账号以 `(provider, providerUserId)` 唯一；UUID 为主键；一个工作区一个远端绑定；绑定固定 accountId。
54. M5 同步引擎保持只依赖 `GitAuth`；`CloudService::resolve_sync_context` 负责 OAuth/PAT 凭据解析。
55. M5.2-B 仅实现 GitHub；Gitee OAuth 与 Provider Trait 抽象留到 M5.2-C。
56. 同步引擎远端校验允许 Gitee/GitHub HTTPS（`validate_sync_remote_url`）；Gitee 配置页仍只允许 Gitee。
57. `AccountStatus` 使用 `snake_case` 序列化（`needs_reauth`），与前端和设计一致。
58. M5.2-B.2 只输出 Provider 迁移计划，不重构已通过的 GitHub 功能；M5.2-C 前再执行 Trait 拆分。
59. M5.2-C1 建立 `AccountProvider`、`RepositoryProvider`、`GitCredentialProvider` 与 `ProviderRegistry`；当前只注册 GitHub，Gitee 未注册并返回 `CLOUD_UNSUPPORTED`。
60. `CloudService` 保留为兼容 Facade；账号/会话/Vault/刷新归 `AccountService`，同步凭据归 `CredentialService`，仓库与绑定归 `RepositoryService`。
61. `AccountStatus` 读取兼容 `needsreauth`、`needs_reauth`、`active`、`revoked`；新写入统一 `snake_case`；单条坏记录只跳过该条。
62. 账户迁移使用原子写入并保留 `.pre-m5.2-c1.bak` 与 `.bak`；不读取、不删除、不重写 Credential Manager Token。
63. Gitee PAT 继续使用 `gitee:default` 与 `config.json`；无绑定或 `mode=pat` 时行为与 M5 一致，不强制迁移。

## 技术验证摘要

| 阶段 | 结论 | 报告 |
|---|---|---|
| Phase 0 | Tauri/保存/快捷键/Git/凭据基础设施通过；Vditor 不通过保真与 1MB 门槛 | `docs/TECH_SPIKE_REPORT.md` |
| Phase 0.5 | Milkdown 24 样本 11/24；CodeMirror 6 24/24，1MB 207ms | `docs/TECH_SPIKE_PHASE_05_REPORT.md` |
| Phase 0.6 | 表格/图片/代码块/行内渲染/光标/IME/1MB/DPI 验证通过；表格编辑只改单元格 range；资源协议拒绝路径穿越 | `docs/TECH_SPIKE_PHASE_06_REPORT.md` |

## M1 交付

- 正式工程骨架：`src/`、`src-tauri/`、`tests/`、根配置与锁文件。
- 前端分层：`app`、`components`、`features`、`services`、`stores`、`types`、`styles`。
- Rust 分层：`commands`、`domain`、`services`、`filesystem`、`git`、`security`、`windows`。
- 统一错误 DTO 与 23 个错误码。
- 前端统一 IPC 封装与错误归一化。
- 文件日志与日志脱敏。
- 原子写入、路径规范化、Windows 保留名检查、路径穿越防护。
- Windows 凭据管理器封装（只查询状态，不返回 Token 明文）。
- Git CLI 安全调用与只读仓库状态；仓库级互斥锁基础实现。
- CodeMirror 6 Editor Adapter；撤销历史深度 100；源码唯一数据源。
- 主窗口 UI 骨架：顶部工具栏、左侧导航、笔记列表、只读编辑器、状态栏、亮/暗主题。
- 设置页与诊断；编辑器挂载试验页。
- ESLint 10、Prettier 3、Vitest 5、rustfmt、Clippy 配置。
- NSIS 安装包构建。

- 接口契约：`docs/IPC_CONTRACT.md`
- M1 详细报告：`docs/M1_REPORT.md`
- M2 详细报告：`docs/M2_REPORT.md`
- M3 详细报告：`docs/M3_REPORT.md`
- M4 详细报告：`docs/M4_REPORT.md`
- M5 详细报告：`docs/M5_REPORT.md`

## M2 交付

- 工作区：原生目录选择、只读预览、确认后切换、非空目录保护、文件夹树、刷新。
- 笔记：新建、读取、编辑、600ms 自动保存、Ctrl+S、重命名、移动、删除到回收站、恢复。
- 数据安全：串行保存队列、SHA-256 revision、工作区/文件写锁、原子写入、外部修改轮询、冲突横幅、载入磁盘版本/另存副本、恢复草稿、窗口关闭前保存。
- 元数据：置顶与最近编辑，存储在 `%APPDATA%\QuickNote\workspaces\<hash>\meta.json`。
- 回收站：`%APPDATA%\QuickNote\trash\<hash>\<trash-id>\`；复制并校验 SHA-256 后删除原件；同名恢复自动加 `-restored`。
- 恢复草稿：`%APPDATA%\QuickNote\recovery\<hash>\`；打开笔记时提示恢复或丢弃。
- 搜索：标题+正文、中文子串、文件夹筛选、修改时间排序、结果高亮、增量刷新、损坏重建。
- UI：工作区预览对话框、文件夹树、最近编辑/置顶/回收站视图、右键菜单、新建/重命名/移动/删除对话框、保存状态、冲突与恢复草稿横幅。
- CodeMirror 6 正式开放源码编辑；行内渲染与 Widget 仍属于 M3。

## M2 验证结果

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过（TypeScript strict） |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 通过：4 个文件、19 个前端测试 |
| `npm run build` | 通过 |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：55 个 Rust 测试 |
| `npm run test:ipc` | 通过：10/10（M1 回归 + 错误 DTO + 编辑器挂载 + 主题持久化） |
| `npm run test:e2e:m2` | 通过：19/19（真实窗口 + 自动保存 + 外部冲突 + 回收站 + 中文搜索 + 1MB + 长路径） |
| `npm run tauri build` | 通过；NSIS `QuickNote_0.1.0_x64-setup.exe` |
| 发布版 EXE 启动 | 通过；窗口与 IPC 健康检查正常 |

## M3 交付

- 行内渲染：H1–H6、粗体、斜体、删除线、行内代码、引用、链接、图片、表格、代码块。
- 表格 Widget：默认隐藏源码、单元格直接编辑、Tab/Shift+Tab、末格 Tab 新增行、增删行列、对齐、撤销/重做、长表格分页。
- 图片 Widget：`../assets` 相对路径、尺寸显示、加载失败提示、点击进入源码、剪贴板粘贴、文件拖放、安全 `qnasset` 协议。
- 代码块 Widget：语言标识、语法高亮、复制、围栏隐藏、块内编辑、离线语言资源。
- 链接：普通点击编辑、Ctrl+点击打开、悬停 URL、右键打开/复制/编辑、危险协议拒绝。
- 模式切换：行内 / 源码，Compartment 切换不改文档与撤销历史。
- 恢复中心：展示、恢复、删除 AppData 恢复草稿。
- 附件：`assets/images/` 唯一命名、不覆盖、50MB 上限、图片尺寸。
- 数据安全：M2 保存链路完全复用；表格关闭前强制提交；图片协议拒绝工作区外路径。
- 性能：1MB、200 表格、500 图片、150 行长表格、5000 行代码块与 125%/150%/200% 缩放验证通过。

## M3 验证结果

| 检查 | 结果 |
|---|---|
| `npm run format:check` | 通过 |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 通过：7 个文件、59 个前端测试 |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：66 个 Rust 测试 |
| `npm run test:e2e` | 通过：M1 10/10、M2 19/19、M3 48/48（合计 77/77） |
| `npm run test:e2e:m3`（发布版 EXE） | 通过：48/48 |
| `npm run tauri build` | 通过；NSIS 安装包 3.48 MiB |
| 发布版 EXE 完整 M3 E2E | 通过，含图片协议、剪贴板、拖放、1MB、200 表格、500 图片、缩放与恢复中心 |

## M4 交付

- 快速窗口：独立 `quick-capture` WebView2 窗口，复用 CodeMirror 6 行内渲染、表格、代码块、图片粘贴与 note-session 自动保存。
- 快速记录流程：默认 Inbox 时间戳文件名、保存并继续、保存并关闭、打开主窗口、关闭失败保持窗口。
- 全局快捷键：启动注册、用户修改、注销旧键、冲突提示、真实 OS 热键呼出、重复触发复用。
- 系统托盘：打开、快速记录、同步占位、退出；托盘图标与菜单已创建，主窗口关闭隐藏。
- 退出协调：主/快窗口 flush 全部成功才退出；保存失败或超时阻止退出并提示。
- 多窗口一致性：不同文件并行编辑；同文件旧 revision 写入返回 `EXTERNAL_MODIFICATION_CONFLICT`；快速窗口创建后主窗口自动刷新。
- 复用 M2：未新增保存服务；表格关闭前调用 `flushActiveTableEdit()`，随后 `session.flush()`。
- 遗留处理：SVG CSP/脚本不执行已验证；200% 缩放布局验证；DATA_MODEL/ARCHITECTURE 文件名与图片相对路径规则已与实现统一。

## M4 验证结果

| 检查 | 结果 |
|---|---|
| `npm run format:check` | 通过 |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 通过：8 个文件、63 个前端测试 |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：75 个 Rust 测试 |
| `npm run test:e2e` | 通过：M1 10/10、M2 19/19、M3 48/48、M4 24/24（101/101） |
| `npm run tauri build` | 通过；NSIS 安装包 3.61 MiB |
| 发布版 M4 E2E | 通过：24/24 |
| 截图 | `.screenshots/m4-quick-capture.png`、`m4-quick-capture-ime.png`、`m4-quick-capture-200.png`、`m4-tray.png`、`m4-tray-closeup.png` |

## M5 交付

- Gitee 配置：仓库 URL、用户名、Token、默认分支、设备名称；测试连接读取默认分支与分支列表。
- Token：Windows Credential Manager（`QuickNote.Gitee` / `gitee:default`）；支持更新、删除、断开连接；不返回明文。
- 首次连接：支持克隆到空目录、将已有笔记目录初始化为 Git 仓库；空远端可推送初始提交；非空且无共同历史时阻止自动覆盖。
- 同步中心：仓库信息、连接状态、设备、最近同步、本地/远端/冲突数量、预览、执行、取消、历史。
- 双向同步：fetch + merge-base 差异；本地新增/修改/删除/重命名；远端新增/修改/删除；不同文件双向合并；普通 Push。
- 冲突中心：本地/远端/基础版本、手动合并、保留本地、保留远端、另存为两个文件；所有操作二次确认并先备份。
- 删除同步：本地删除与远端删除进入预览；远端删除不覆盖本地未提交修改。
- 设备与历史：提交 `QuickNote sync: <device> <timestamp>`；历史最多 50 条，不含正文。
- 安全：Token 不进入配置/日志/argv/仓库；Git 参数数组、固定 cwd、禁用 hooks、超时、输出限长；仓库级互斥；重复点击拒绝。
- 同步前保存：主窗口与快速窗口 flush 成功后才预览/执行；快速窗口失败取消同步。

## M5 验证结果

| 检查 | 结果 |
|---|---|
| `npm run format:check` | 通过 |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 通过：8 个文件、63 个前端测试 |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：105 个 Rust 测试（含临时 bare remote 同步集成测试） |
| `npm run test:e2e:m5` | 通过：22/22 |
| `npm run test:e2e` | 通过：M1 10/10、M2 19/19、M3 48/48、M5 22/22、M4 24/24（123/123） |
| `npm run tauri build` | 通过；NSIS 安装包 3.77 MiB |
| 发布版 M5 E2E | 通过：22/22（CDP 9227、`tauri.localhost`） |
| 截图 | `.screenshots/m5-sync-preview.png`、`m5-conflict-dialog.png`、`m5-sync-conflict.png`、`m5-sync-history.png` |

## M5.1 交付

- 同步安全复核：Token 日志/异常/诊断、Git 环境变量注入、Fetch 后状态判断、non-fast-forward、冲突备份、删除、未跟踪文件、自动保存并发、双窗口 Flush、取消。
- 修复 `Authorization: Basic <base64>` 未完全脱敏；日志与错误 DTO 均覆盖。
- 修复嵌套父仓库误识别：`rev-parse --show-toplevel` 必须等于工作区根目录，避免操作父仓库。
- 预览在“本地仓库无提交 + 远端有内容”时明确警告并禁止自动同步；首次扫描超过 5000 个文件时提示预览截断。
- 真实 Gitee 验收计划、安全复核报告与用户指南：
  `docs/M5_1_ACCEPTANCE_PLAN.md`、`docs/M5_1_SECURITY_REVIEW.md`、`docs/GITEE_USER_GUIDE.md`。
- M5 E2E 的固定等待改为等待实际预览内容，避免网络/fetch 时延导致误报。

## M5.1 验证结果

| 检查 | 结果 |
|---|---|
| `cargo fmt --all` / `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：108 个 Rust 测试（M5 105 + 新增 3） |
| `npm run test:e2e`（开发版） | 通过：M1 10/10、M2 19/19、M3 48/48、M5 22/22、M4 24/24（123/123） |
| `npm run tauri build` | 通过；NSIS 安装包 3.77 MiB |
| 发布版 M5 E2E | 通过：22/22（CDP 9227、`tauri.localhost`） |

## M5.2-A 交付

- 可行性报告：Gitee OAuth 授权码/刷新/撤销、GitHub App Device Flow/Refresh、Git HTTPS、仓库 API、Client Secret 方案对比。
- Provider 架构：AccountProvider、RepositoryProvider、GitCredentialProvider、ProviderRegistry、AccountService、CredentialVault、RepositoryService。
- 多账号数据模型：CloudAccount、CloudCredential、RepositoryInfo、WorkspaceRemoteBinding；UUID + Credential Reference；一个工作区一个绑定。
- 安全设计：Gitee Broker 持有 Secret、GitHub Device Flow 无 Secret、state/PKCE、刷新单飞与原子写入、Token 不入日志/argv/URL/JSON。
- 开发计划：M5.2-B GitHub 先行、M5.2-C Gitee Broker、M5.2-D 多账号 UI、M5.2-E 兼容与审计。
- API 矩阵：Gitee/GitHub 端点、权限、Token 生命周期、Git HTTPS 与待实测项。
- 文档：
  `docs/M5_2_OAUTH_FEASIBILITY.md`、`docs/M5_2_PROVIDER_ARCHITECTURE.md`、`docs/M5_2_ACCOUNT_DATA_MODEL.md`、`docs/M5_2_SECURITY_DESIGN.md`、`docs/M5_2_DEVELOPMENT_PLAN.md`、`docs/M5_2_API_MATRIX.md`。

## M5.2-A 验证结果

| 检查 | 结果 |
|---|---|
| Gitee OAuth Token 端点假凭据探测 | `401 invalid_client`（Doorkeeper），端点可达 |
| GitHub Device Code 端点假凭据探测 | `404 Not Found`，端点可达 |
| 真实 OAuth 授权 / Token / Git HTTPS | **未执行，待用户提供独立测试应用后实测** |
| 正式产品代码与 M5 同步逻辑 | 未修改 |
| 真实笔记仓库 / 真实 Token | 未连接、未读取、未索取 |

## M5.2-B 交付

- GitHub App Device Flow：授权码、轮询、取消、过期/拒绝/降频处理。
- 多账号：UUID、`(provider, providerUserId)` 唯一、重复登录更新、独立 Refresh Token 与刷新锁。
- 安装检测：`/user/installations`、安装仓库、用户仓库合并；未安装/未选仓库引导。
- 仓库：私有/只读标记、默认分支、搜索、分页；创建个人/组织私有仓库。
- 绑定：`cloud/bindings/<workspace-hash>.json`；检查权限/分支/本地 Git/远端空仓库；设置 origin；解绑保留 `.git` 与笔记。
- 同步接入：`resolve_sync_context` 返回 GitHub `GitAuth`（`x-access-token`）；M5 同步算法不变；Gitee PAT 兼容。
- 前端：`/cloud` 云端账户页、Device Flow 对话框、仓库列表、创建仓库、绑定面板、同步中心联动。
- Token：Windows Credential Manager；JSON 不含 Token；日志脱敏。
- 文档：`docs/M5_2_B_REPORT.md`、`docs/GITHUB_APP_USER_GUIDE.md`、`docs/CLOUD_ACCOUNT_UI.md`。

## M5.2-B 验证结果

| 检查 | 结果 |
|---|---|
| `cargo fmt` / `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：126 个 Rust 测试（108 + 12 云端 + 1 项 GitHub 远端校验 + 5 项 Token 生命周期） |
| `npm run test:e2e:m5.2b`（Mock GitHub + 本地 bare remote） | 通过：13/13 |
| `npm run test:e2e`（开发版） | 通过：M1 10/10、M2 19/19、M3 48/48、M5 22/22、M4 24/24（123/123） |
| 真实 GitHub 授权 / 仓库 / Git HTTPS | 通过（M5.2-B.1 真实验收；自然过期/撤销/多账号/组织仓库待验证） |
| `npm run tauri build` | 通过；NSIS 安装包 5.11 MiB |
| 发布版 M5 E2E | 通过：22/22（云端未配置时仅提示，不影响 PAT） |
| 截图 | `.screenshots/m5_2b-device-login.png`、`m5_2b-account.png`、`m5_2b-repositories.png`、`m5_2b-create-repository.png`、`m5_2b-bind-preview.png`、`m5_2b-binding.png`、`m5_2b-sync-result.png`、`m5_2b-release-provider-disabled.png` |

## M5.2-B.1 真实 GitHub 验收

- 真实 Device Flow：独立脚本 + 发布版 QuickNote App 均授权成功，账号 `zhang-junxiong`。
- 真实 API：`/user`、安装、安装仓库、用户仓库、仓库详情、创建个人私有仓库全部成功。
- 真实 Git HTTPS：User Access Token + `x-access-token` 完成 Clone/Fetch/Push；刷新后再次 Push 成功。
- 真实 Token 刷新：Access 8 小时 / Refresh 约 6 个月；立即轮换成功，旧 Access 返回 401，新 Access API 与 Git 均可用。
- App 内真实同步：绑定 `zhang-junxiong/quicknote-m5-2b1-app-1795246790361`，预览/首次同步/同步后预览全部通过。
- 修复：M5 远端 URL 校验只允许 Gitee；新增 `validate_sync_remote_url` 支持 GitHub HTTPS，`preview`/`execute`/`remote_info` 使用；发布版重建后复测通过。
- 安全检查：`accounts.json`、绑定 JSON、日志不含 Token；Credential Manager 存在 `QuickNote.Cloud` 条目；未使用 Private Key。
- 真实测试仓库保留（不删除）：
  - `zhang-junxiong/quicknote-m5-2b1-1795246628713`
  - `zhang-junxiong/quicknote-m5-2b1-app-1795246790361`
- 详细报告：`docs/M5_2_B1_REAL_GITHUB_ACCEPTANCE.md`。

## M5.2-B.1 验证结果

| 检查 | 结果 |
|---|---|
| 真实 Device Flow（脚本 + App） | PASS |
| 真实用户资料 / 安装检测 / 仓库列表 | PASS |
| 真实个人私有仓库创建 | PASS |
| 真实 Git Clone / Fetch / Push（User Access Token） | PASS |
| 真实 Token 刷新轮换 + 刷新后 Git Push | PASS |
| App 内真实同步预览 / 执行 / 复预览 | PASS |
| Token 不进入 JSON/绑定/日志 | PASS |
| Credential Manager 条目 | PASS |
| 自然 8 小时过期 / 撤销授权 / 真实多账号 / 组织仓库 / 只读仓库 | NOT_TESTED |
| Mock E2E / 全量 E2E / 发布版 M5 E2E | 13/13 / 123/123 / 22/22 |
| 发布版构建 | 通过；NSIS 5.11 MiB |

## M5.2-B.2 收尾与迁移准备

- 文档统一：M5_2_B 旧结论、真实/Mock 分栏、B.1 真实结果、`validate_sync_remote_url` 修复均已记录。
- Token 生命周期补测：
  - 网络异常：旧 Refresh 保留，账号保持 active。
  - `invalid_grant`：标记 `needs_reauth`。
  - Vault 写入失败：标记 `needs_reauth`，不使用未保存 Token。
  - 并发刷新：账号级 single-flight，只产生一个新 Token。
  - 自然 8 小时过期、崩溃恢复：NOT_TESTED。
- 修复 `AccountStatus` 序列化为 `needsreauth` 的问题；改为 `needs_reauth` 并加测试。
- Provider 迁移计划：`docs/M5_2_PROVIDER_MIGRATION_PLAN.md`；本阶段不改代码。
- 真实第二账号、只读仓库、App 未安装、授权范围移除、撤销授权：NOT_TESTED（缺少独立账号/仓库，撤销会中断现有验收）。
- 验证结果：
  - `cargo test` 126/126。
  - Mock E2E 13/13。
  - 全量 E2E 123/123。
  - `npm run tauri build` 通过，NSIS 5.11 MiB。

## M5.2-C1 统一 Provider 架构迁移

- 账户兼容：
  - `AccountStatus` 手写反序列化，接受 `active`、`needs_reauth`、`needsreauth`、`revoked`；未知值返回明确错误。
  - `accounts.json` 逐条解析；单条坏记录跳过并保留原文件，不清空整个列表。
  - 旧值 `needsreauth` 在无坏记录时原子迁移为 `needs_reauth`，保留 `accounts.json.pre-m5.2-c1.bak` 与 `.bak`。
  - 未读取、未删除、未重写 Credential Manager Token。
- Provider 抽象：`ProviderId`、`ProviderCapabilities`、`CloudError`、`AuthChallenge`、`LoginOutcome`、`TokenSet`、`RepositoryPage`、`GitCredential`、`SecretString`。
- Trait：`AccountProvider`、`RepositoryProvider`、`GitCredentialProvider`；异步使用 `async-trait`，对象安全。
- Registry：支持注册/查找；GitHub 已注册，Gitee 未注册；未注册返回 `CLOUD_UNSUPPORTED`；Provider 初始化失败不影响 PAT。
- GitHub 适配器：`GitHubProvider` 包装现有 `GitHubClient`；`GitHubGitCredentialProvider` 返回 `x-access-token`；未重写 Device Flow/刷新/仓库 API。
- 服务拆分：
  - `AccountService`：账号、登录会话、Vault、刷新单飞、`needs_reauth`、退出。
  - `CredentialService`：绑定/PAT → `GitAuth`。
  - `RepositoryService`：仓库、组织、创建、绑定/解绑、`origin`、绑定摘要、远端探测。
  - `CloudService`：兼容 Facade，原方法签名与命令不变。
- PAT：`gitee:default`、`config.json`、无绑定/`mode=pat` 路径不变；未强制迁移。
- 文档：`docs/M5_2_C1_REPORT.md`、`docs/M5_2_PROVIDER_MIGRATION_RESULT.md`。

## M5.2-C1 验证结果

| 检查 | 结果 |
|---|---|
| `cargo fmt --all` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 130/130 通过 |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 63/63 通过 |
| `npm run test:e2e`（开发版） | 123/123 通过 |
| Mock GitHub E2E | 13/13 通过 |
| 真实 GitHub 回归（账号/仓库/Fetch/Push） | 9/9 通过 |
| `npm run tauri build` | 通过；NSIS 5.13 MiB |

真实回归使用现有真实账号 `zhang-junxiong` 与保留测试仓库 `zhang-junxiong/quicknote-m5-2b1-app-1795246790361`，未删除仓库、未修改用户真实笔记。真实 Device Flow、真实 Token 刷新与真实 Clone 本轮未重跑，标记 NOT_TESTED。

## 已知风险与限制

1. 搜索索引在 AppData 保存正文派生副本；不是正文来源，可删除后重建。
2. 外部修改检测为 3 秒轮询，不是实时文件监听；冲突需手动解决，不自动合并。
3. 不支持拖放移动笔记；使用右键“移动到…”。
4. 文件夹仅支持浏览、展开/收起与筛选，不支持新建/删除/重命名文件夹。
5. 表格增删行列会规范化该表格块的空白格式；表格之外内容不变。
6. 表格源码编辑仅通过全局“源码”模式，没有单表格源码切换。
7. 长表格每页 100 行，不是表格内部逐行虚拟化。
8. 表格输入 400ms 防抖；窗口正常关闭会提交，异常强杀可能丢失最后 400ms 单元格输入。
9. 图片支持 png/jpg/jpeg/gif/webp/bmp/svg；SVG 以 `<img>` + 限制性 CSP 加载。
10. 引用式链接暂不支持 Ctrl+点击打开；仅内联链接支持。
11. 文件系统 watcher 未实现，保留 3 秒轮询。
12. 中文 IME 使用 CDP composition 验证；物理输入法人工验收仍待完成。
13. 原生 OS 拖拽手势未自动化；已通过 Tauri 事件链 + 导入命令验证。
14. 同一文件双窗口冲突通过第二个 WebView 调用旧 revision 写入验证；快速窗口 UI 不支持打开既有文件。
15. 单篇笔记上限 8MB；超过后拒绝打开与保存。
16. 200% 缩放下 CDP 截图可能空白；布局与 Widget 已验证。
17. 代码高亮语言 chunk 按需加载；离线包已包含，总量约 1.73MB。
18. 快速窗口为单实例复用；同一时刻只支持一条快速记录会话，“保存并继续”创建下一条。
19. 托盘菜单点击未做自动化 UI 驱动；已通过托盘命令链路、截图与人工操作验证。
20. 全局快捷键冲突在启动时只提示一次（主窗口 toast + 设置页状态），不做模态阻塞。
21. 物理中文输入法人工验收仍需用户完成；CDP composition 不能完全替代真实输入法。
22. Gitee 同步只支持 HTTPS，不支持 SSH；发布版拒绝本地路径远端（调试构建为测试开放）。
23. 自动化测试使用本地 bare remote，尚未对真实 Gitee 仓库、真实 Token、网络中断与权限不足做人工验收。
24. 冲突检测采取保守策略：同一路径双方修改即阻止自动合并，即使 Git 可能自动合并不同 hunk。
25. 冲突解决使用已确认的 `-X ours` 合并；非冲突 hunk 的远端变化可能被本地版本覆盖，需用户在合并编辑区确认。
26. 同步取消只在安全阶段生效；已开始的 fetch/push 由超时控制，不能强制中断。
27. 不支持 Git LFS；大二进制文件会进入普通 Git 历史。
28. 克隆 UI 的原生目录选择器未纳入 E2E，克隆命令链路已通过自动化测试。
29. 同步历史最多 50 条；更久历史需查看 Git log。
30. 本地回收站副本不参与同步；删除传播只针对工作区文件删除。
31. Git 子进程使用 `CREATE_NO_WINDOW` 规避发布版无控制台时 MSYS2 的 `0xC000013A` 退出；诊断日志记录 `code/timed_out/stderr`。
32. 同步预览暂不显示文件大小、显式文件类型与大附件预警；最小修改方案见 `docs/M5_1_ACCEPTANCE_PLAN.md`。
33. 冲突“保留本地”不额外备份远端文件到 AppData；远端内容依赖 `origin/<branch>` 与合并提交的 Git 历史恢复。
34. Token 通过 Git 子进程环境变量注入；同一 Windows 用户下的其他进程理论上可读取子进程环境块，M6 可评估 credential helper。
35. 同步执行期间未全局暂停编辑；原子写入保证不损坏文件，但本次同步计数可能滞后于最新保存。
36. Gitee OAuth Access Token 是否可用于 Git HTTPS 尚未实测；未确认前 Git 同步继续使用 PAT。
37. Gitee 需要 OAuth Broker 持有 Client Secret；Broker 部署与运维依赖尚未落地。
38. Gitee Refresh Token 有效期、轮换语义与撤销接口未文档化，需实测。
39. GitHub App 授权与安装分离；私有仓库访问需要安装 App，UI 必须引导。
40. GitHub Device Flow 桌面端无法程序化撤销授权（撤销 API 需要 Client Secret），只能引导用户到 GitHub 设置。
41. M5.2-A 的所有“待实测”项在实现前必须用独立测试应用验证，不能把文档推断当作实测结论。
42. 真实 GitHub 核心验收已通过；自然 8 小时过期、撤销授权、第二个真实账号隔离、组织仓库、只读仓库/403 仍待验证。
43. M5.2-B 尚未抽出 `AccountProvider` / `RepositoryProvider` Trait 与 `ProviderRegistry`；M5.2-C 引入 Gitee 前必须先补齐，避免复制 GitHub 逻辑。
44. 真实 GitHub 测试需要用户手工完成一次 Device Flow 授权并安装 App；自动化 Mock 不能替代。
45. GitHub App 授权与安装分离；未安装或未选择仓库时私有仓库不可见。
46. 绑定流程当前只支持已选本地工作区，不包含从 GitHub 克隆到新目录的云端克隆 UI。
47. 仓库列表每类 API 最多 1000 条；极大账号后续需要增量分页。
48. 发布版 GitHub 功能依赖构建时或运行时 `GITHUB_APP_CLIENT_ID`；未配置时功能禁用并提示，不影响 M5 PAT。
49. 真实第二 GitHub 账号、只读仓库、App 未安装、授权范围移除与撤销授权未验证；不得用 Mock 结果替代。
50. ~~`AccountStatus` 旧数据若已写入 `needsreauth`，读取可能失败~~：M5.2-C1 已兼容 `needsreauth` 并自动迁移，单条坏记录不再清空列表。
51. ~~Provider Trait/Registry 尚未落地~~：M5.2-C1 已建立 Trait/Registry 并拆分服务；Gitee Provider 仍未注册。
52. `RepositoryService::validate_binding_remote` 仍只允许 `https://github.com/` 与调试本地远端；Gitee Provider 落地前必须改为按 Provider 校验。
53. 若 `accounts.json` 存在未知状态记录，该记录会被跳过且原文件保留；当前没有管理 UI 修复该记录。
54. `credentials.json` 仍整文件解析，未逐条容错；只影响凭据元数据显示，不影响 Vault 中 Token。
55. 真实 Device Flow、真实 Token 刷新、真实 Clone 未在 C1 重跑；不得用 Mock 结果替代真实结论。

## 下一步（M5.2-C / M6）

1. 用户验收 M5.2-C1；验收通过后再开始 Gitee OAuth/Broker（不得提前开始）。
2. 实现 Gitee Provider 与 Broker：注册到 `ProviderRegistry`，补齐 Gitee 仓库 API、Git 凭据与按 Provider 的绑定 URL 校验；OAuth Token 不可用于 Git 时保留 PAT 回退。
3. 补测真实 GitHub 第二账号、只读仓库、App 未安装、撤销授权与自然 8 小时过期。
4. 文件系统 watcher 与 3 秒轮询并用评估。
5. Git LFS / 大仓库性能评估。
6. 同步冲突差异视图增强（逐行 diff、三方合并）。
7. 物理中文输入法与真实 OS 拖拽人工回归。
8. 安装/升级/卸载数据保护测试与用户手册（M6）。

## 更新记录

| 日期 | 阶段 | 变更 |
|---|---|---|
| 初始 | 需求基线 | 建立项目文档与技术验证计划 |
| 2026-11-20 | Phase 0 | 环境审计与 Tauri/保存/快捷键/Git/凭据验证；Vditor 不通过 |
| 2026-11-20 | Phase 0.5 | Milkdown vs CodeMirror 6；CodeMirror 6 成为主候选 |
| 2026-11-20 | Phase 0.6 | CodeMirror 6 表格/图片/代码块/交互/性能深化验证通过 |
| 2026-11-20 | M1 | 正式工程初始化完成；CodeMirror 6 冻结；前后端契约、错误 DTO、日志脱敏、测试与构建通过 |
| 2026-11-20 | M2 | 本地笔记核心完成；工作区预览、CRUD、自动保存、revision 冲突保护、回收站、恢复草稿、中文搜索、19 项 E2E 与 NSIS 构建通过 |
| 2026-11-20 | M3 | Typora 式编辑器完成；行内渲染、表格 Widget、图片协议/粘贴/拖放、代码块、链接、恢复中心、48 项 E2E、发布版验证与 NSIS 构建通过 |
| 2026-11-20 | M4 | 快速记录与系统托盘完成；快速窗口、全局快捷键、托盘、隐藏与退出协调、多窗口 revision 一致性、24 项 M4 E2E 与全量回归通过 |
| 2026-11-20 | M5 | Gitee 手动双向同步完成；配置/Token 安全存储、同步预览/执行/取消、冲突中心、删除传播、历史、22 项 M5 E2E、105 项 Rust 测试与 123/123 全量回归通过 |
| 2026-11-21 | M5.1 | 同步安全复核完成；Basic 认证头脱敏、嵌套父仓库隔离、无提交/扫描上限预览提示；108 项 Rust 测试、开发版 123/123 与发布版 M5 22/22 通过；输出验收计划、安全复核与用户指南 |
| 2026-11-21 | M5.2-A | 云端账户 OAuth 技术验证与架构设计完成；Gitee Broker、GitHub Device Flow、统一 Provider、多账号模型、安全设计与 API 矩阵；未修改产品代码，真实授权待实测 |
| 2026-11-21 | M5.2-B | GitHub App Device Flow、多账号、安装检测、仓库列表/创建、工作区绑定与 M5 Git 认证接入完成；126 项 Rust 测试、Mock E2E 13/13、M1–M5 回归 123/123 |
| 2026-11-21 | M5.2-B.1 | 真实 GitHub Device Flow、API、个人私有仓库创建、Git Clone/Fetch/Push、Token 刷新与 App 内同步通过；修复 GitHub 远端 URL 校验；发布版重建，M5 回归 22/22 |
| 2026-11-21 | M5.2-B.2 | 文档统一、Token 生命周期补测、Provider 迁移计划；修复 `needs_reauth` 序列化与 Vault 失败状态；126 项 Rust 测试、Mock 13/13、全量 123/123、发布版 5.11 MiB；真实多账号/权限边界 NOT_TESTED |
| 2026-11-21 | M5.2-C1 | 统一 Provider 架构迁移；Provider Trait/Registry、GitHub 适配器、Account/Credential/Repository 服务拆分；`needsreauth` 兼容迁移与单条容错；130 项 Rust 测试、Mock 13/13、全量 123/123、真实 GitHub 回归 9/9、发布版 5.13 MiB；Gitee OAuth 未开始 |
