# QuickNote M2 执行计划（本地笔记核心）

- 日期：2026-11-20
- 状态：已完成（2026-11-20）；执行结果见 `docs/M2_REPORT.md`
- 基线：GitHub 私有仓库 `https://github.com/zhang-junxiong/QuickNote`，`main` 已推送 M1 基线 `f3f3361`
- 约束：不开发 Gitee 同步；不提前实现 M3 Widget；Markdown 正文是唯一权威；不删除/覆盖用户数据；不 force push / reset --hard

## 1. 范围

1. 工作区：首次选择、原生目录、扫描预览、非空目录确认、更换、刷新、中文/长路径、跳过 `.git`/缓存/日志/隐藏系统目录。
2. 笔记：新建、读取、编辑、自动保存、重命名、移动、删除到回收站、恢复、最近编辑、置顶。
3. 数据安全：600ms 防抖、串行保存队列、SHA-256 revision、Rust 文件写锁、原子写入、外部修改检测、多窗口冲突、保存失败保留缓冲区、恢复草稿。
4. 搜索：标题+正文、中文、文件夹筛选、修改时间排序、高亮、索引自动更新与损坏重建。
5. UI：新建、文件夹树、右键菜单、删除确认、保存状态、工作区路径、搜索、空/错误状态。

## 2. 后端设计

### DTO 扩展

- `WorkspaceInspection { path, name, isEmpty, dirCount, markdownCount, otherCount, truncated, warnings, sampleEntries }`
- `WorkspaceStatus` 保持；`workspace_select_root` 改为返回 `WorkspaceInspection | null`，确认后调用 `workspace_set_root`。
- `NoteSummary` 增加 `pinned: bool`、`lastOpenedAt: Option<String>`。
- `NoteStat { relativePath, revision, size, modifiedAt }`
- `TrashItem { trashId, originalRelativePath, title, deletedAt, size }`
- `RecoveryDraft { relativePath, content, baseRevision, savedAt }`
- `SearchHit { relativePath, title, snippet, modifiedAt, matchInTitle }`
- `SearchQuery { query, folderRelativePath?, limit? }` 作为命令参数。

### 服务

- `filesystem::atomic` 复用。
- `filesystem::paths` 复用；增加 `WorkspaceRoot::join_checked` 的 crate 可见性、`display_path`。
- `services::workspace`：`inspect(path)` 扫描预览；`scan` 复用；跳过隐藏目录、`.git`、`node_modules`、`target`、`dist`、`trash`、`logs`、`cache`、符号链接。
- `services::notes`：
  - `create(root, parent, title, content)`：默认 `Inbox`；唯一文件名 `YYYY-MM-DD-HHmmss-<slug>.md`；不覆盖；原子写入。
  - `write(root, relative, content, expected_revision)`：文件写锁内重新读 hash；不匹配返回 `EXTERNAL_MODIFICATION_CONFLICT`；原子写入；返回新 revision。
  - `rename/move`：禁止覆盖；目录必须存在；更新 meta。
  - `stat(root, relative)`；`list` 合并 meta。
- `services::meta`：`%APPDATA%\QuickNote\workspaces\<workspace-hash>\meta.json`，保存 pinned/recent；提供 annotate/set_pinned/mark_opened/remap/remove。
- `services::trash`：`%APPDATA%\QuickNote\trash\<workspace-hash>\<trash-id>\{meta.json,content.md}`；trash 先复制并校验 hash 再删除原件；restore 目标冲突时生成唯一 `-restored` 名称；跨卷回退复制+校验。
- `services::recovery`：`%APPDATA%\QuickNote\recovery\<workspace-hash>\<note-hash>.json`；put/get/list/delete；成功保存后删除。
- `services::search`：`%APPDATA%\QuickNote\index\<workspace-hash>.json`；索引含 title/text/textLower/mtime/size；按 mtime+size 增量刷新；JSON 损坏则重建；中文子串匹配；标题命中优先，再按修改时间倒序；限制 50；变更后 invalidate。
- `NoteWriteRegistry`：按 canonical path 的 `Arc<Mutex<()>>`，`note_write` 在 `spawn_blocking` 内阻塞获取。
- `AppState` 增加：`note_locks: Arc<NoteWriteRegistry>`、`search_cache: Arc<Mutex<SearchCache>>`、workspace hash/meta 辅助。

### 命令

- Workspace：`workspace_inspect_root(path)`、`workspace_select_root() -> inspection|null`、`workspace_set_root`、`workspace_get_status`、`workspace_scan`。
- Notes：`note_list`、`note_read`、`note_create`、`note_write`、`note_rename`、`note_move`、`note_trash`、`note_restore`、`note_stat`、`note_mark_opened`、`note_set_pinned`。
- Trash：`trash_list`。
- Recovery：`recovery_put`、`recovery_get`、`recovery_list`、`recovery_delete`。
- Search：`search_query(query, folderRelativePath?, limit?)`、`search_rebuild_index`。
- 保持 `NOT_IMPLEMENTED`：Gitee 同步、快速窗口、快捷键。
- 所有未实现命令不得假成功。

## 3. 前端设计

- `types/api.ts` 增加上述 DTO。
- `services/notes/workspace/trash/recovery/search` 增加调用。
- `stores/note-session.ts`：
  - 状态：path、content、baseRevision、savedContent、dirty、saveStatus（saved/dirty/saving/error/conflict）、conflict、recoveryDraft。
  - `open`：flush 当前；读文件；`note_mark_opened`；检查 recovery。
  - `updateContent`：600ms 防抖保存 + 1000ms 防抖 recovery_put。
  - `flush`：单飞串行；每次取最新 content；成功后更新 revision；冲突停止；失败保留 content。
  - `pollExternal`：每 3s `note_stat`；revision 变化且未 dirty 时自动重载；dirty 时显示冲突，提供“载入磁盘版本 / 另存为副本”，不自动覆盖。
  - `close/switch`：flush；失败阻止切换。
  - 窗口关闭：Tauri `onCloseRequested` 先 flush。
- `stores/workspace.ts`：selectedFolder、viewMode（folder/recent/pinned/trash/search）、trashItems、recoveryDrafts；notes 按 folder 过滤、pinned 优先。
- UI：
  - WorkspacePreviewDialog（非空目录确认）。
  - FolderTree（展开/收起、选择、全部/Inbox）。
  - NoteListPane：模式标题、搜索、结果 snippet 高亮、右键菜单、空/错误状态。
  - 新建/重命名/移动/删除确认 Modal。
  - EditorPane：正式编辑（revision 链路完成后）、保存状态、冲突 banner、恢复草稿 banner、Ctrl+S。
  - 回收站视图：恢复；不提供永久删除。
  - 最近编辑、置顶导航。
- 编辑器：CM6 继续使用；M2 开放编辑；不加入 Widget。

## 4. 测试

- Rust：中文/长路径、空/非空工作区、文件名冲突、create/rename/move、trash/restore、revision 冲突、并发写、外部修改、recovery、搜索中文/文件夹/索引损坏重建、1MB 读写。
- 前端 Vitest：SaveQueue 顺序/失败/冲突；错误归一化；编辑器状态。
- E2E（CDP）：工作区预览与选择、新建/编辑自动保存到磁盘、外部修改冲突、搜索、恢复草稿、主题。
- 所有测试实际运行；记录输出。

## 5. 执行顺序

1. 后端 DTO/state/services。
2. 后端 commands。
3. 后端测试。
4. 前端 types/services/session store。
5. UI 组件与交互。
6. 前端测试 + E2E。
7. typecheck/lint/test/cargo fmt/clippy/test/tauri build。
8. 更新 docs/M2_REPORT.md、.ai/PROJECT_STATE.md、.ai/TASKS.md、CHANGELOG.md、docs/IPC_CONTRACT.md。
9. 提交 `feat(m2): local notes core` 并推送 main（用户已批准）。

## 6. 环境

- GitHub CLI：`C:\Users\aazjx\AppData\Local\Microsoft\WinGet\Packages\GitHub.cli_Microsoft.Winget.Source_8wekyb3d8bbwe\bin\gh.exe`
- Git 身份：`zhang-junxiong` / `105429792+zhang-junxiong@users.noreply.github.com`（仓库本地）
- 测试用配置隔离：`QUICKNOTE_CONFIG_DIR`；CDP 9226；Vite 1420
