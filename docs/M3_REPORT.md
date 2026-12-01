# QuickNote M3 交付报告 — Typora 式 Markdown 编辑器

- 日期：2026-11-20
- 范围：CodeMirror 6 行内渲染、表格 Widget、图片 Widget 与安全协议、代码块 Widget、链接交互、恢复中心、性能与缩放验证
- 基线：M2 commit `6d7bb17`
- 未包含：快速记录窗口/全局快捷键（M4）、Gitee 同步（M5）、真实文件系统 watcher

## 1. 完成内容

### 1.1 Typora 式行内渲染

默认行内模式：

- H1–H6 标题：字号/字重变化；光标不在标题行时隐藏 `#`，进入标题行恢复。
- 粗体、斜体、删除线、行内代码：隐藏 `**`、`*`、`~~`、`` ` `` 标记；光标进入节点时恢复。
- 引用：左侧引用条与背景；光标不在行时隐藏 `>`。
- 链接：隐藏 `[]()`，只显示文字，`title` 显示 URL；普通点击进入源码编辑，Ctrl+点击打开。
- 图片：替换为图片 Widget，显示尺寸；点击图片进入 Markdown 源码编辑。
- 表格：block widget 就地替换表格源码，默认不重复显示源码。
- 代码块：隐藏围栏行，保留代码行直接编辑；语言标识、复制按钮、语法高亮。

所有装饰只存在于 `Decoration` / `Widget` 层，不写入 `EditorState.doc`。24 个 Phase 0.5/0.6 样本在装饰构建前后 `doc.toString()` 完全一致。

### 1.2 表格 Inline Widget

- 默认用 block `Decoration.replace` 替换整张表格源码，Widget 就地显示。
- 单元格 `<input>` 直接编辑；输入停止后约 400ms 提交，失焦、Enter、Tab 立即提交。
- Tab 切换下一个单元格；Shift+Tab 切换上一个；最后一个单元格 Tab 自动新增一行。
- 工具栏支持新增行、删除行、新增列、删除列；删除行以当前行为目标，删除列以当前列为目标。
- 对齐按钮（左/中/右）只修改分隔行对应单元格，保留其他列对齐。
- 表格内 `Ctrl+Z / Ctrl+Y` 转发到 CodeMirror 历史；撤销/重做后焦点恢复到原单元格。
- 长表格每页渲染 100 行正文，提供上一页/下一页；避免一次创建数千个输入框。
- 单元格提交只替换该单元格 range；增删行列只替换表格块；对齐只替换分隔行单元格。表格之外内容完全不变。
- 表格输入有 400ms 防抖；窗口关闭前调用 `flushActiveTableEdit()`，先提交当前单元格再走 M2 `session.flush()`。

### 1.3 图片 Widget 与安全协议

- 图片即时渲染，显示 `宽×高 · alt · title`；加载失败显示错误。
- 支持 `../assets/images/x.png` 等相对路径。
- 自定义协议：`http://qnasset.localhost/?note=<笔记相对路径>&src=<图片引用>`。
- Rust 以笔记所在目录为基准解析 `src`，`canonicalize` 后必须位于工作区根目录内。
- 拒绝：绝对路径、协议 URL、反斜杠、越界 `..`、越界符号链接、不存在的附件。
- 越界路径即使文件不存在也返回 403；工作区内缺失文件返回 404。
- 图片响应带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`；SVG 额外带限制性 CSP。
- 剪贴板粘贴：
  - 工具栏“粘贴图片”；
  - 编辑器内 `Ctrl+V`（paste 事件检测 image item）；
  - Rust `arboard` 读取剪贴板并保存 PNG。
- 文件拖放：Tauri `DragDrop::Drop` → `quicknote-file-drop` 事件 → Rust 导入 → 编辑器插入相对路径。
- 附件统一保存到 `assets/images/`，不覆盖同名文件。

### 1.4 代码块 Widget

- 常见语言语法高亮，使用 `@codemirror/language-data` 懒加载，Vite 代码分割，资源随安装包离线可用。
- 围栏行在光标不在围栏行时隐藏，代码行保留在 CodeMirror 中直接编辑。
- 语言标识与“复制代码”按钮。
- 编辑代码保留原始围栏与语言标识。
- 长代码块依赖 CodeMirror 视口虚拟化；5000 行样本只渲染视口内 36 行。

### 1.5 链接交互

- 光标不在链接内：隐藏 `[]()`，显示链接文字；`title` 显示 URL。
- 普通点击：恢复完整 Markdown 并进入编辑。
- Ctrl+点击：从 link mark 的 `data-href` 提取 URL，交由 Rust `system_open_url` 二次校验后打开。
- 右键菜单：打开链接、复制链接、编辑链接。
- 只允许 `http` / `https` / `mailto`；`javascript:`、`data:`、`file:`、`vbscript:` 等被前端与 Rust 双重拒绝。

### 1.6 模式切换

- 工具栏“行内 / 源码”切换。
- 使用 CodeMirror `Compartment` 重新配置扩展：不重建 `EditorView`，不修改文档与撤销历史。
- E2E 验证切换前后 `note_stat` revision 不变。

### 1.7 恢复中心

- 左侧导航新增“恢复中心”。
- 列出 AppData 中的恢复草稿：路径、保存时间、正文预览。
- 支持“恢复”（打开笔记、写回草稿、走 M2 保存链路）与“删除”。
- 恢复成功后草稿自动清理。

### 1.8 文件 watcher 评估

M3 **保留 3 秒 `note_stat` 轮询**，未引入 watcher。评估结论：

1. Windows、OneDrive、Git 操作会产生大量重复事件，需要事件去抖、合并与重命名/删除语义处理。
2. watcher 只能作为“触发检查”的信号，最终仍必须读取 revision 并走冲突保护，不能直接改编辑器状态。
3. 现有轮询已覆盖外部修改与删除，正确性优先。
4. 建议在 M4/M6 引入 watcher 时保留轮询作为兜底，并为事件风暴做专门测试。

## 2. 技术实现

### 2.1 编辑器模块

- `src/features/editor/markdown/inline-render.ts`：行内装饰、表格 block StateField、视口窗口刷新、代码围栏扫描。
- `src/features/editor/markdown/table-model.ts`：表格解析、单元格 range、对齐、增删行列、转义。
- `src/features/editor/markdown/table-widget.ts`：表格 DOM、Tab 导航、焦点恢复、撤销重做、分页、关闭前提交。
- `src/features/editor/markdown/image-widget.ts`：图片渲染、尺寸、错误状态、点击进入源码。
- `src/features/editor/markdown/code-block-widget.ts`：语言标识、复制、围栏隐藏。
- `src/features/editor/markdown/link-utils.ts`：链接节点提取、协议校验。
- `src/features/editor/markdown/asset-url.ts`：协议 URL、笔记相对路径计算。
- `src/features/editor/editor-adapter.ts`：Compartment 模式切换、粘贴、Ctrl+点击、右键菜单。
- `src/features/editor/markdown-theme.css`：行内渲染与 Widget 样式。

### 2.2 后端

- `src-tauri/src/security/assets.rs`：
  - 图片引用校验；
  - 以笔记目录为基准的安全解析；
  - 协议查询解析；
  - MIME；
  - URL 协议校验；
  - 越界路径在 canonicalize 前先做词法判断，确保越界缺失文件返回 403。
- `src-tauri/src/services/assets.rs`：剪贴板图片、文件导入、附件信息、唯一命名、不覆盖。
- `src-tauri/src/commands/assets.rs`：`asset_import_file`、`asset_save_clipboard_image`、`asset_stat`。
- `src-tauri/src/lib.rs`：`qnasset` 协议、拖放事件、命令注册、CSP。
- `src-tauri/src/commands/system.rs`：`system_open_url`、`system_set_zoom`。

### 2.3 数据安全

- Markdown 仍是唯一正文来源；Widget 不保存独立正文。
- 所有编辑（单元格、行列、对齐、代码块）都进入 CodeMirror transaction 历史。
- M2 保存链路未重写：600ms 防抖、SerialSaveQueue、revision、原子写入、外部修改检测、恢复草稿全部复用。
- 表格输入在窗口关闭前强制提交；异常强杀进程时最多可能丢失 400ms 内尚未提交的单元格输入（见已知问题）。
- 图片协议不允许读取工作区外文件；不允许远程图片 URL 通过该协议加载。

## 3. 测试结果

全部命令均实际执行。

| 检查 | 结果 |
|---|---|
| `npm run format:check` | 通过 |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 通过：7 个文件、59 个前端测试 |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：66 个 Rust 测试 |
| `npm run test:e2e` | 通过：M1 10/10、M2 19/19、M3 48/48，合计 77/77 |
| `npm run test:e2e:m3`（发布版 EXE） | 通过：48/48 |
| `npm run tauri build` | 通过；NSIS 安装包生成 |

### 3.1 前端单元测试

- 24 个 Markdown 样本：装饰构建前后源码完全一致。
- 表格模型：有/无首尾管道、空单元格、转义管道、对齐、单元格 range、增删行列、对齐生成、块内修改不影响其他行。
- 图片路径：允许 `../assets`；拒绝绝对路径、协议 URL、反斜杠、空路径、`.` 片段。
- 笔记相对路径计算：根目录、Inbox、嵌套目录。
- 链接：安全协议、危险协议、语法树链接提取、图片不会被当作链接。
- 200 个表格 block 装饰、500 个图片引用装饰构建且源码不变。
- M2 回归：保存队列、note-session、错误归一化、编辑器状态。

### 3.2 Rust 测试

66 个测试，新增覆盖：

- 图片 `../assets` 解析、工作区外路径、绝对路径、协议 URL、反斜杠、缺失笔记/图片、非法扩展名。
- 越界路径即使文件不存在也返回 `PATH_OUTSIDE_WORKSPACE`。
- 协议查询解析、MIME。
- 外部链接协议校验。
- 剪贴板/文件导入、唯一命名、不覆盖、尺寸读取。
- 缩放参数校验。
- M2 全量回归。

### 3.3 M3 E2E（48 项，真实 Tauri 窗口）

1. 行内标记隐藏（标题/粗体/围栏/表格源码）。
2. 标题行内样式。
3. 图片 `../assets` 加载、尺寸显示、点击进入源码。
4. 代码块语言、语法高亮。
5. 图像路径安全 404/403。
6. 表格单元格编辑写入 Markdown。
7. Tab / Shift+Tab。
8. 末单元格 Tab 自动新增行。
9. 新增/删除列。
10. 列对齐。
11. 删除/新增行。
12. 单元格编辑撤销/重做。
13. 源码模式显示表格源码且不写文件。
14. 行内/源码切换 revision 不变。
15. 代码块复制。
16. 代码块内编辑保留围栏与语言。
17. 代码块编辑撤销。
18. 链接悬停 URL、普通点击编辑、右键菜单、复制。
19. 危险协议拒绝（前端 + 后端）。
20. 剪贴板图片：工具栏 + Ctrl+V。
21. 文件拖放事件链导入。
22. 中文 IME composition。
23. 恢复中心展示、恢复、删除。
24. 1MB 文档载入与编辑自动保存。
25. 200 个表格视口渲染。
26. 500 个图片引用视口渲染。
27. 150 行长表格分页与翻页。
28. 5000 行代码块视口渲染。
29. 125% / 150% / 200% 缩放。

### 3.4 性能数据

发布版 EXE + CDP 测试，当前机器：

| 场景 | 结果 |
|---|---|
| 1MB Markdown 载入 | 372ms |
| 1MB 编辑后自动保存 | revision 改变，内容末尾正确 |
| 200 个表格 | 556ms；视口内 7 个 Widget |
| 500 个图片引用 | 650ms；视口内 4 个 Widget |
| 150 行长表格 | 66ms；分页第一页 100 行 |
| 5000 行代码块 | 648ms；DOM 内 36 行 |
| 125% 缩放 | 编辑器宽度 530px，表格 Widget 正常 |
| 150% 缩放 | 编辑器宽度 359px，表格 Widget 正常 |
| 200% 缩放 | 编辑器宽度 146px，表格 Widget 正常 |

数值为 E2E 端到端墙钟时间（点击笔记到目标 Widget 出现），包含 IPC、读文件、CodeMirror 解析与首屏渲染，不代表纯组件基准。

### 3.5 包体积

`npm run build`：

- `dist` 总计约 **1.73 MB**（含全部离线语言高亮 chunk）。
- 编辑器主 chunk `MarkdownEditor-*.js` 约 **111 KB（gzip 36 KB）**。
- 最大语言 chunk 约 309 KB（gzip 101 KB），按需加载。
- 编辑器 CSS 约 6.1 KB。
- NSIS 安装包 **3.48 MiB**。

多语言 chunk 增加了安装包体积，但避免了一次性加载全部语法；离线环境所有资源随包提供。

### 3.6 WebView2 稳定性

- 本轮 M3 共执行多次完整 E2E（开发版 + 发布版），未观察到 WebView2 崩溃或会话中断。
- 未新增崩溃转储。
- 仍保留单实例插件；崩溃监控与自动恢复未在 M3 实现。

## 4. 构建产物

- Release EXE：`src-tauri/target/release/quicknote.exe`
- NSIS 安装包：`src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe`（3.48 MiB）

发布版 EXE 已完整运行 M3 E2E 48/48，包括图片协议、剪贴板、拖放事件、1MB、200 表格、500 图片、缩放与恢复中心。

## 5. 已知问题与限制

1. 表格增删行列会把表格块规范化为统一空格/管道格式；表格之外内容不变，单元格编辑不会重写整表。
2. 表格源码编辑只通过全局“源码”模式；没有单表格“查看源码”按钮。
3. 长表格采用每页 100 行分页，不是表格内部逐行虚拟化；单页仍有 100 行输入框。
4. 表格输入 400ms 防抖；窗口正常关闭会先提交，异常强杀进程可能丢失最后 400ms 单元格输入。
5. 图片 `src` 支持 png/jpg/jpeg/gif/webp/bmp/svg；SVG 以 `<img>` 加载并附加限制性 CSP，但仍建议只使用可信 SVG。
6. 图片 alt/title 通过点击图片进入源码编辑，不提供独立弹窗。
7. 引用式链接（`[text][ref]`）暂不支持 Ctrl+点击打开；仅内联链接支持。
8. 文件 watcher 未实现，仍为 3 秒轮询。
9. 中文 IME 使用 CDP composition 事件验证；尚未用物理中文输入法做人工验收。
10. 原生 OS 拖拽手势未自动化，使用 Tauri 事件链 + 文件导入命令验证；建议人工拖放一次。
11. 无头/无视图单元测试中 `syntaxTree` 只包含已缓存片段；500 图片的完整视口行为由 E2E 覆盖。
12. 代码高亮首次进入某语言会懒加载对应 chunk；离线包已包含资源。
13. 200% 缩放下 CDP 截图可能空白（Phase 0.6 已知）；本轮仅验证布局、Widget 与宽度。
14. 表格工具栏操作以“当前焦点单元格”为目标；没有跨单元格多选操作。

## 6. 变更文件

新增前端：

- `src/features/editor/markdown/asset-url.ts`
- `src/features/editor/markdown/link-utils.ts`
- `src/features/editor/markdown/table-model.ts`
- `src/features/editor/markdown/table-widget.ts`
- `src/features/editor/markdown/image-widget.ts`
- `src/features/editor/markdown/code-block-widget.ts`
- `src/features/editor/markdown/inline-render.ts`
- `src/features/editor/markdown-theme.css`
- `src/services/asset.service.ts`

修改前端：

- `src/features/editor/editor-adapter.ts`
- `src/features/editor/MarkdownEditor.vue`
- `src/features/editor/EditorPane.vue`
- `src/features/editor/EditorLab.vue`
- `src/features/notes/MainWindow.vue`
- `src/features/notes/SidebarNav.vue`
- `src/features/notes/NoteListPane.vue`
- `src/features/settings/SettingsView.vue`
- `src/stores/workspace.ts`
- `src/types/api.ts`
- `src/services/system.service.ts`
- `src/components/ui/AppIcon.vue`（沿用）

新增后端：

- `src-tauri/src/security/assets.rs`
- `src-tauri/src/services/assets.rs`
- `src-tauri/src/commands/assets.rs`

修改后端：

- `src-tauri/src/domain/dto.rs`
- `src-tauri/src/domain/error.rs`
- `src-tauri/src/commands/system.rs`
- `src-tauri/src/commands/mod.rs`
- `src-tauri/src/services/mod.rs`
- `src-tauri/src/security/mod.rs`
- `src-tauri/src/lib.rs`
- `src-tauri/Cargo.toml` / `Cargo.lock`
- `src-tauri/tauri.conf.json`

测试与文档：

- `tests/fixtures/markdown-fixtures.ts`
- `tests/unit/markdown-render.test.ts`
- `tests/unit/table-model.test.ts`
- `tests/unit/asset-link.test.ts`
- `tests/e2e/m3-flow.mjs`
- `tests/e2e/m2-flow.mjs`（页面路由回归修正）
- `docs/M3_REPORT.md`
- `docs/IPC_CONTRACT.md`
- `.ai/PROJECT_STATE.md`、`.ai/TASKS.md`、`CHANGELOG.md`

截图：

- `.screenshots/m3-inline.png`
- `.screenshots/m3-table.png`
- `.screenshots/m3-code.png`
- `.screenshots/m3-source.png`
- `.screenshots/m3-performance.png`
- `.screenshots/m3-recovery.png`

## 7. 未完成事项

- 物理中文输入法人工验收。
- 真实 OS 拖拽手势人工验收。
- 文件系统 watcher。
- 表格单块源码切换、表格多选操作。
- 图片 alt/title 弹窗编辑、图片缩放/对齐。
- 引用式链接打开。
- 表格内部逐行虚拟化（当前分页）。
- WebView2 崩溃监控与自动恢复。
- M4 快速记录窗口与快捷键、M5 Gitee 同步。

## 8. 下一阶段建议（M4）

1. 快速记录窗口复用正式 MarkdownEditor 与 note-session，不另建保存链路。
2. 全局快捷键 Ctrl+Shift+N、冲突提示、托盘与单实例窗口协调。
3. 快速窗口关闭前复用 `flushActiveTableEdit()` 与 `session.flush()`。
4. 评估 watcher 与 3 秒轮询并用，补充事件风暴测试。
5. 继续打磨表格：单表格源码切换、行/列拖动、单元格多选。
6. 用物理中文输入法完成 M3/M4 联合回归。
