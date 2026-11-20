# Changelog

本项目从 M1 起记录用户可见变化与里程碑交付。技术验证阶段（Phase 0 / 0.5 / 0.6）的详细证据见 `docs/TECH_SPIKE_REPORT.md`、`docs/TECH_SPIKE_PHASE_05_REPORT.md`、`docs/TECH_SPIKE_PHASE_06_REPORT.md`。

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
