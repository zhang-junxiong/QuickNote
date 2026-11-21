# QuickNote 前后端接口契约（M2 / M3 / M4 / M5）

- 版本：0.1.0（M5 Gitee 手动双向同步）
- 更新：2026-11-20
- 传输：Tauri 2 `invoke`
- 前端封装：`src/services/ipc.ts` → `invokeCommand<T>(command, args)`
- 成功：直接返回业务 DTO
- 失败：返回统一错误 DTO（Tauri 将错误对象作为 reject 值）

## 1. 统一错误 DTO

```ts
interface ApiErrorPayload {
  code: ErrorCode;
  message: string; // 已脱敏、面向用户
  details?: string; // 已脱敏的补充信息，可能不存在
  retryable: boolean;
}
```

错误码清单（与 `src/types/api.ts`、`src-tauri/src/domain/error.rs` 保持一致）：

| 错误码 | 含义 | 可重试 |
|---|---|---|
| `WORKSPACE_NOT_CONFIGURED` | 尚未选择笔记根目录 | 否 |
| `WORKSPACE_INVALID` | 根目录不是文件夹或不可用 | 否 |
| `WORKSPACE_NOT_FOUND` | 根目录不存在 | 否 |
| `INVALID_ARGUMENT` | 参数校验失败 | 否 |
| `INVALID_PATH` | 路径格式非法 | 否 |
| `PATH_OUTSIDE_WORKSPACE` | 路径穿越或绝对路径 | 否 |
| `NOTE_NOT_FOUND` | 笔记不存在或不是 Markdown | 否 |
| `NOTE_ALREADY_EXISTS` | 目标笔记已存在 | 否 |
| `EXTERNAL_MODIFICATION_CONFLICT` | 磁盘内容已被外部修改，保存被拒绝 | 否 |
| `UNSAVED_CHANGES` | 存在未保存修改 | 否 |
| `NOT_IMPLEMENTED` | 该命令属于后续里程碑 | 否 |
| `GIT_NOT_INSTALLED` | 未找到 Git | 否 |
| `GIT_NOT_A_REPOSITORY` | 当前目录不是 Git 仓库 | 否 |
| `GIT_AUTHENTICATION_FAILED` | Git 认证失败 | 否 |
| `GIT_PERMISSION_DENIED` | Git 权限不足 | 否 |
| `GIT_NETWORK_ERROR` | 网络错误 | 是 |
| `GIT_MERGE_CONFLICT` | 合并冲突 | 否 |
| `GIT_REPOSITORY_BUSY` | 仓库已有 Git 操作 | 是 |
| `GIT_TIMEOUT` | Git 命令超时 | 是 |
| `CREDENTIAL_STORE_UNAVAILABLE` | 凭据管理器不可用 | 否 |
| `CLIPBOARD_UNAVAILABLE` | 剪贴板不可访问 | 否 |
| `CLIPBOARD_NO_IMAGE` | 剪贴板中没有图片 | 否 |
| `UNSUPPORTED_FILE_TYPE` | 不是受支持的图片类型 | 否 |
| `ASSET_NOT_FOUND` | 图片/附件不存在 | 否 |
| `SHORTCUT_CONFLICT` | 全局快捷键被占用或注册失败 | 否 |
| `SYNC_NOT_CONFIGURED` | 尚未配置 Gitee 仓库 | 否 |
| `OPERATION_CANCELLED` | 用户取消 | 否 |
| `IO_ERROR` | 文件 I/O 失败 | 否 |
| `INTERNAL_ERROR` | 内部错误 | 否 |

## 2. 通用 DTO

```ts
interface WorkspaceStatus {
  configured: boolean;
  root: string | null; // 展示用绝对路径，已去除 \\?\ 前缀
  exists: boolean;
}

interface WorkspaceEntry {
  relativePath: string; // 统一使用 / 分隔
  name: string;
  isDir: boolean;
  modifiedAt: string | null; // RFC 3339
  size: number;
}

interface WorkspaceScan {
  root: string;
  entries: WorkspaceEntry[];
  truncated: boolean;
  warnings: string[];
}

interface WorkspaceInspection {
  path: string;
  name: string;
  isEmpty: boolean; // 文件系统层面是否为空（含隐藏文件）
  dirCount: number;
  markdownCount: number;
  otherCount: number;
  truncated: boolean;
  warnings: string[];
  sampleEntries: WorkspaceEntry[]; // 最多 20 项目录与 Markdown 文件
}

interface NoteSummary {
  relativePath: string;
  title: string;
  modifiedAt: string | null;
  size: number;
  pinned: boolean;
  lastOpenedAt: string | null;
}

interface NoteDocument {
  relativePath: string;
  content: string;
  revision: string; // SHA-256 hex
  modifiedAt: string | null;
}

interface NoteStat {
  relativePath: string;
  revision: string;
  size: number;
  modifiedAt: string | null;
}

interface TrashItem {
  trashId: string;
  originalRelativePath: string;
  title: string;
  deletedAt: string;
  size: number;
}

interface RecoveryDraft {
  relativePath: string;
  content: string;
  baseRevision: string;
  savedAt: string;
}

interface AssetInfo {
  relativePath: string; // 工作区相对路径 assets/images/...
  markdown: string; // ![](assets/images/...)
  width: number;
  height: number;
  bytes: number;
}

interface SearchHit {
  relativePath: string;
  title: string;
  snippet: string;
  modifiedAt: string | null;
  matchInTitle: boolean;
}

interface AppConfig {
  workspaceRoot: string | null;
  theme: string; // light | dark | system
  sidebarCollapsed: boolean;
  editorFontSize: number;
  quickCaptureShortcut: string; // 默认 Ctrl+Shift+N
  giteeRemoteUrl: string | null;
  giteeUsername: string | null;
  giteeBranch: string; // 默认 main
  deviceName: string;
  lastSyncAt: string | null;
  schemaVersion: number;
}

interface ShortcutStatus {
  accelerator: string;
  registered: boolean;
  error: string | null; // 启动注册或恢复失败原因
}

interface RemoteInfo {
  url: string;
  defaultBranch: string | null;
  branches: string[];
  isEmpty: boolean;
}

interface SyncStatus {
  configured: boolean;
  remoteUrl: string | null;
  branch: string;
  deviceName: string;
  tokenConfigured: boolean;
  isRepo: boolean;
  currentBranch: string | null;
  lastSyncAt: string | null;
  cloudProvider: string | null;
  cloudAccountLogin: string | null;
  cloudRepository: string | null;
  bindingMode: "oauth" | "pat" | null;
}

type SyncChangeKind = "added" | "modified" | "deleted" | "renamed" | "conflict";
type SyncDirection = "local-to-remote" | "remote-to-local" | "both";

interface SyncChange {
  path: string;
  kind: SyncChangeKind;
  direction: SyncDirection;
  isBinary: boolean;
  oldPath: string | null;
}

interface SyncPreview {
  configured: boolean;
  remoteUrl: string | null;
  branch: string;
  deviceName: string;
  repoInitialized: boolean;
  requiresInit: boolean;
  remoteEmpty: boolean;
  localChanges: SyncChange[];
  remoteChanges: SyncChange[];
  conflicts: SyncChange[];
  blockedFiles: string[];
  ahead: number;
  behind: number;
  canAutoSync: boolean;
  warnings: string[];
  lastSyncAt: string | null;
}

interface SyncResult {
  success: boolean;
  initialized: boolean;
  committed: boolean;
  merged: boolean;
  pushed: boolean;
  pulled: number;
  added: number;
  modified: number;
  deleted: number;
  pushedFiles: number;
  message: string;
  warnings: string[];
}

interface SyncRecord {
  id: string;
  finishedAt: string;
  device: string;
  result: string;
  added: number;
  modified: number;
  deleted: number;
  pulled: number;
  pushed: number;
  message: string;
}

interface ConflictDetail {
  path: string;
  localContent: string | null;
  remoteContent: string | null;
  baseContent: string | null;
  isBinary: boolean;
  localLabel: string;
  remoteLabel: string;
}

interface HealthInfo {
  appVersion: string;
  tauriVersion: string;
  os: string;
  arch: string;
  configDir: string;
  logDir: string;
  gitAvailable: boolean;
  gitVersion: string | null;
}

interface GitStatus {
  isRepo: boolean;
  branch: string | null;
  dirtyFiles: number;
  hasUntracked: boolean;
}

interface CredentialStatus {
  account: string;
  configured: boolean; // 不返回 Token 明文
}
```

## 3. 命令清单

### Config

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `config_get` | — | `AppConfig` | 已实现 |
| `config_update` | `{ patch: ConfigPatch }` | `AppConfig` | 已实现；校验主题与字号，原子写入 |

`ConfigPatch` 支持 `theme`、`sidebarCollapsed`、`editorFontSize`、`quickCaptureShortcut`、`giteeRemoteUrl`、`giteeUsername`、`giteeBranch`、`deviceName`。快捷键修改应优先使用 `system_register_shortcut`，以便同时完成系统注册；Gitee 配置优先使用 `git_configure_remote`。

### Workspace

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `workspace_get_status` | — | `WorkspaceStatus` | 已实现 |
| `workspace_inspect_root` | `{ path }` | `WorkspaceInspection` | 已实现；只读预览，不写配置 |
| `workspace_select_root` | — | `WorkspaceInspection \| null` | 已实现；原生目录选择器；取消返回 `null`；确认前不切换 |
| `workspace_set_root` | `{ path }` | `WorkspaceStatus` | 已实现；写入配置并刷新工作区 |
| `workspace_change_root` | `{ path }` | `WorkspaceStatus` | 已实现；`workspace_set_root` 的别名 |
| `workspace_scan` | — | `WorkspaceScan` | 已实现；跳过 `.git`、隐藏项、`logs`、`cache`、`node_modules`、`target`、`dist` 等目录及符号链接 |

### Notes

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `note_list` | — | `NoteSummary[]` | 已实现；合并置顶/最近编辑元数据，置顶优先 |
| `note_read` | `{ relativePath }` | `NoteDocument` | 已实现；UTF-8、≤ 8MB、SHA-256 revision |
| `note_create` | `{ parentRelativePath?, title, content }` | `NoteDocument` | 已实现；默认 `Inbox`；同名自动加 `-2` 后缀，不覆盖 |
| `note_write` | `{ relativePath, content, expectedRevision }` | `NoteDocument` | 已实现；工作区/文件写锁 + revision 校验 + 原子写入 |
| `note_rename` | `{ relativePath, newName }` | `NoteDocument` | 已实现；同目录重命名，不覆盖 |
| `note_move` | `{ relativePath, newParentRelativePath }` | `NoteDocument` | 已实现；目标目录必须存在，不覆盖 |
| `note_trash` | `{ relativePath }` | `TrashItem` | 已实现；复制并校验 SHA-256 后删除原件 |
| `note_restore` | `{ trashId }` | `NoteDocument` | 已实现；同名时使用 `-restored` 后缀 |
| `trash_list` | — | `TrashItem[]` | 已实现；按删除时间倒序 |
| `note_stat` | `{ relativePath }` | `NoteStat` | 已实现；前端每 3 秒轮询外部修改 |
| `note_mark_opened` | `{ relativePath }` | `void` | 已实现；写入最近编辑元数据 |
| `note_set_pinned` | `{ relativePath, pinned }` | `void` | 已实现 |

### Recovery（恢复草稿）

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `recovery_put` | `{ relativePath, content, baseRevision }` | `void` | 已实现；写入 AppData，不写入笔记仓库 |
| `recovery_get` | `{ relativePath }` | `RecoveryDraft \| null` | 已实现 |
| `recovery_list` | — | `RecoveryDraft[]` | 已实现 |
| `recovery_delete` | `{ relativePath }` | `void` | 已实现 |

### Search

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `search_query` | `{ query, folderRelativePath?, limit? }` | `SearchHit[]` | 已实现；标题+正文，中文子串匹配，标题命中优先，默认 50 条 |
| `search_rebuild_index` | — | `number` | 已实现；重建后返回索引笔记数 |

搜索索引位于 `%APPDATA%\QuickNote\index\<workspace-hash>.json`，只保存可重建的派生数据，不是正文来源。索引按文件修改时间与大小增量刷新，JSON 损坏时自动重建。

### Assets（M3 图片附件）

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `asset_import_file` | `{ path }` | `AssetInfo` | 已实现；复制拖入/选择的图片到 `assets/images/`，不覆盖 |
| `asset_save_clipboard_image` | — | `AssetInfo` | 已实现；读取系统剪贴板图片并保存 PNG |
| `asset_stat` | `{ relativePath }` | `AssetInfo` | 已实现；尺寸、字节数 |

图片读取使用自定义协议 `http://qnasset.localhost/?note=<笔记相对路径>&src=<图片引用>`。Rust 以笔记所在目录为基准解析 `src`，允许 `../assets/...`，但 canonicalize 后必须位于工作区根目录内；绝对路径、协议 URL、反斜杠、越界路径与越界符号链接一律拒绝。图片响应带 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`。

### Security

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `security_credential_status` | `{ account }` | `CredentialStatus` | 已实现；只查询是否存在，不返回明文 |

Token 的写入/更新/删除将在 M5 通过 Windows Credential Manager 封装实现，禁止写入 JSON、日志或源码。

### Git / Sync

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `git_get_status` | — | `GitStatus` | 已实现；只读，使用参数数组与超时 |
| `git_configure_remote` | `{ remoteUrl, username?, branch?, deviceName? }` | `AppConfig` | 已实现；仅校验并持久化，不保存 Token |
| `git_test_remote` | — | `RemoteInfo` | 已实现；`ls-remote` 读取分支与默认分支 |
| `git_disconnect_remote` | — | `AppConfig` | 已实现；清除配置与 Token，保留本地 Git 仓库 |
| `sync_clone_repository` | `{ targetPath, branch? }` | `WorkspaceInspection` | 已实现；目标必须为空目录 |
| `sync_get_status` | — | `SyncStatus` | 已实现 |
| `sync_preview` | — | `SyncPreview` | 已实现；持仓库锁执行 fetch 与差异比较 |
| `sync_execute` | — | `SyncResult` | 已实现；commit → ff/merge → push |
| `sync_cancel` | — | `void` | 已实现；安全阶段取消 |
| `sync_get_history` | — | `SyncRecord[]` | 已实现；AppData JSON，最多 50 条 |
| `sync_conflict_detail` | `{ path }` | `ConflictDetail` | 已实现；本地/远端/基础版本 |
| `sync_resolve_conflict` | `{ path, action, mergedContent? }` | `number` | 已实现；先备份，再记录解决方式 |
| `sync_clear_resolutions` | — | `void` | 已实现 |

### System

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `system_health_check` | — | `HealthInfo` | 已实现 |
| `system_show_main_window` | — | `void` | 已实现；显示、还原并聚焦主窗口 |
| `system_hide_main_window` | — | `void` | 已实现；隐藏到托盘 |
| `system_show_quick_window` | — | `void` | 已实现；复用或创建 `quick-capture` 窗口 |
| `system_close_quick_window` | — | `void` | 已实现；destroy 快速窗口 |
| `system_shortcut_status` | — | `ShortcutStatus` | 已实现；启动注册结果与冲突原因 |
| `system_register_shortcut` | `{ accelerator }` | `ShortcutStatus` | 已实现；注销旧键→注册新键→持久化；失败恢复旧键并返回 `SHORTCUT_CONFLICT` |
| `system_unregister_shortcut` | — | `void` | 已实现 |
| `system_open_url` | `{ url }` | `void` | 已实现；只允许 http/https/mailto，Rust 再次校验 |
| `system_set_zoom` | `{ factor }` | `void` | 已实现；0.5–3.0，用于 DPI/缩放验证 |
| `system_request_quit` | — | `void` | 已实现；向所有编辑窗口发起 flush 协调 |
| `system_quit_ready` | `{ label, success, message? }` | `void` | 已实现；窗口回报保存结果，全部成功才退出 |
| `system_flush_quick_window` | — | `boolean` | 已实现；同步前要求快速窗口 flush，8 秒超时 |
| `system_sync_flush_ready` | `{ generation, success, message? }` | `void` | 已实现；快速窗口回报同步前 flush 结果 |
| `system_quit` | — | `void` | 已实现；等同 `system_request_quit`，不再直接 `exit` |

## 4. M2 保存链路

1. 编辑停止约 600ms 后，前端自动保存。
2. 前端 `SerialSaveQueue` 保证同一时刻只有一个保存请求，新编辑只保留最新快照。
3. 每次保存携带打开或上次保存得到的 `expectedRevision`。
4. Rust 在锁内重新读取磁盘 SHA-256；不一致返回 `EXTERNAL_MODIFICATION_CONFLICT`，不写入。
5. 写入使用同目录临时文件 + flush/sync + 原子替换。
6. 保存失败保留编辑器缓冲区；冲突或失败时写入恢复草稿。
7. 保存成功后删除恢复草稿并更新 revision。
8. 前端每 3 秒调用 `note_stat` 检测外部修改；本地无未保存内容时自动载入磁盘版本，有未保存内容时暂停保存并提示用户选择。

M3 编辑器（行内渲染、表格 Widget、图片、代码块）完全不绕过该链路：所有修改都通过 CodeMirror transaction 进入 `EditorState.doc`，再由同一 `note-session` 保存。

## 5. M3 编辑器行为

- 默认行内渲染；工具栏可切换“行内 / 源码”，切换使用 CodeMirror `Compartment`，不重建 EditorView、不改文档与撤销历史。
- 表格默认用 block widget 替换表格源码；单元格提交只替换单元格 range，增删行列/对齐只替换表格块或分隔行单元格。
- 表格 `Ctrl+Z / Ctrl+Y` 转发给 CodeMirror 历史；窗口关闭前会提交当前单元格未提交输入。
- 图片可点击进入源码编辑；粘贴、拖放、工具栏粘贴均保存到 `assets/images/` 并插入相对笔记目录的路径。
- 链接普通点击进入编辑；Ctrl+点击打开；右键菜单支持打开、复制、编辑；URL 协议由前端与 Rust 双重校验。
- 恢复中心视图列出 AppData 中的恢复草稿，可恢复或删除。

## 6. 数据与安全约束

1. Markdown 源码是唯一权威数据；SQLite/索引不得成为正文唯一副本。M2 未引入 SQLite，搜索索引为 JSON；M3 Widget 不保存独立正文。
2. 笔记相对路径统一使用 `/`，拒绝绝对路径、`.`、`..`、盘符、反斜杠与 Windows 保留名。图片 `src` 允许 `..` 片段（例如 `../assets/...`），但必须由 Rust canonicalize 后确认位于工作区根目录内。
3. 解析后的最终路径必须位于规范化的工作区根目录内。
4. 配置、笔记、回收站副本、恢复草稿与搜索索引均使用临时文件 + flush/sync + 原子替换。
5. 回收站、恢复草稿、搜索索引与元数据位于 `%APPDATA%\QuickNote`，不写入笔记仓库。
6. 日志写入应用配置目录，不写入笔记仓库；日志与错误 DTO 经过敏感信息脱敏。
7. Git 使用参数数组、固定工作目录、禁用交互提示与 hooks、超时与输出限长。
8. 同一仓库的 Git 写操作必须通过仓库级互斥锁；M1 已建立锁原语。
9. 未实现命令必须返回 `NOT_IMPLEMENTED`，不得返回假成功。

## 7. 参数命名

Rust 命令参数使用 snake_case；前端 `invoke` 使用 camelCase 键名（Tauri 自动映射），例如：

```ts
invokeCommand<NoteDocument>("note_read", { relativePath: "Inbox/hello.md" });
```

## 8. M4 快速记录与窗口协调

### 8.1 快速窗口

- label：`quick-capture`，路由 `index.html#/quick-capture`。
- `system_show_quick_window` 已存在窗口时 `show + unminimize + set_focus` 并发送 `quicknote-quick-focus`，不重复创建。
- 快速窗口在挂载时和“保存并继续”时调用 `note_create`，`parentRelativePath = null`（Rust 默认 `Inbox`），标题为 `快速记录 YYYY-MM-DD HH-mm-ss`。
- 保存链路完全复用 note-session：600ms 防抖 → `SerialSaveQueue` → `note_write`（revision + 原子写入）。

### 8.2 窗口事件

| 事件 | 方向 | 载荷 | 说明 |
|---|---|---|---|
| `quicknote-quick-focus` | Rust → quick-capture | 无 | 复用窗口时聚焦编辑器 |
| `quicknote-workspace-changed` | quick-capture → 所有窗口 | `string \| null` | 主窗口防抖刷新列表 |
| `quicknote-file-drop` | Rust → 当前窗口 | `string[]` | 图片拖放导入 |
| `quicknote-request-quit` | Rust → main / quick-capture | `number`（generation） | 请求窗口 flush |
| `quicknote-quit-blocked` | Rust → main | `string` | 保存失败或超时，退出已取消 |
| `quicknote-window-error` | Rust → main | `string` | 创建快速窗口失败 |
| `quicknote-open-sync` | Rust → main | 无 | 托盘“同步中心”打开设置页 |
| `quicknote-request-sync-flush` | Rust → quick-capture | `number`（generation） | 同步前请求快速窗口保存 |
| `quicknote-sync-flush-failed` | Rust → main | `string` | 快速窗口保存失败，同步取消 |

### 8.3 M5 同步前保存

1. 同步中心先对主窗口执行 `flushActiveTableEdit()` + `session.flush()`。
2. 调用 `system_flush_quick_window`；Rust 向 `quick-capture` 发送 `quicknote-request-sync-flush`。
3. 快速窗口提交表格输入与会话保存后调用 `system_sync_flush_ready`。
4. 任一窗口保存失败，同步中心取消本次预览/执行。

### 8.4 退出协调

1. 托盘退出、设置页退出或 `system_quit` 调用 `system_request_quit`。
2. Rust 记录本次退出 generation，向当前存在的 `main` / `quick-capture` 发送 `quicknote-request-quit`。
3. 每个窗口执行 `flushActiveTableEdit()` → `session.flush()`，然后调用 `system_quit_ready(label, success, message?)`。
4. 全部成功：`app.exit(0)`。
5. 任一失败或 8 秒超时：清空协调状态，显示主窗口并发送 `quicknote-quit-blocked`，应用继续运行。

## 9. M5 Gitee 同步

### 9.1 配置与凭据

- `git_configure_remote` 只持久化 URL、用户名、分支、设备名，不保存 Token。
- Token 通过 `security_credential_set` 写入 Windows Credential Manager（service `QuickNote.Gitee`，account `gitee:default`）。
- `security_credential_status` 只返回 `configured`，不返回明文；`security_credential_delete` 删除 Token。
- 发布版默认只接受 `https://gitee.com/owner/repo`；调试构建或显式 `QUICKNOTE_ALLOW_LOCAL_REMOTE=1` 允许本地绝对路径/file:// 远端用于 bare remote 自动化测试。
- Token 通过子进程环境变量 `GIT_CONFIG_COUNT` / `http.extraHeader` 注入 Git，不进入 argv、配置文件或日志。

### 9.2 同步流程

1. `sync_preview` 获取仓库级互斥锁，执行 `git fetch --prune origin`。
2. 比较 `HEAD`、`origin/<branch>`、`merge-base`，解析本地工作区/本地提交/远端差异。
3. 同一路径双方修改、删除对修改、二进制冲突都进入 `conflicts`，`canAutoSync=false`。
4. `sync_execute` 再次检查冲突与未完成 merge/rebase，然后暂存允许同步的文件并提交 `QuickNote sync: <device> <timestamp>`。
5. 仅远端领先时 `merge --ff-only`；双方分叉时 `merge --no-ff`（已确认冲突方案时 `-X ours`）。
6. 普通 `git push origin HEAD:<branch>`，禁止 force；推送被拒绝时返回 `GIT_MERGE_CONFLICT` 并要求重新预览。
7. 推送后再次 fetch 并比较 HEAD 与 tracking ref，不一致时在结果中警告。
8. 同步记录写入 AppData `sync/<hash>-history.json`，最多 50 条。

### 9.3 冲突解决

- `sync_conflict_detail` 返回本地、远端与 merge-base 版本；二进制文件不返回文本。
- `sync_resolve_conflict` 支持 `keep-local`、`keep-remote`、`save-both`、`save-merged`。
- 任何写操作前先备份本地文件到 `%APPDATA%\QuickNote\sync\backups\<hash>\<timestamp>\`。
- `save-both` 将远端版本另存为 `<原名> (远端副本).md`，本地原文件保留。
- 解决方案持久化到 `sync/<hash>-resolutions.json`；全部冲突解决后下一次同步才允许推送；成功同步后清除。
- 二进制冲突禁止文本合并，只能保留一方或另存副本。

## 10. M5.2-B 云端账户（GitHub App）

### 10.1 DTO

```ts
interface CloudProviderInfo {
  id: string; // github
  name: string;
  configured: boolean;
  deviceFlow: boolean;
  createPersonalRepo: boolean;
  createOrgRepo: boolean;
  installUrl: string | null;
  message: string | null;
}

interface CloudAccount {
  id: string;
  provider: string;
  providerUserId: string;
  login: string;
  displayName: string | null;
  avatarUrl: string | null;
  status: "active" | "needs_reauth" | "revoked";
  tokenExpiresAt: string | null;
  refreshExpiresAt: string | null;
  bindingCount: number;
  lastUsedAt: string | null;
}

interface CloudLoginStart {
  sessionId: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

interface CloudLoginPoll {
  status: "pending" | "success" | "expired" | "denied" | "error";
  account: CloudAccount | null;
  message: string | null;
  interval: number | null;
}

interface CloudRepository {
  provider: string;
  providerRepoId: string;
  owner: string;
  name: string;
  fullName: string;
  description: string | null;
  cloneUrlHttps: string;
  htmlUrl: string;
  private: boolean;
  visibility: string;
  defaultBranch: string;
  ownerType: "user" | "organization";
  permissions: { admin: boolean; push: boolean; pull: boolean } | null;
  isEmpty: boolean | null;
  updatedAt: string | null;
}

interface CloudBinding {
  workspaceHash: string;
  mode: "pat" | "oauth";
  provider: string;
  accountId: string | null;
  accountLogin: string | null;
  repository: CloudRepository | null;
  remoteUrl: string;
  branch: string;
  lastSyncAt: string | null;
  createdAt: string;
  updatedAt: string;
}
```

Token、device_code、OAuth code 均不出现在 DTO 中。

### 10.2 命令

| 命令 | 参数 | 返回 | 说明 |
|---|---|---|---|
| `cloud_list_providers` | — | `CloudProviderInfo[]` | 读取 Provider 配置状态 |
| `cloud_begin_github_login` | — | `CloudLoginStart` | 启动 Device Flow |
| `cloud_poll_github_login` | `sessionId` | `CloudLoginPoll` | 按 interval 轮询 |
| `cloud_cancel_github_login` | `sessionId` | `void` | 取消授权 |
| `cloud_list_accounts` | — | `CloudAccount[]` | 多账号列表 |
| `cloud_logout_account` | `accountId` | `void` | 有绑定时拒绝 |
| `cloud_list_repositories` | `accountId, page?, perPage?, search?` | `CloudRepositoryPage` | 安装仓库 + 用户仓库 |
| `cloud_list_organizations` | `accountId` | `CloudOrganization[]` | 组织列表 |
| `cloud_create_repository` | `accountId, request` | `CloudRepository` | 创建私有仓库 |
| `cloud_bind_workspace` | `accountId, owner, repo, branch, overwrite?` | `CloudBindingResult` | 绑定当前工作区 |
| `cloud_get_binding` | — | `CloudBinding \| null` | 当前工作区绑定 |
| `cloud_binding_status` | — | `CloudSyncStatus` | 同步中心摘要 |
| `cloud_unbind_workspace` | — | `boolean` | 只删除绑定 |

### 10.3 与 M5 同步命令的兼容

- `sync_preview` / `sync_execute` 优先使用 `cloud/bindings/<hash>.json`：
  - `mode=oauth`：刷新 GitHub Token，返回 `GitAuth { username: "x-access-token" }`。
  - `mode=pat`：沿用 Gitee PAT。
- 无绑定时行为与 M5 完全相同。
- `sync_get_status` 新增云端字段，旧字段保持兼容。
- `sync_get_history`、冲突与删除逻辑不变。

## 11. M5.2-C1 Provider 迁移兼容说明

M5.2-C1 只调整 Rust 内部架构，**未新增、删除或重命名任何 Tauri 命令，也未修改 DTO 字段**。

### 11.1 命令与 DTO

- `cloud_list_providers`、`cloud_begin_github_login`、`cloud_poll_github_login`、`cloud_cancel_github_login` 不变。
- `cloud_list_accounts`、`cloud_logout_account`、`cloud_list_repositories`、`cloud_list_organizations`、`cloud_create_repository` 不变。
- `cloud_bind_workspace`、`cloud_get_binding`、`cloud_binding_status`、`cloud_unbind_workspace` 不变。
- `sync_get_status`、`sync_preview`、`sync_execute`、`sync_cancel`、`sync_get_history`、冲突命令不变。
- `CloudAccount.status` 仍为 `"active" | "needs_reauth" | "revoked"`；前端不需要处理 `needsreauth`。

### 11.2 错误码

- GitHub 行为继续返回既有错误码：`CLOUD_PROVIDER_NOT_CONFIGURED`、`CLOUD_AUTH_REQUIRED`、`CLOUD_REPO_PERMISSION_DENIED`、`CLOUD_REPO_CREATE_FAILED`、`CLOUD_RATE_LIMITED`、`CLOUD_NETWORK_ERROR` 等。
- 未注册或初始化失败的 Provider 返回 `CLOUD_UNSUPPORTED`，消息包含 Provider 名称。
- 当前 Gitee 未注册，因此不会出现伪造的 Gitee 登录成功。

### 11.3 旧账户数据

- 读取 `accounts.json` 时兼容历史值 `status: "needsreauth"`，并归一化为 `needs_reauth`。
- 单条账户记录解析失败只跳过该条，不清空其他账号。
- 迁移写入使用原子替换，并保留 `accounts.json.pre-m5.2-c1.bak` / `accounts.json.bak`。
- 不删除、不重写 Windows Credential Manager 中的 Token。
- 存储路径、账号 UUID、凭据引用与绑定文件格式均不变。

### 11.4 同步凭据

- `sync_preview` / `sync_execute` 仍通过 `CloudService::resolve_sync_context` 获取 `(SyncOptions, Option<GitAuth>)`。
- `mode=oauth`：AccountService 取/刷新 Token → Provider `GitCredentialProvider` → `GitAuth`。
- 无绑定或 `mode=pat`：继续使用 M5 Gitee PAT（`gitee:default`）。
- `GitAuth`、`git/sync.rs` 与同步算法未改变；Token 不出现在命令参数、返回值或前端。
