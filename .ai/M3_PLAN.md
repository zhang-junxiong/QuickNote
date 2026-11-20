# QuickNote M3 执行计划（Typora 式 Markdown 编辑器）

- 日期：2026-11-20
- 状态：已完成（2026-11-20）；执行结果见 `docs/M3_REPORT.md`
- 基线：M2 commit `6d7bb17`，`main` 与 `origin/main` 一致
- 约束：Markdown 源码唯一权威；不重写 M2 保存链路；不删除 PoC；不开发 M4/M5；不 force push / reset --hard

## 1. 范围

1. 行内渲染：H1–H6、粗体、斜体、删除线、行内代码、引用、链接、图片、表格、代码块。
2. 表格 Inline Widget：默认隐藏源码，单元格直接编辑、Tab/Shift+Tab、末单元格新增行、增删行列、对齐、撤销/重做。
3. 图片 Widget：即时渲染、尺寸、相对路径、粘贴、拖放、失败提示、`qnasset` 安全协议。
4. 代码块 Widget：语言标识、语法高亮、复制、块内编辑、围栏保留、离线资源。
5. 链接：普通点击编辑、Ctrl+点击打开、悬停 URL、右键复制/编辑、危险协议拒绝。
6. 保存：继续使用 M2 `note-session`、600ms 防抖、SerialSaveQueue、revision、原子写入、恢复草稿。
7. 恢复中心 UI。
8. 性能：1MB、200 表格、500 图片、长表格分页、代码块视口、包体积、WebView2 稳定性。
9. 评估文件 watcher，M3 保留 3 秒轮询作为兜底。

## 2. 关键设计决策

### 2.1 表格默认隐藏源码（正式形态）

- 使用 block `Decoration.replace` 替换整张表格源码范围，Widget 就地显示。
- 单元格提交只替换该单元格的精确 range。
- 增删行列、对齐只替换表格块或分隔行对应范围，绝不重新序列化整篇 Markdown。
- 表格 Widget 内 `Ctrl+Z / Ctrl+Y` 转发给 CodeMirror 历史。
- 长表格分页渲染（每页 100 行），避免一次性创建数千个输入框。

### 2.2 图片路径

- Markdown 中允许 `../assets/images/x.png` 等相对路径。
- Widget 使用 `http://qnasset.localhost/?note=<note-path>&src=<image-src>`。
- Rust 以笔记所在目录为基准解析 `src`，`canonicalize` 后必须位于工作区根目录内。
- 拒绝绝对路径、协议 URL、反斜杠、越界 `..`、越界符号链接。
- 附件统一保存到工作区 `assets/images/`；插入 Markdown 时由前端计算相对笔记目录的路径。

### 2.3 代码块

- 隐藏围栏行内容，保留代码行在 CodeMirror 中直接编辑。
- 语言标识与复制按钮由 inline Widget 提供。
- 使用 `@codemirror/language-data` 懒加载常见语言，Vite 代码分割，全部资源随安装包离线可用。
- 长代码块依赖 CodeMirror 视口虚拟化，不在 Widget 中复制代码。

### 2.4 链接

- 光标不在链接内：隐藏 `[]()`，只显示文字，`title` 显示 URL。
- 光标进入链接：恢复完整 Markdown 标记。
- Ctrl+点击：前端提取 URL，Rust 再次校验只允许 http/https/mailto 后打开。
- 右键：复制链接 / 编辑链接。
- `javascript:`、`data:`、`file:`、`vbscript:` 等一律拒绝。

### 2.5 模式切换

- 工具栏提供“行内”/“源码”切换。
- 使用 CodeMirror `Compartment` 重新配置扩展，不重建 EditorView，不改变文档与撤销历史。
- 默认行内渲染。

### 2.6 文件 watcher 评估

M3 保留 3 秒 `note_stat` 轮询。理由：

1. Windows/OneDrive/Git 操作会产生大量重复事件，需要额外去抖与事件合并。
2. watcher 只适合触发检查，不能直接改编辑器状态，仍需 revision 校验。
3. 现有轮询已覆盖外部修改与删除，风险更低。

M3 报告记录结论；实时 watcher 在 M4/M6 评估引入。

## 3. 文件布局

新增前端：

- `src/features/editor/markdown/asset-url.ts`
- `src/features/editor/markdown/table-model.ts`
- `src/features/editor/markdown/table-widget.ts`
- `src/features/editor/markdown/image-widget.ts`
- `src/features/editor/markdown/code-block-widget.ts`
- `src/features/editor/markdown/inline-render.ts`
- `src/features/editor/markdown/link-utils.ts`
- `src/features/editor/markdown-theme.css`
- `src/services/asset.service.ts`

修改前端：

- `src/features/editor/editor-adapter.ts`
- `src/features/editor/MarkdownEditor.vue`
- `src/features/editor/EditorPane.vue`
- `src/stores/workspace.ts`
- `src/features/notes/SidebarNav.vue`
- `src/features/notes/NoteListPane.vue`
- `src/types/api.ts`
- `src/services/system.service.ts`

新增后端：

- `src-tauri/src/security/assets.rs`
- `src-tauri/src/commands/assets.rs`

修改后端：

- `src-tauri/src/domain/error.rs`
- `src-tauri/src/domain/dto.rs`
- `src-tauri/src/lib.rs`
- `src-tauri/src/commands/mod.rs`
- `src-tauri/src/commands/system.rs`
- `src-tauri/Cargo.toml`
- `src-tauri/tauri.conf.json`
- `src-tauri/capabilities/default.json`（如需要）

## 4. 测试计划

Rust：

- 资源解析：工作区内、`../assets`、工作区外、绝对路径、协议 URL、反斜杠、越界符号链接、笔记不存在。
- 附件导入：扩展名白名单、唯一文件名、不覆盖、尺寸读取。
- 链接 URL 校验：http/https/mailto 通过；javascript/file/data 拒绝。
- 缩放参数校验。
- M2 回归全部保持通过。

前端 Vitest：

- 24 个 Markdown 样本：装饰构建前后 `doc.toString()` 完全一致。
- 表格模型：有无首尾管道、转义管道、对齐、单元格 range、增删行列、对齐更新、块内修改不触碰其他行。
- 资源路径：`../assets` 允许、绝对路径/URL/反斜杠拒绝、笔记相对路径计算。
- 链接安全：安全协议、危险协议、URL 提取。
- 保存队列、note-session M2 回归。

E2E（真实 Tauri + CDP）：

- 行内渲染标记隐藏/恢复。
- 表格 Widget 默认无源码、单元格编辑、Tab/Shift+Tab、末格新增行、增删行列、对齐、撤销/重做、自动保存。
- 图片 `../assets` 加载、尺寸、越界拒绝、不存在提示。
- 代码块语言、高亮、围栏隐藏与保留、块内编辑、撤销。
- 链接右键菜单、危险协议拒绝、模式切换源码一致。
- 中文 IME 组合输入、光标与选区、撤销重做。
- 恢复中心展示、恢复、删除。
- 1MB、200 表格、500 图片性能。
- 125%、150%、200% 缩放。
- M2 全量 E2E 回归。

## 5. 执行顺序

1. 后端资源协议、附件命令、链接打开、缩放与 Rust 测试。
2. 编辑器表格模型、Widget、行内渲染、图片/代码块、链接交互。
3. 编辑器 Adapter 与 MarkdownEditor/EditorPane 集成。
4. 恢复中心 UI 与 workspace store。
5. 前端单元测试。
6. M3 E2E 与 M2 回归。
7. typecheck/lint/test/fmt/clippy/cargo test/tauri build。
8. 更新文档并提交推送 main。
