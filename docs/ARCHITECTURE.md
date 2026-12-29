# QuickNote 技术架构设计

## 长文编辑与检索

大文档的行内表格和拖动手柄按 CodeMirror 不可变 Text 身份共享解析结果。编辑时映射 Lezer 未受影响的片段。涉及 YAML 头遮罩时回退完整解析。表格只接受完整节点，解析边界落在表内时使用完整结构复核。拖动手柄在连续输入时撤下，停顿或移动指针后重新确认当前文档与来源。保存时仍按原始换行元数据序列化。

工作区文件列表与扫描结果按不可变批次替换。搜索索引刷新时按修改时间、标题与相对路径建立稳定顺序，再分标题和正文两组分页。大小写转换结果与原字符串相同时只记已检查的状态，不再常驻额外正文。详见[基准测试](PERFORMANCE.md)。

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

## 4. 当前仓库结构（简化）

```text
QuickNote/
├── AGENTS.md
├── README.md
├── CONTRIBUTING.md
├── SECURITY.md
├── CHANGELOG.md
├── .github/workflows/        Windows 质量检查
├── docs/
│   ├── development/          当前项目状态与任务清单
│   ├── archive/              历史 PoC、阶段交接与旧计划
│   ├── DEVELOPMENT_RULES.md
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
- 单实例插件将后续启动请求交给已有进程，不重复注册全局快捷键。直接启动显示主窗口，带文件启动由文档归属决定显示哪个窗口。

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
- 向主窗口、快速记录和外部文档窗口定向发送带 generation 的 `quicknote-request-quit`。窗口锁定整个文档的交互与应用快捷键，包括挂载到 `body` 的对话框，再保存并回报本代结果。已回报的窗口继续持锁，直到整个应用退出或主进程取消本代退出。
- 全部窗口成功：`app.exit(0)`。
- 任一窗口失败、8 秒超时或发现新编辑窗口时，取消本代退出，通知所有参与者解除对应锁。主窗口显示 `quicknote-quit-blocked` 的原因。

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

### 6.6 多工作区与文件关联（G1 Core 2.0）

- 本机注册：`%APPDATA%\QuickNote\workspaces.json` 保存 `id`（本机 UUID）、`canonicalRoot`、`displayName`、`lineageId`、状态与时间。
- 共享身份：`<root>/.quicknote/workspace.json` 保存 `workspaceLineageId`；同一知识库的多设备副本共享该 ID，本机 UUID 各自独立。
- 旧单根目录在首次运行时迁移为一个注册项；`config.json` 的 `workspaceRoot` 继续表示当前工作区，兼容旧命令。
- 命令级隔离：笔记、搜索、回收站、恢复、附件命令接受可选 `workspaceId`；编辑会话记录打开时的工作区，迟到保存写回原工作区。
- 移除只解除注册并保留磁盘文件；永久删除是独立入口，需预览真实根目录并二次确认，拒绝受保护目录与重解析点。
- 文件关联：NSIS 注册 `.md` 与 `.markdown`。单实例与冷启动参数进入同一打开队列。主窗口初始隐藏，工作区内文件唤起所属工作区，工作区外文件仅打开或聚焦独立文档窗口，保留主窗口原有页面及可见状态，不进入索引、备份与同步。
- 备份：手动 ZIP 包含笔记、附件与共享身份文件，可选 Git 历史（`git bundle`）；清单含逐条目 SHA-256，恢复先校验后写入新目录，AppData 与凭据始终排除。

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

## 10. G2 Wiki 1.0

### 10.1 范围与来源

- 主窗口的「Wiki」入口提供离线配置、生成、浏览、搜索、编辑和历史恢复。每个工作区内，同一实际目录只对应一个 Wiki，默认递归扫描 `.md` 与 `.markdown`。排除项使用相对于源目录的路径，目录排除覆盖其子树。
- 扫描原笔记时跳过隐藏目录、应用元数据、所有 Wiki 输出和重解析点。父 Wiki 的范围遇到最近的子 Wiki 即停止向下扫描，子 Wiki 尚未发布也会形成边界。父 Wiki 只引用经共享发布历史和内容摘要验证的子 Wiki `OVERVIEW.md`。
- 来源路径相对于工作区。来源缺失时保留引用并标示缺失，来源内容、集合或范围变化时标示过期。相同 Markdown 在 Git 副本间因为换行格式变化而重新签出时，使用统一换行的共享内容摘要。人工保存与发布确认另用本机原字节摘要校验。

### 10.2 数据位置

| 位置 | 内容 |
| --- | --- |
| `<源目录>/.quicknote-wiki/` | 已发布的 `INDEX.md`、`OVERVIEW.md`、`topics/*.md`，可用 Markdown 编辑器读写。 |
| `.quicknote-wiki/metadata/manifest.json` | 版本为 `1` 的共享清单，保存 Wiki ID、相对来源范围、范围与来源摘要、文档及当前发布记录。 |
| `.quicknote-wiki/metadata/bases/`、`.quicknote-wiki/metadata/versions/` | 生成基线、历史发布 JSON 与按内容摘要保存的 Markdown 快照。 |
| `%APPDATA%\QuickNote\wiki\<工作区分区>\` | 按本机工作区 UUID 派生的独立分区，保存 `wiki-scopes.json`、`reviews/` 候选与 `pending/` 中断发布记录。 |

共享 Wiki 文件随工作区 Git 文件和普通 ZIP 载荷携带。AppData 范围覆盖、候选和中断记录留在本机。新 Git 副本或恢复到新目录的 ZIP 从共享清单发现已发布 Wiki。配置范围和生成候选只写 AppData，首次确认发布后才建立共享 Wiki。

### 10.3 发布、编辑与恢复

- 在发布预览中比较现稿、上次生成基线与新候选。非重叠改动可合并到候选，基线缺失或改动重叠时由用户显式选择保留、替换或编辑。可以逐篇选择或整批确认。确认前若源、批准文档的目标、范围或工作区位置有变化，旧候选失效并需重新预览。
- 直接保存 Wiki Markdown 更新当前文件。历史恢复先形成候选，确认后新增一次发布。若批准恢复将替换或移除尚未发布的人工内容，先将这些页面纳入可恢复的历史快照。
- 发布先在 AppData 记录已批准事务，再写 Markdown、基线和历史，最后提交 manifest。中断后从 Wiki 恢复入口校验目录身份和文件摘要，并续做同一事务。遇到额外变化时保留现场并报告冲突。QuickNote 会在补完待恢复发布前拦截该工作区的应用内备份和同步。

## 11. G3 可选 AI

- AI 默认关闭。设备上的所有工作区共用 Windows Credential Manager 中的 QuickNote OpenAI Key。每个工作区分别允许整理、增强 Wiki、语义索引与证据问答，设置相对目录、排除项和本机 USD 预算。停止使用或清除 Key 保留原授权设置与 Markdown。
- 凭据、权限、工作区身份和文件版本由 Rust 复核。仅在用户触发任务时调用固定 OpenAI Responses 或 Embeddings 端点。输入是经过授权的笔记或有限片段。内容与指令分离，模型只返回结构化文本和本机分配的标识。
- 并发调度先原子预留单次、每 UTC 日和每 UTC 月预算，再依返回 token 用量结算。无法确认的费用继续占用相应账期预算。取消、凭据变化和授权变动使排队请求与未应用结果失效。
- 整理只更新已选择的 Markdown。候选、差异、批准和撤销都绑定来源版本与工作区身份。增强 Wiki 从已发布的基础 Wiki 生成审阅候选，复用共享基线、Diff、逐篇或整批确认和历史保护。
- 问答先找当前且授权的 Wiki 证据，证据不足时查原笔记。没有 Wiki 时提供生成基础 Wiki 和直接查原笔记两个入口。模型引用使用本机发放的标识，导航前复查路径、版本和行段。历史回答还校验该轮实际发送的全部来源。
- 设置、用量、向量、对话和未发布候选存于 `AppData/.quicknote/ai/<设备工作区分区>/`。分区来自本机 UUID；线索和分析结果留在本地。Git 与 ZIP 既有的 `.quicknote` 过滤同样覆盖私有 AI 数据。确认写入的 Markdown 根据原工作区规则参与 Git 与 ZIP。

语义索引按工作区、允许与排除范围、模型和片段内容复用，每次只在用户确认后发送最多 128 个待处理片段。使用时重新收集授权语料，旧索引仅在原语料一致时迁移。证据跳回只在内存中保留本次问题、来源定位与会话标识，返回时重新核对。汇总预览只读取明确选择的授权文件，模型只接收已展示的摘录和编号。
