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

**M3 Typora 式编辑器已完成，等待用户验收。尚未进入 M4。**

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
29. M3 保留 3 秒轮询，文件系统 watcher 推迟到 M4/M6 评估。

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

接口契约：`docs/IPC_CONTRACT.md`。  
M1 详细报告：`docs/M1_REPORT.md`。  
M2 详细报告：`docs/M2_REPORT.md`。  
M3 详细报告：`docs/M3_REPORT.md`。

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
14. 多窗口冲突在 Rust 层验证，尚未创建第二个 WebView 做 UI 级并发测试（M4）。
15. 单篇笔记上限 8MB；超过后拒绝打开与保存。
16. 200% 缩放下 CDP 截图可能空白；布局与 Widget 已验证。
17. 代码高亮语言 chunk 按需加载；离线包已包含，总量约 1.73MB。

## 下一步（M4）

1. 快速记录窗口复用正式 MarkdownEditor 与 note-session，不另建保存链路。
2. 全局快捷键 Ctrl+Shift+N、冲突提示、系统托盘与窗口协调。
3. 快速窗口关闭前复用 `flushActiveTableEdit()` 与 `session.flush()`。
4. 评估 watcher 与 3 秒轮询并用，补充事件风暴测试。
5. 表格单块源码切换、行列拖动、单元格多选。
6. 物理中文输入法与真实 OS 拖拽人工回归。
7. 评估搜索索引迁移到 SQLite FTS5 的收益。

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
