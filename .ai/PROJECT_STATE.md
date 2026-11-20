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

**M1 工程初始化已完成，等待用户验收。尚未进入 M2。**

- 正式工程代码位于仓库根目录。
- 技术验证 PoC 与报告保留在 `spike/` 与 `docs/TECH_SPIKE_*`，未删除、未覆盖。
- 当前目录未初始化 Git 仓库；M1 未执行任何 Git 提交或历史操作。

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
16. 文件写入使用临时文件 + 原子替换；自动保存使用 revision 校验与串行队列（M2 实现）。
17. Git 写操作使用仓库级互斥；Token 使用 Windows 凭据管理器。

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

## M1 验证结果

| 检查 | 结果 |
|---|---|
| `npm install` | 通过；npm audit 0 vulnerabilities |
| `npm run typecheck` | 通过（TypeScript strict） |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 通过：2 个文件、8 个前端测试 |
| `npm run build` | 通过 |
| `cargo fmt --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：26 个 Rust 测试 |
| `npm run test:ipc` | 通过：10/10（真实 Tauri IPC + 错误 DTO + 路径穿越 + 主题持久化 + 编辑器挂载） |
| `npm run tauri build` | 通过；NSIS 安装包生成 |

## 已知风险与限制

1. M1 编辑器为**只读预览**；新建、保存、自动保存与回收站属于 M2。
2. 未实现命令统一返回 `NOT_IMPLEMENTED`（搜索、笔记写操作、同步、快速窗口、快捷键）。
3. 原生目录选择器未自动化验证；自动化使用 `workspace_set_root` 传入临时目录。
4. 当前目录不是 Git 仓库，M1 未初始化版本控制；正式开发前建议 `git init` 并提交基线。
5. WebView2 在 CDP 会话中曾出现崩溃转储（Phase 0.6 记录）；正式版增加单实例，但崩溃监控仍待 M2/M6 补强。
6. CodeMirror 6 生产 chunk 约 526KB（gzip 183KB）；M3 再评估拆包与延迟加载。
7. 中文 IME 在 M1 未重新做人工验证；Phase 0.6 使用 CDP composition + 真人基线，M3 需回归。
8. 配置目录默认 `%APPDATA%\QuickNote`；`QUICKNOTE_CONFIG_DIR` 仅用于测试隔离。
9. 大目录扫描上限 20,000 条目、深度 32；超出时返回 `truncated=true` 与警告。
10. 图片、表格、代码块 Widget 尚未进入正式工程，只保留适配器与只读源码挂载。

## 下一步（M2）

1. 初始化 Git 仓库并提交 M1 基线（需用户确认）。
2. 首次启动工作区引导；目录扫描与外部变更提示。
3. 笔记新建、读取、写入、重命名、移动与安全回收站。
4. revision 校验 + 串行保存队列 + 原子写入。
5. 保存状态、崩溃恢复草稿与外部修改冲突。
6. 标题/正文搜索索引（正文仍以 Markdown 为准）。
7. 用物理中文输入法与真实目录做 M2 回归。

## 更新记录

| 日期 | 阶段 | 变更 |
|---|---|---|
| 初始 | 需求基线 | 建立项目文档与技术验证计划 |
| 2026-11-20 | Phase 0 | 环境审计与 Tauri/保存/快捷键/Git/凭据验证；Vditor 不通过 |
| 2026-11-20 | Phase 0.5 | Milkdown vs CodeMirror 6；CodeMirror 6 成为主候选 |
| 2026-11-20 | Phase 0.6 | CodeMirror 6 表格/图片/代码块/交互/性能深化验证通过 |
| 2026-11-20 | M1 | 正式工程初始化完成；CodeMirror 6 冻结；前后端契约、错误 DTO、日志脱敏、测试与构建通过 |
