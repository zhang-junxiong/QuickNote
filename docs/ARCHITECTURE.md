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
| 全局快捷键 | `tauri-plugin-global-shortcut` | Rust 注册、注销、冲突处理 |
| 系统托盘 | Tauri `tray-icon` | 打开、快速记录、同步中心、退出 |
| Gitee 同步 | Git CLI + Windows Credential Manager | 手动 fetch/commit/merge/push |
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

### Git / Sync
- `git_get_status`
- `git_configure_remote`
- `git_test_remote`
- `git_disconnect_remote`
- `sync_clone_repository`
- `sync_get_status`
- `sync_preview`
- `sync_execute`
- `sync_cancel`
- `sync_get_history`
- `sync_conflict_detail`
- `sync_resolve_conflict`
- `sync_clear_resolutions`

### System
- `system_health_check`
- `system_show_main_window` / `system_hide_main_window`
- `system_show_quick_window` / `system_close_quick_window`
- `system_shortcut_status`
- `system_register_shortcut` / `system_unregister_shortcut`
- `system_request_quit` / `system_quit_ready` / `system_quit`
- `system_open_url` / `system_set_zoom`

所有命令必须使用明确 DTO、可序列化错误类型和参数校验。实际命令名可在实现时调整，但需同步更新接口文档和测试。

## 6. 多窗口一致性

- 主窗口和快速窗口共享同一个 Rust 后端、同一工作区根目录与文件写锁。
- 每个 WebView 拥有独立 Pinia 与 `note-session`；保存仍复用 M2 的 600ms 防抖、`SerialSaveQueue`、SHA-256 revision 与原子写入，没有第二套保存链路。
- 写入请求带 `expected_revision`；磁盘 revision 已变化时返回 `EXTERNAL_MODIFICATION_CONFLICT`，任何窗口都不能静默覆盖。
- 快速窗口默认在 `Inbox` 创建时间戳新笔记，不编辑主窗口当前文件。
- 快速窗口 label 为 `quick-capture`；重复触发快捷键只复用并聚焦已有窗口，不重复创建。
- 快速窗口创建/保存后发送 `quicknote-workspace-changed`，主窗口防抖刷新笔记与目录扫描。
- 单实例插件保证第二个进程聚焦主窗口，不重复注册全局快捷键。

### 6.1 窗口与托盘

- 主窗口关闭按钮：`flushActiveTableEdit()` → `note-session.flush()`，成功后才隐藏到托盘；保存失败保持窗口打开。
- 快速窗口关闭：表格输入与会话 flush 成功后才 `destroy`；失败显示错误并保留窗口。
- 托盘菜单：打开 QuickNote、快速记录、同步（M5 占位，禁用）、退出 QuickNote；左键单击托盘显示主窗口。
- 窗口关闭不等于应用退出；彻底退出必须走托盘菜单或设置页退出按钮。

### 6.2 全局快捷键

- 默认 `Ctrl+Shift+N`，配置项 `quickCaptureShortcut` 持久化到 `%APPDATA%\QuickNote\config.json`。
- 启动时注册；注册失败不阻止应用启动，主窗口通过 `system_shortcut_status` 提示冲突原因。
- 修改快捷键：解析 → 注销旧键 → 注册新键；失败返回 `SHORTCUT_CONFLICT` 并恢复旧键。
- 快捷键在窗口最小化、隐藏到托盘后仍然有效。

### 6.3 退出协调

- Rust `QuitCoordinator` 维护退出 generation 与待确认窗口集合。
- 退出请求向 `main` 与 `quick-capture` 发送 `quicknote-request-quit`；各窗口先提交表格输入，再 `session.flush()`，随后调用 `system_quit_ready`。
- 全部窗口成功：`app.exit(0)`。
- 任一窗口失败或 8 秒超时：取消退出，显示主窗口并发送 `quicknote-quit-blocked`，绝不丢弃内容。

### 6.4 Gitee 手动同步

- 同步中心位于主窗口路由 `/sync`，托盘“同步中心”入口显示主窗口并导航到该路由。
- 配置：`git_configure_remote` 保存 URL、用户名、分支、设备名；Token 通过 `security_credential_set` 写入 Windows Credential Manager，配置中只保留用户名。
- 认证：Rust 读取 Token 后通过 `GIT_CONFIG_COUNT` / `http.extraHeader` 子进程环境变量注入 Git，不进入 argv、日志或文件。
- 预览：`sync_preview` 持仓库级互斥锁执行 fetch，比较 `HEAD`、`origin/<branch>`、merge-base，列出本地/远端/冲突/删除/二进制。
- 执行：`sync_execute` 先 flush 主窗口与快速窗口；暂存允许同步的文件；提交信息 `QuickNote sync: <device> <timestamp>`；仅远端领先 ff，双方分叉普通 merge，无冲突后普通 push。
- 冲突：冲突中心展示本地、远端、基础版本；支持保留本地、保留远端、另存为两个文件、手动合并；写入前备份到 AppData；解决方案持久化，成功同步后清除。
- 历史：`%APPDATA%\QuickNote\sync\<hash>-history.json`，不写入笔记仓库。
- 失败：任何错误保留本地数据；推送被拒绝返回 `GIT_MERGE_CONFLICT`，不 force、不自动选择一方。

### 6.5 云端账户（M5.2-B GitHub / M5.2-C1 Provider 架构）

- `src-tauri/src/cloud/` 分为：模型与存储、Credential Vault、Provider 抽象、GitHub 实现、账号/凭据/仓库服务、`CloudService` Facade。
- Provider 抽象：
  - `AccountProvider`：Device Flow/Broker 登录、轮询、刷新、用户资料。
  - `RepositoryProvider`：仓库列表、组织、详情、创建。
  - `GitCredentialProvider`：把账号 Token 转换为 Git HTTPS 凭据。
  - `ProviderRegistry`：注册与查找；当前只注册 GitHub，Gitee 未注册并返回 `CLOUD_UNSUPPORTED`。
- GitHub App Device Flow：EXE 只配置公开 Client ID；`GITHUB_APP_CLIENT_ID` 可由运行时环境或构建时注入。
- Token：Windows Credential Manager（`QuickNote.Cloud` / `<uuid>:access`、`<uuid>:refresh`）；JSON 只保存元数据与引用。
- 账号：`(provider, providerUserId)` 唯一；UUID 主键；多账号独立刷新锁。
- 安装与授权分离：`/user/installations` 检测安装；无安装或未选仓库时 UI 引导。
- 仓库：安装仓库 + 用户仓库合并；支持私有/只读标记、默认分支、创建个人/组织私有仓库。
- 绑定：`%APPDATA%\QuickNote\cloud\bindings\<workspace-hash>.json`；一个工作区一个远端。
- 同步：`CredentialService::resolve_sync_context` 返回 `GitAuth { x-access-token, token }`；`git/sync.rs` 不感知 OAuth。
- 服务拆分：`AccountService` 管理账号/会话/Vault/刷新；`CredentialService` 解析同步凭据；`RepositoryService` 管理仓库与绑定；`CloudService` 保留原方法作为兼容 Facade。
- 旧账户兼容：`needsreauth` 读取时归一化为 `needs_reauth`；单条记录损坏不清空列表；迁移原子写入并保留备份。
- Gitee PAT：无绑定时继续走 M5 配置与 `gitee:default` 凭据，行为不变。
- 未实现：Gitee OAuth/Broker、Gitee Provider、程序化撤销、Private Key/Installation Token。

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
