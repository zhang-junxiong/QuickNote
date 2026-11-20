# Changelog

本项目从 M1 起记录用户可见变化与里程碑交付。技术验证阶段（Phase 0 / 0.5 / 0.6）的详细证据见 `docs/TECH_SPIKE_REPORT.md`、`docs/TECH_SPIKE_PHASE_05_REPORT.md`、`docs/TECH_SPIKE_PHASE_06_REPORT.md`。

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
