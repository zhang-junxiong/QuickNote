# QuickNote 前后端接口契约（M1）

- 版本：0.1.0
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
| `EXTERNAL_MODIFICATION_CONFLICT` | 磁盘内容已被外部修改 | 否 |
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

interface NoteSummary {
  relativePath: string;
  title: string;
  modifiedAt: string | null;
  size: number;
}

interface NoteDocument {
  relativePath: string;
  content: string;
  revision: string; // SHA-256 hex
  modifiedAt: string | null;
}

interface AppConfig {
  workspaceRoot: string | null;
  theme: string; // light | dark | system
  sidebarCollapsed: boolean;
  editorFontSize: number;
  schemaVersion: number;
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

### Config（M1 已实现，扩展接口）

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `config_get` | — | `AppConfig` | 已实现 |
| `config_update` | `{ patch: ConfigPatch }` | `AppConfig` | 已实现；校验主题与字号，原子写入 |

`ConfigPatch` 支持 `theme`、`sidebarCollapsed`、`editorFontSize`。

### Workspace

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `workspace_get_status` | — | `WorkspaceStatus` | 已实现 |
| `workspace_select_root` | — | `WorkspaceStatus \| null` | 已实现；取消返回 `null` |
| `workspace_set_root` | `{ path }` | `WorkspaceStatus` | 已实现；供设置页与自动化测试 |
| `workspace_change_root` | `{ path }` | `WorkspaceStatus` | 已实现；`workspace_set_root` 的别名 |
| `workspace_scan` | — | `WorkspaceScan` | 已实现；只读，跳过硬编码的元数据/构建目录与符号链接 |

### Notes

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `note_list` | — | `NoteSummary[]` | 已实现；只读扫描 Markdown |
| `note_read` | `{ relativePath }` | `NoteDocument` | 已实现；UTF-8、≤ 8MB、SHA-256 revision |
| `note_create` | `{ parentRelativePath?, title, content }` | `NoteDocument` | `NOT_IMPLEMENTED`（M2） |
| `note_write` | `{ relativePath, content, expectedRevision }` | `NoteDocument` | `NOT_IMPLEMENTED`（M2） |
| `note_rename` | `{ relativePath, newName }` | `NoteDocument` | `NOT_IMPLEMENTED`（M2） |
| `note_move` | `{ relativePath, newParentRelativePath }` | `NoteDocument` | `NOT_IMPLEMENTED`（M2） |
| `note_trash` | `{ relativePath }` | `void` | `NOT_IMPLEMENTED`（M2） |
| `note_restore` | `{ trashId }` | `NoteDocument` | `NOT_IMPLEMENTED`（M2） |

### Search

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `search_query` | `{ query }` | `SearchHit[]` | `NOT_IMPLEMENTED`（M2） |
| `search_rebuild_index` | — | `void` | `NOT_IMPLEMENTED`（M2） |

### Security

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `security_credential_status` | `{ account }` | `CredentialStatus` | 已实现；只查询是否存在，不返回明文 |

Token 的写入/更新/删除将在 M5 通过 Windows Credential Manager 封装实现，禁止写入 JSON、日志或源码。

### Git / Sync

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `git_get_status` | — | `GitStatus` | 已实现；只读，使用参数数组与超时 |
| `git_configure_remote` | `{ remoteUrl }` | `void` | `NOT_IMPLEMENTED`（M5） |
| `git_test_remote` | — | `void` | `NOT_IMPLEMENTED`（M5） |
| `sync_preview` | — | `SyncPreview` | `NOT_IMPLEMENTED`（M5） |
| `sync_execute` | — | `void` | `NOT_IMPLEMENTED`（M5） |
| `sync_cancel` | — | `void` | `NOT_IMPLEMENTED`（M5） |

### System

| 命令 | 参数 | 返回 | 状态 |
|---|---|---|---|
| `system_health_check` | — | `HealthInfo` | 已实现 |
| `system_show_main_window` | — | `void` | 已实现；async，避免主线程死锁 |
| `system_show_quick_window` | — | `void` | `NOT_IMPLEMENTED`（M4） |
| `system_register_shortcut` | `{ accelerator }` | `void` | `NOT_IMPLEMENTED`（M4） |
| `system_unregister_shortcut` | — | `void` | `NOT_IMPLEMENTED`（M4） |
| `system_quit` | — | `void` | 已实现 |

## 4. 数据与安全约束

1. Markdown 源码是唯一权威数据；M1 编辑器为只读挂载。
2. 所有相对路径统一使用 `/`，拒绝绝对路径、`.`、`..`、盘符、反斜杠与 Windows 保留名。
3. 解析后的最终路径必须位于规范化的工作区根目录内。
4. 配置写入使用临时文件 + flush/sync + 原子替换。
5. 日志写入应用配置目录，不写入笔记仓库；日志与错误 DTO 经过敏感信息脱敏。
6. Git 使用参数数组、固定工作目录、禁用交互提示与 hooks、超时与输出限长。
7. 同一仓库的 Git 写操作必须通过仓库级互斥锁；M1 已建立锁原语。
8. 未实现命令必须返回 `NOT_IMPLEMENTED`，不得返回假成功。

## 5. 参数命名

Rust 命令参数使用 snake_case；前端 `invoke` 使用 camelCase 键名（Tauri 自动映射），例如：

```ts
invokeCommand<NoteDocument>("note_read", { relativePath: "Inbox/hello.md" });
```
