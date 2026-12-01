# QuickNote M4 执行计划（快速记录与系统托盘）

- 日期：2026-11-20
- 状态：执行中
- 基线：M3 commit `0cfe3cf`，`main` 与 `origin/main` 一致
- 约束：复用 M2 note-session / SerialSaveQueue / revision / 恢复草稿；不重写保存服务；不开发 Gitee；不 force push / reset --hard

## 1. 范围

1. 全局快捷键 Ctrl+Shift+N，启动注册、可修改、可注销、冲突提示、重复触发复用窗口。
2. 独立快速记录窗口：新建 Inbox 笔记、CodeMirror 行内渲染、表格、图片粘贴、自动保存、保存并关闭/继续、打开主窗口。
3. Windows 系统托盘：打开主窗口、快速记录、退出；主窗口关闭隐藏到托盘。
4. 多窗口一致性：共享 Rust 后端与 revision；不同文件独立编辑；同文件冲突不覆盖。
5. 退出协调：托盘退出前 flush 所有窗口；保存失败阻止退出并提示。
6. 遗留：物理中文 IME 验收、真实拖放验收、SVG 安全、200% 缩放、文档命名规则一致化。

## 2. 架构决策

### 2.1 快速窗口

- Rust `WebviewWindowBuilder` 创建/复用 label `quick-capture`。
- 已存在时 `show + unminimize + set_focus`，并 emit `quicknote-quick-focus`；不创建重复窗口。
- 路由：`index.html#/quick-capture`，组件 `QuickCaptureView.vue`。
- 前端独立 Pinia 实例（每个 WebView 独立），但共享 Rust 后端与文件。
- 首次挂载：检查工作区；已配置则创建时间戳标题的新笔记并 `session.open`。
- 表格关闭前：`flushActiveTableEdit()` → `session.flush()`；失败阻止关闭。
- “保存并继续”：flush 成功后创建下一条新笔记。
- “保存并关闭”：flush 成功后调用 Rust `system_close_quick_window` 销毁窗口。
- 窗口 X：`onCloseRequested` 先 preventDefault，flush 成功后销毁；失败 toast 并保持窗口。
- 图片粘贴/拖放复用 M3 assetService 与 MarkdownEditor；建议抽取 `useEditorAssets` composable。

### 2.2 全局快捷键

- 使用官方 `tauri-plugin-global-shortcut`。
- 配置新增 `quickCaptureShortcut`，默认 `Ctrl+Shift+N`。
- 启动时注册；失败记录日志并向主窗口提示冲突。
- `system_register_shortcut`：解析 → 注销旧 → 注册新；失败恢复旧并返回 `SHORTCUT_CONFLICT`。
- 触发处理：`windows::show_quick_capture`（复用窗口）。
- 测试：命令注册、无效/冲突组合、连续触发窗口数量；实际 OS 热键用 PowerShell SendKeys 尝试。

### 2.3 托盘

- Tauri `tray-icon` feature + `TrayIconBuilder`，使用默认窗口图标。
- 菜单：打开 QuickNote、快速记录、分隔线、退出 QuickNote。
- 左键点击托盘显示主窗口。
- 主窗口关闭按钮：flush 后 `preventDefault` + Rust `system_hide_main_window`，应用继续运行。
- 设置页增加“退出 QuickNote”明确退出入口。

### 2.4 退出协调

- Rust `QuitCoordinator`：pending + 待确认窗口 label 集合 + generation + 超时。
- 托盘退出：向 main / quick-capture emit `quicknote-request-quit`，等待 `system_quit_ready`。
- 每个窗口收到事件：`flushActiveTableEdit()` → `session.flush()` → 回报 success。
- 全部成功：`app.exit(0)`；任一失败或 8 秒超时：清除状态并 emit `quicknote-quit-blocked`，主窗口显示错误。
- 不使用直接 `system_quit` 立即退出；`system_quit` 仅作为已确认后的命令。

### 2.5 多窗口刷新

- 快速窗口创建/保存后 emit `quicknote-workspace-changed`；主窗口监听并刷新列表（防抖）。
- 后端 revision 继续保证同文件冲突。

## 3. 文件计划

后端：

- `src-tauri/Cargo.toml`：`tauri` 增加 `tray-icon` feature；新增 `tauri-plugin-global-shortcut`。
- `src-tauri/src/windows/mod.rs`：主窗口显示/隐藏、快速窗口显示/销毁、托盘与菜单、quit 协调。
- `src-tauri/src/commands/system.rs`：注册/注销快捷键、显示/隐藏/关闭窗口、请求退出、quit ready。
- `src-tauri/src/state.rs`：shortcut 当前值 / quit coordinator。
- `src-tauri/src/domain/dto.rs`：`AppConfig.quickCaptureShortcut`。
- `src-tauri/src/domain/error.rs`：`SHORTCUT_CONFLICT`。
- `src-tauri/src/lib.rs`：插件、托盘、启动注册快捷键、事件监听。
- `src-tauri/capabilities/default.json`：增加 quick-capture 窗口。

前端：

- `src/features/quick-capture/QuickCaptureView.vue`：快速记录窗口。
- `src/features/editor/use-editor-assets.ts`：粘贴/拖放/插入图片共用逻辑。
- `src/features/editor/EditorPane.vue`：复用 composable。
- `src/app/router.ts`：/quick-capture 指向新组件。
- `src/features/notes/MainWindow.vue`：关闭隐藏到托盘、退出事件、workspace-changed、Ctrl+N。
- `src/features/settings/SettingsView.vue`：快捷键设置、退出按钮、关闭到托盘说明。
- `src/services/system.service.ts`、`src/types/api.ts`、`src/stores/app.ts`：新命令与配置字段。

## 4. 测试计划

Rust：

- 快捷键解析/格式化/默认值；冲突错误映射。
- quit 协调状态机（成功、失败、超时、重复请求）。
- 配置默认值/序列化。
- 现有 66 个测试回归。

前端 Vitest：

- 快速窗口标题生成、保存并继续状态、快捷窗口关闭失败逻辑（抽纯函数）。
- M2/M3 全部回归。

E2E（真实 Tauri）：

1. `system_show_quick_window` 创建窗口、聚焦编辑器。
2. 连续触发只复用同一 quick 窗口。
3. 快速窗口自动保存到 Inbox。
4. 快速窗口图片粘贴。
5. 快速窗口表格编辑与关闭前提交。
6. 保存失败阻止关闭。
7. 主窗口隐藏与 `system_show_main_window`。
8. 主窗口 + 快速窗口同时编辑不同文件。
9. 同一文件双窗口 revision 冲突。
10. 快捷键注册成功、无效/冲突提示。
11. 托盘退出协调：flush 成功后进程退出；失败阻止。
12. 快速窗口保存并继续创建新笔记。
13. 快速窗口打开主窗口。
14. SVG 附件不执行脚本、CSP 头存在。
15. 200% 缩放布局无异常。
16. 真实 OS 热键（PowerShell SendKeys，尽力）。
17. 单实例/窗口复用。

## 5. 执行顺序

1. 后端依赖、配置、快捷键、窗口/托盘/quit 协调。
2. 前端快速窗口与 composable。
3. 主窗口关闭/退出事件、设置。
4. Rust/前端单元测试。
5. E2E 与人工/OS 验证。
6. 全量检查、构建、发布版验证。
7. 文档与提交推送。
