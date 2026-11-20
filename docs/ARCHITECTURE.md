# QuickNote 技术架构设计

## 1. 架构目标

- 轻量 Windows 桌面应用。
- 前端与系统能力分离。
- Markdown 文件为数据权威来源。
- Git 同步模块可独立测试。
- 快速窗口与主窗口共享安全的数据访问层。
- 任何同步/文件操作失败都不能破坏本地数据。

## 2. 技术栈候选

| 层 | 技术 | 说明 |
|---|---|---|
| 桌面框架 | Tauri 2 | Windows 桌面壳、窗口、托盘 |
| 前端 | Vue 3 + TypeScript | UI 与状态管理 |
| 构建 | Vite | 前端构建 |
| UI | CSS variables + 轻量组件库 | 避免过重 UI |
| 编辑器 | CodeMirror 6 + 行内渲染（已冻结） | 源码唯一权威，Widget 不修改底层文本 |
| 图片资源 | `qnasset` 自定义协议 | 以笔记目录为基准，canonicalize 后必须位于工作区 |
| 备选编辑器 | 不再引入 Vditor/Milkdown | 技术验证已否决或未采用 |
| 后端 | Rust | 文件、Git、快捷键、凭据 |
| Git | Git CLI | 通过安全进程 API 调用 |
| 搜索索引 | JSON 派生索引（M2）；SQLite/FTS5 候选 | 可重建索引，非正文存储 |
| 测试 | Vitest、Rust tests、Playwright | 分层测试 |

## 3. 分层架构

### UI 层（Vue）
- MainWindow
- QuickCaptureWindow
- SettingsWindow（可先作为主窗口路由）
- Sidebar
- NoteList
- MarkdownEditor
- SyncPreviewDialog
- ConflictResolver
- Toast/StatusBar

UI 层不得直接访问文件系统或执行 Git。

### Application Service 层
- NoteService
- WorkspaceService
- SearchService
- EditorSessionService
- QuickCaptureService
- SyncOrchestrator
- SettingsService

负责用例编排、状态管理和业务规则。

### Native Service 层（Rust）
- Workspace filesystem
- Atomic file writer
- File watcher
- Git process runner
- Git repository service
- Credential store
- Global shortcut manager
- Tray/window manager
- Recovery store
- Structured logging

## 4. 建议仓库结构

```text
QuickNote/
├── AGENTS.md
├── README.md
├── CODEX_PROMPTS.md
├── CHANGELOG.md
├── .ai/
│   ├── PROJECT_STATE.md
│   ├── DEVELOPMENT_RULES.md
│   └── TASKS.md
├── docs/
│   ├── PRD.md
│   ├── ARCHITECTURE.md
│   ├── UI_SPEC.md
│   ├── DATA_MODEL.md
│   ├── GIT_SYNC_SPEC.md
│   ├── TECH_SPIKE_PLAN.md
│   ├── TEST_PLAN.md
│   └── SECURITY.md
├── src/
│   ├── app/
│   ├── components/
│   ├── features/
│   │   ├── notes/
│   │   ├── editor/
│   │   ├── search/
│   │   ├── quick-capture/
│   │   ├── sync/
│   │   └── settings/
│   ├── services/
│   ├── stores/
│   ├── types/
│   └── styles/
├── src-tauri/
│   ├── src/
│   │   ├── commands/
│   │   ├── domain/
│   │   ├── services/
│   │   ├── filesystem/
│   │   ├── git/
│   │   ├── security/
│   │   ├── windows/
│   │   └── main.rs
│   └── capabilities/
├── tests/
│   ├── fixtures/
│   ├── integration/
│   └── e2e/
└── scripts/
```

## 5. 前后端命令契约

建议按领域组织 Tauri commands，避免一个万能 command。

### Workspace
- `workspace_select_root`
- `workspace_get_status`
- `workspace_scan`
- `workspace_change_root`

### Notes
- `note_list`
- `note_read`
- `note_create`
- `note_write`
- `note_rename`
- `note_move`
- `note_trash`
- `note_restore`

### Assets
- `asset_save_clipboard_image`
- `asset_import_file`

### Search
- `search_query`
- `search_rebuild_index`

### Git
- `git_get_status`
- `git_configure_remote`
- `git_test_remote`
- `git_clone`
- `sync_preview`
- `sync_execute`
- `sync_cancel`
- `sync_get_history`
- `sync_resolve_conflict`

### System
- `system_register_shortcut`
- `system_unregister_shortcut`
- `system_show_main_window`
- `system_show_quick_window`
- `system_hide_window`
- `system_quit`

所有命令必须使用明确 DTO、可序列化错误类型和参数校验。实际命令名可在实现时调整，但需同步更新接口文档和测试。

## 6. 多窗口一致性

- 主窗口和快速窗口共享同一个 Rust 后端。
- 同一个文件只能有一个写入会话，或采用 revision/version 检查。
- 写入请求带 `expected_revision` 或内容 hash。
- 若磁盘版本已变化，返回 `ExternalModificationConflict`，不能静默覆盖。
- 快速窗口默认创建新文件，不编辑当前主窗口文件。
- 窗口关闭不等于应用退出；托盘行为需明确。
- 单实例策略需防止重复注册全局快捷键。

## 7. 文件系统安全

- 所有用户路径先规范化。
- 验证最终路径仍位于 workspace 根目录。
- 拒绝 `..` 路径穿越和不受信任符号链接逃逸。
- 写入采用临时文件、flush/sync、原子 rename（平台允许时）。
- 写入失败保留旧文件。
- 大文件读写避免阻塞 UI。
- 外部文件变更由 watcher 通知，必要时定时重新校验。
- watcher 事件可能重复或乱序，不能作为唯一事实来源。

## 8. 错误处理

错误类型建议：
- `WorkspaceNotConfigured`
- `PathOutsideWorkspace`
- `NoteNotFound`
- `NoteAlreadyExists`
- `ExternalModificationConflict`
- `UnsavedChanges`
- `GitNotInstalled`
- `GitAuthenticationFailed`
- `GitPermissionDenied`
- `GitNetworkError`
- `GitMergeConflict`
- `GitRepositoryBusy`
- `CredentialStoreUnavailable`
- `OperationCancelled`
- `Unknown`

UI 展示用户可理解的中文说明；日志记录错误码和脱敏上下文，不记录 Token、完整环境变量或笔记正文。

## 9. 性能原则

- 列表按需加载。
- 搜索索引异步更新。
- 编辑器内容变更采用防抖保存，但关闭窗口时必须 flush。
- Git 操作在后台任务执行。
- 大文件/大目录扫描显示进度。
- 避免将整个笔记库内容一次性载入前端。
