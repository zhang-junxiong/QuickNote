# QuickNote M4 报告 — 快速记录与系统托盘

- 日期：2026-11-20
- 基线：M3 commit `0cfe3cf`
- 范围：全局快捷键、独立快速记录窗口、主窗口内快速新建、系统托盘、多窗口协调、后台运行与退出管理
- 结论：**M4 功能完成，真实 Tauri E2E 通过，等待用户验收。未进入 M5。**

## 1. 本次完成内容

### 1.1 快速记录窗口

- 新增独立 WebView2 窗口 `quick-capture`，路由 `index.html#/quick-capture`，组件 `QuickCaptureView.vue`。
- 窗口创建后自动聚焦 CodeMirror 6 编辑区；重复触发快捷键只复用并聚焦已有窗口。
- 默认在 `Inbox` 创建时间戳笔记：`快速记录 YYYY-MM-DD HH-mm-ss.md`（同名自动 `-2`、`-3`）。
- 复用正式 MarkdownEditor：行内渲染、标题、强调、链接、图片、表格、代码块。
- 支持图片粘贴（Ctrl+V 与工具栏）、文件拖放、链接 Ctrl+点击打开。
- 支持“保存并继续”“保存并关闭”“打开主窗口”。
- 关闭窗口（右上角 X）前执行 `flushActiveTableEdit()` + `session.flush()`；保存失败保持窗口并显示错误，不丢弃内容。
- 关闭快速窗口后应用继续驻留托盘，不退出。

### 1.2 主窗口内快速新建

- 主窗口“新建”按钮保持原有行为。
- 新增 `Ctrl+N` 打开新建对话框。
- 快速窗口创建/保存后通过 `quicknote-workspace-changed` 通知主窗口防抖刷新笔记列表与目录扫描。

### 1.3 全局快捷键

- 使用官方 `tauri-plugin-global-shortcut`，默认 `Ctrl+Shift+N`。
- 启动时注册；注册失败不阻止启动，主窗口通过 `system_shortcut_status` 提示冲突原因。
- 配置新增 `quickCaptureShortcut`，修改后注销旧键并注册新键，再持久化配置。
- 冲突返回 `SHORTCUT_CONFLICT`，并自动恢复旧快捷键。
- 快捷键在窗口最小化、隐藏到托盘后仍然有效。
- 窗口创建增加互斥锁，连续触发不会并发创建同一 label 的重复窗口。

### 1.4 系统托盘

- Tauri `tray-icon` feature + `TrayIconBuilder`，使用应用图标。
- 菜单：打开 QuickNote、快速记录、同步（M5 占位，禁用）、退出 QuickNote。
- 左键单击托盘显示主窗口。
- 主窗口关闭按钮：保存成功后隐藏到托盘；保存失败保持窗口打开。
- 设置页新增“快速记录快捷键”设置、“退出 QuickNote”按钮与托盘行为说明。

### 1.5 多窗口一致性

- 主窗口与快速窗口共享同一 Rust 后端、工作区根目录与文件写锁。
- 每个 WebView 独立 Pinia 与 `note-session`，但保存完全复用 M2：
  600ms 防抖 → `SerialSaveQueue` → `note_write`（SHA-256 revision）→ 原子写入。
- 不同笔记可并行编辑；同一文件使用旧 revision 写入返回 `EXTERNAL_MODIFICATION_CONFLICT`，不静默覆盖。
- 快速窗口保存不会覆盖主窗口当前正在编辑的其他文件。
- 第二个应用实例由 single-instance 插件聚焦主窗口，不重复注册快捷键。

### 1.6 退出协调

- Rust `QuitCoordinator` 维护退出 generation 与待确认窗口集合。
- 退出请求向 `main` 与 `quick-capture` 发送 `quicknote-request-quit`。
- 各窗口执行 `flushActiveTableEdit()` + `session.flush()`，调用 `system_quit_ready` 回报。
- 全部成功：`app.exit(0)`。
- 任一失败或 8 秒超时：取消退出、显示主窗口、发送 `quicknote-quit-blocked`，应用继续运行。
- `system_quit` 不再直接 `app.exit(0)`，改为退出协调入口。

## 2. 修改/新增文件

后端：

- `src-tauri/Cargo.toml`：`tauri` 启用 `tray-icon`；新增 `tauri-plugin-global-shortcut`。
- `src-tauri/src/lib.rs`：快捷键插件、托盘初始化、启动注册、新命令注册。
- `src-tauri/src/windows/mod.rs`：快速窗口复用/关闭、托盘菜单、显示/隐藏主窗口、退出协调、创建互斥锁。
- `src-tauri/src/windows/shortcut.rs`：快捷键注册、替换、注销、冲突恢复与状态。
- `src-tauri/src/domain/shortcut.rs`：快捷键解析与校验。
- `src-tauri/src/commands/system.rs`：隐藏/关闭窗口、快捷键状态/注册/注销、请求退出、quit ready。
- `src-tauri/src/state.rs`：`ShortcutRuntime`、`QuitCoordinator`、`AppState` 扩展。
- `src-tauri/src/domain/dto.rs`：`quickCaptureShortcut`、`ShortcutStatus`。
- `src-tauri/src/domain/error.rs`：`SHORTCUT_CONFLICT`。
- `src-tauri/src/services/config.rs`：快捷键校验与持久化。
- `src-tauri/capabilities/default.json`：加入 `quick-capture` 窗口及窗口可见性/关闭权限。

前端：

- `src/features/quick-capture/QuickCaptureView.vue`：快速记录窗口。
- `src/features/quick-capture/quick-capture-model.ts`：时间戳文件名与校验。
- `src/features/editor/use-editor-assets.ts`：主/快窗口共用图片粘贴、拖放、链接打开。
- `src/features/editor/EditorPane.vue`：改用共用 composable。
- `src/features/notes/MainWindow.vue`：关闭隐藏、退出事件、工作区刷新、Ctrl+N、快捷键状态提示。
- `src/features/settings/SettingsView.vue`：快捷键设置、退出按钮、托盘说明。
- `src/app/router.ts`、`src/stores/app.ts`、`src/services/system.service.ts`、`src/types/api.ts`。

测试与文档：

- `tests/e2e/m4-flow.mjs`：真实 Tauri M4 E2E 24 项。
- `tests/unit/quick-capture.test.ts`：4 项前端单元测试。
- `package.json`：`test:e2e:m4`，并纳入 `test:e2e`。
- `docs/M4_REPORT.md`、`.ai/PROJECT_STATE.md`、`.ai/TASKS.md`、`.ai/M4_PLAN.md`。
- `docs/IPC_CONTRACT.md`、`docs/ARCHITECTURE.md`、`docs/DATA_MODEL.md`、`CHANGELOG.md`。

## 3. 测试结果

### 3.1 前端与 Rust

| 检查 | 结果 |
|---|---|
| `npm run format:check` | 通过 |
| `npm run typecheck` | 通过（TypeScript strict） |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 通过：8 个文件、63 个测试 |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：75 个测试（M3 66 + M4 9） |

### 3.2 真实 Tauri E2E（开发版）

`npm run test:e2e`：M1 10/10、M2 19/19、M3 48/48、M4 24/24，合计 101/101。

M4 24 项：

1. 启动时全局快捷键已注册。
2. 快速窗口创建、默认 Inbox 笔记并聚焦编辑器。
3. 连续触发快捷键复用同一快速窗口。
4. 非法快捷键被拒绝。
5. 修改全局快捷键并注销旧快捷键。
6. 恢复默认快捷键。
7. 快捷键被占用时返回 `SHORTCUT_CONFLICT` 并恢复旧快捷键（真实系统保留键 `Ctrl+Alt+Delete`）。
8. 保存并关闭销毁快速窗口。
9. 真实全局快捷键 `Ctrl+Shift+N` 呼出快速窗口（PowerShell SendKeys，系统级热键）。
10. 快速窗口自动保存到 Markdown。
11. 主窗口自动刷新快速窗口创建的新笔记。
12. 快速窗口 Ctrl+V 粘贴图片并写入相对路径。
13. 关闭前提交表格单元格输入且窗口关闭。
14. 保存失败阻止关闭并保留窗口内容（文件只读）。
15. 恢复写入后保存并关闭成功。
16. 主窗口关闭按钮隐藏到托盘并可重新打开。
17. 主窗口与快速窗口同时编辑不同文件互不覆盖。
18. 同一文件旧 revision 写入被拒绝，不静默覆盖。
19. SVG 附件以限制性 CSP 返回且不执行脚本。
20. 200% 缩放下快速窗口布局正常。
21. 保存并继续创建下一条 Inbox 笔记。
22. 快速窗口右上角关闭前提交内容。
23. 保存失败时退出被阻止并提示用户。
24. 所有窗口保存成功后退出应用。

### 3.3 发布版

- `npm run tauri build`：通过，NSIS 安装包 **3.61 MiB**。
  `src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe`
- 发布版 EXE 启动：正常，托盘创建、`Ctrl+Shift+N` 注册成功。
- 发布版 M4 E2E：**24/24 通过**（CDP 9227，`tauri.localhost`）。

### 3.4 截图

- `.screenshots/m4-quick-capture.png`：快速记录窗口（自动聚焦、行内渲染）。
- `.screenshots/m4-quick-capture-ime.png`：物理中文输入法输入后的快速窗口。
- `.screenshots/m4-quick-capture-200.png`：200% 缩放。
- `.screenshots/m4-tray.png`：Windows 任务栏与托盘溢出面板。
- `.screenshots/m4-tray-closeup.png`：托盘溢出面板放大（QuickNote 图标）。

## 4. 人工与物理输入验证

| 项目 | 结果 |
|---|---|
| 真实 OS 快捷键 | 通过；PowerShell SendKeys 发送 `Ctrl+Shift+N` 呼出快速窗口 |
| 快捷键冲突 | 通过；`Ctrl+Alt+Delete` 返回 `SHORTCUT_CONFLICT`，旧键恢复 |
| 物理中文输入法 | 通过（当前系统输入法：搜狗拼音）；真实键盘事件输入 `zhongwen shuru` 上屏为“中文中文输入”，并自动保存到 Markdown |
| 快速窗口自动聚焦 | 通过；新窗口与复用窗口均聚焦 `.cm-content` |
| 托盘图标 | 通过；任务栏溢出面板中可见 QuickNote 托盘按钮（UIA 名称 “QuickNote”） |
| 托盘菜单真实点击 | 未自动化；菜单项与命令链路已实现，等待用户人工点击确认 |
| 微软拼音专项 | **待用户执行**；本机当前活动输入法为搜狗拼音，物理输入测试使用搜狗拼音完成 |

说明：物理输入测试通过真实键盘事件完成，但“微软拼音 + 人工验收”仍建议由用户在验收阶段执行一次，以覆盖具体输入法行为差异。

## 5. 遗留事项处理

| 遗留项 | M4 处理 |
|---|---|
| 物理中文输入法 | 已用真实键盘事件完成搜狗拼音输入与保存；微软拼音人工验收待用户 |
| 真实 Windows 文件拖放 | M4 未改动拖放链路；M3 已通过 Tauri 事件链 + 导入命令验证，真实手势仍待人工 |
| SVG 附件安全 | 已增加 E2E：返回 `image/svg+xml`、`nosniff`、`default-src 'none'` CSP，脚本未执行 |
| 200% 缩放 | 快速窗口 E2E 验证布局无横向溢出，截图留存 |
| 文档命名规则不一致 | `DATA_MODEL.md` 已改为实际规则：标题文件名、`Inbox` 默认、`-2` 后缀、快速记录时间戳标题 |
| 图片相对路径规则 | 已统一为“相对当前笔记目录”，主/快窗口共用 `useEditorAssets`，`qnasset` 在 Rust 侧安全解析 |
| 文件 watcher | 未在 M4 改动，继续保留 3 秒轮询作为兜底 |

## 6. 已知问题与风险

1. 快速窗口同一时刻只支持一条会话；“保存并继续”创建下一条笔记。
2. 托盘菜单真实点击未纳入自动化 E2E；已通过托盘命令链路与 UIA 图标验证，仍需人工确认菜单项。
3. 微软拼音专项输入法验收未完成；本机活动输入法为搜狗拼音。
4. 全局快捷键冲突在启动时只提示一次（toast + 设置页状态），不做模态阻塞。
5. 快速窗口关闭失败时依赖 toast 提示；窗口不会自动关闭，内容保留在编辑器缓冲区。
6. 退出协调超时为 8 秒；窗口无响应时会取消退出并显示主窗口。
7. 外部修改检测仍为 3 秒轮询，不是实时 watcher。
8. 快速窗口不支持打开既有笔记；需要编辑既有笔记请使用主窗口。
9. 托盘图标使用应用默认图标；未单独设计浅色/深色托盘变体。
10. 真实 OS 拖放手势仍未自动化。

## 7. 未完成事项

- Gitee 手动双向同步（M5）。
- 微软拼音专项人工验收。
- 托盘菜单真实点击的人工验收。
- 文件系统 watcher 与 3 秒轮询并用评估。
- 表格单块源码切换、行列拖动、单元格多选。
- 引用式链接打开、图片 alt/title 弹窗编辑。

## 8. 下一步建议（M5）

1. 实现 Gitee 远端配置、Token 凭据、首次克隆、同步预览、Fetch/合并/Push 与冲突解决。
2. 同步前复用退出协调/窗口 flush，确保快速窗口与主窗口内容已落盘。
3. 继续保留手动触发，不引入后台自动同步。
4. 在 M5 开始前完成本报告的物理输入法与托盘菜单人工验收。
5. 评估 watcher 与轮询并用；不影响同步稳定性后再考虑替换。

## 9. 是否需要用户决策

- 是否需要改变“快速窗口同一时刻只保留一条会话”的产品行为。
- 是否需要为托盘单独设计图标（浅色/深色/高 DPI）。
- 是否接受当前 `Ctrl+Alt+Delete` 等系统保留键作为冲突提示示例。
- 是否在 M5 同步前补齐微软拼音与托盘菜单人工验收。

M4 到此停止，等待用户验收，不进入 M5。
