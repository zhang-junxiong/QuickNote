# QuickNote M2 交付报告 — 本地笔记核心

- 日期：2026-11-20
- 范围：工作区初始化、Markdown 笔记 CRUD、自动保存、revision 冲突保护、异常恢复、中文全文搜索、安全删除与恢复
- 基线：GitHub `zhang-junxiong/QuickNote`，M1 commit `f3f3361`
- 未包含：Gitee 同步（M5）、Typora 式行内渲染/表格/图片/代码块 Widget（M3）、快速记录窗口（M4）

## 1. 完成内容

### 1.1 工作区

- 首次启动通过 Windows 原生目录选择器选择笔记根目录。
- 选择后先返回只读预览 `WorkspaceInspection`，展示路径、文件夹数、Markdown 数、其他文件数、最多 20 条样例与警告。
- 用户确认后才写入配置并切换工作区；非空目录不会被覆盖、迁移或自动整理。
- 扫描跳过隐藏项、`.git`、`node_modules`、`target`、`dist`、`trash`、`logs`、`cache`、`temp`、`tmp`、回收站与系统卷目录、符号链接。
- 支持中文目录与 Windows 长路径（`\\?\` 规范化前缀）。
- 工作区切换前先保存当前笔记；保存失败会阻止切换。
- 左侧文件夹树支持展开/收起、层级筛选与刷新。

### 1.2 笔记管理

- 新建：默认写入 `Inbox`；标题即文件名；同名自动使用 `-2`、`-3` 后缀，绝不覆盖。
- 读取：UTF-8、≤ 8MB、SHA-256 revision。
- 编辑：CodeMirror 6 源码编辑，Markdown 源码为唯一权威数据。
- 自动保存：停止输入约 600ms 后触发；`Ctrl+S` 立即保存。
- 重命名、移动：同目录/跨目录，目标存在时返回 `NOTE_ALREADY_EXISTS`。
- 删除：复制正文到应用回收站并校验 SHA-256，成功后才删除原文件。
- 恢复：回收站条目恢复到原路径；同名时自动使用 `-restored` 后缀。
- 最近编辑：打开笔记写入 `lastOpenedAt`，左侧“最近编辑”视图展示。
- 置顶：元数据写入 AppData，列表置顶优先排序。
- 右键菜单：置顶/取消置顶、重命名、移动到…、删除到回收站。

### 1.3 自动保存与数据安全

保存链路：

```
CodeMirror onChange
  → 600ms 防抖
  → SerialSaveQueue（单飞、只保留最新快照）
  → note_write(expectedRevision)
  → Rust 工作区结构锁 + 文件写锁
  → 重新读取磁盘并计算 SHA-256
  → 不一致：EXTERNAL_MODIFICATION_CONFLICT（不写）
  → 一致：临时文件 + flush/sync + 原子替换
  → 更新前端 revision、删除恢复草稿
```

已实现：

- 旧 revision 不会覆盖新 revision。
- Rust 侧按工作区根目录与文件路径加互斥锁，保存、重命名、移动、删除互斥。
- 前端只允许一个保存请求在途；保存期间的新编辑只保留最新快照。
- 保存失败保留编辑器缓冲区，显示错误横幅并提供“重试保存”。
- 每 3 秒 `note_stat` 检测外部修改：
  - 本地无未保存内容：自动载入磁盘版本并提示。
  - 本地有未保存内容：暂停自动保存，显示冲突横幅。
- 冲突处理：
  - “载入磁盘版本”：先把本地内容写入恢复草稿，再载入磁盘版本。
  - “另存为副本”：把本地缓冲区保存为新笔记，再载入磁盘版本。
- 外部删除：识别 `NOTE_NOT_FOUND`，不自动重建原文件，可另存为副本。
- 恢复草稿：编辑后约 1000ms 写入 `%APPDATA%\QuickNote\recovery\<workspace-hash>\`；打开笔记时检测并提示“恢复草稿 / 丢弃”。
- 窗口关闭前先 `flush`；保存失败会阻止关闭并提示。
- 所有保存/结构操作均在 `spawn_blocking` 中执行，不阻塞 UI。

### 1.4 搜索

- 标题 + 正文全文搜索。
- 中文使用子串匹配，不依赖英文 tokenizer；无需 SQLite FTS5 也能获得可靠的中文结果。
- 文件夹范围筛选；标题命中优先，其次按修改时间倒序；默认最多 50 条。
- 搜索结果高亮标题与正文片段。
- 索引位于 `%APPDATA%\QuickNote\index\<workspace-hash>.json`，只保存可重建的派生数据。
- 按修改时间（纳秒）+ 大小增量刷新；文件变更、重命名、移动、删除后刷新。
- JSON 索引损坏时自动重建；UI 提供“重建搜索索引”入口。
- 索引不写入笔记仓库。

### 1.5 元数据与回收站位置

| 数据 | 路径 |
|---|---|
| 置顶/最近编辑 | `%APPDATA%\QuickNote\workspaces\<workspace-hash>\meta.json` |
| 回收站 | `%APPDATA%\QuickNote\trash\<workspace-hash>\<trash-id>\{meta.json,content.md}` |
| 恢复草稿 | `%APPDATA%\QuickNote\recovery\<workspace-hash>\<note-hash>.json` |
| 搜索索引 | `%APPDATA%\QuickNote\index\<workspace-hash>.json` |

`workspace-hash` 是规范化工作区路径（小写）的 SHA-256 前 16 位。测试可用 `QUICKNOTE_CONFIG_DIR` 隔离。

### 1.6 UI

- 保留 M1 三栏布局：左侧导航、中间笔记列表、右侧编辑区、顶部工具栏、底部状态栏。
- 新增：工作区预览确认对话框、文件夹树、最近编辑/置顶/回收站视图、新建/重命名/移动/删除对话框、右键菜单、搜索高亮、保存状态、冲突与恢复草稿横幅。
- 底部状态栏显示工作区状态、笔记数量、保存状态、当前路径与里程碑。
- 空状态、加载骨架、错误状态与“重建索引”入口。
- 保持简洁，未引入大型组件库。

## 2. 关键技术决策

### 2.1 搜索索引不使用 SQLite

`docs/ARCHITECTURE.md` 将 SQLite/FTS5 列为候选。M2 实际采用 JSON 派生索引，原因：

1. 中文全文搜索使用子串匹配，结果可控，不依赖 FTS5 的 tokenizer 配置。
2. 不新增原生 SQLite 依赖，降低构建与安装包复杂度。
3. 索引完全可重建，丢失或损坏不会影响笔记正文。
4. 当前个人笔记规模下，增量刷新 + 内存索引足够。

该决策不改变“Markdown 是唯一权威数据”的原则。若后续笔记量显著增长，可在 M3/M6 评估迁移到 FTS5，并补充中文分词测试。

### 2.2 保存互斥粒度

除文件级锁外，M2 使用工作区根目录作为结构锁，串行化同一工作区的保存、新建、重命名、移动、删除与恢复。这牺牲少量并发，换取“保存不会在重命名/删除交错时复活旧文件”的确定性。个人笔记场景下可接受。

### 2.3 新建文件命名

新建笔记使用用户标题作为文件名，冲突时追加 `-2`、`-3`，而不是时间戳前缀。这样可以保持文件名可读，并让用户在资源管理器中直接识别；唯一性由后端在锁内保证。

## 3. 测试结果

全部命令均实际执行。

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 通过：4 个文件、19 个测试 |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 通过：55 个测试 |
| `npm run test:ipc` | 通过：10/10（真实 Tauri IPC + 错误 DTO + 编辑器挂载 + 主题持久化） |
| `npm run test:e2e:m2` | 通过：19/19（真实 Tauri 窗口 + UI + 文件系统） |
| `npm run build` | 通过 |
| `npm run tauri build` | 通过；NSIS 安装包生成 |
| 发布版 EXE 启动 | 通过；窗口标题 QuickNote，IPC `system_health_check` 正常 |

### 3.1 Rust 测试覆盖

55 个测试包含：

- 工作区空目录/非空目录预览、中文路径、隐藏/日志/缓存目录跳过。
- 笔记创建（默认 Inbox、根目录、同名后缀）、非法标题、缺失父目录。
- revision 保存、旧 revision 拒绝、外部修改保留、stat 变化检测。
- 重命名/移动冲突不覆盖。
- 回收站复制校验、删除、恢复、同名恢复、原目录被删除后恢复、非法 trashId。
- 恢复草稿写入、读取、列表、删除、路径穿越拒绝、损坏草稿忽略。
- 中文标题/正文搜索、文件夹筛选、标题优先、文件变更后增量刷新、索引损坏重建。
- 1MB Markdown 读写、中文长路径（> 260 字符）。
- 文件写锁串行化、工作区哈希稳定性、元数据置顶/最近/重命名/删除。
- M1 回归：错误 DTO、脱敏、路径校验、原子写入、凭据、Git、配置。

### 3.2 前端测试覆盖

- `SerialSaveQueue`：只保留最新快照、串行顺序、失败停止、失败后重新排队、flush 等待。
- `note-session`：打开笔记、连续编辑串行保存与 revision 更新、冲突保留缓冲区并写恢复草稿、外部轮询冲突、载入恢复草稿、恢复草稿写回、600ms 自动保存。
- M1 回归：错误归一化、CodeMirror 状态与撤销深度。

### 3.3 E2E 覆盖（真实 Tauri 窗口）

1. 空目录/非空目录只读预览。
2. 设置工作区后 UI 加载笔记。
3. 中文全文搜索、结果高亮、点击打开。
4. 新建笔记、CodeMirror 输入、600ms 自动保存到真实 `.md` 文件、保存状态。
5. 外部程序修改触发冲突，磁盘内容未被覆盖；恢复草稿存在。
6. 载入磁盘版本后冲突解除。
7. `note_create`、`note_write`、旧 revision 拒绝、`note_rename`、`note_move`。
8. 1.8MB（1,080,000 字符）Markdown 通过 IPC 写入与读回。
9. 回收站 UI 列表与恢复。
10. 搜索索引重建。
11. 中文长路径新建笔记。

截图：`.screenshots/m2-main.png`、`m2-search.png`、`m2-conflict.png`、`m2-notes.png`。

## 4. 构建产物

- Release EXE：`src-tauri/target/release/quicknote.exe`
- NSIS 安装包：`src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe`
- 安装包大小：约 2.78 MiB

## 5. 已知限制

1. 搜索索引保存正文派生副本于 AppData；仅本机可读，可在设置中删除后自动重建。它不是笔记正文来源。
2. 文件夹仅支持浏览、展开/收起和筛选；新建/删除/重命名文件夹未在 M2 范围内。
3. 不支持拖放移动笔记；使用右键“移动到…”。
4. 外部修改检测依赖 3 秒轮询，不是文件系统实时监听。
5. 冲突解决为手动：载入磁盘版本或另存副本，不自动合并。
6. 恢复草稿只有“打开笔记时提示”和命令接口；没有独立的“恢复中心”列表 UI。
7. 未自动化原生目录选择器本身（E2E 通过 `workspace_set_root` 与 `workspace_inspect_root` 验证同一扫描/预览逻辑）。
8. 多窗口冲突在 Rust 层通过 revision 与工作区锁验证；M2 未创建第二个 WebView 窗口做 UI 级并发测试（M4 快速窗口时补）。
9. 单篇笔记上限 8MB；超过后拒绝打开与保存。
10. 搜索为简单子串匹配，不支持布尔表达式、正则或词干分析。
11. M3 的行内渲染、表格、图片、代码块 Widget 尚未接入；当前为 Markdown 源码编辑。

## 6. 主要新增/修改文件

新增后端：

- `src-tauri/src/filesystem/locks.rs`
- `src-tauri/src/services/meta.rs`
- `src-tauri/src/services/recovery.rs`
- `src-tauri/src/services/search.rs`
- `src-tauri/src/services/storage.rs`
- `src-tauri/src/services/trash.rs`

修改后端：

- `src-tauri/src/domain/dto.rs`
- `src-tauri/src/state.rs`
- `src-tauri/src/services/notes.rs`
- `src-tauri/src/services/workspace.rs`
- `src-tauri/src/commands/notes.rs`
- `src-tauri/src/commands/workspace.rs`
- `src-tauri/src/commands/search.rs`
- `src-tauri/src/lib.rs`

新增前端：

- `src/services/save-queue.ts`
- `src/services/recovery.service.ts`
- `src/stores/note-session.ts`
- `src/components/ui/BaseDialog.vue`
- `src/components/ui/PromptDialog.vue`
- `src/components/ui/ConfirmDialog.vue`
- `src/features/notes/FolderTreeItem.vue`
- `src/features/notes/WorkspacePreviewDialog.vue`

修改前端：

- `src/types/api.ts`
- `src/services/note.service.ts`
- `src/services/workspace.service.ts`
- `src/services/search.service.ts`
- `src/stores/workspace.ts`
- `src/features/notes/MainWindow.vue`
- `src/features/notes/NoteListPane.vue`
- `src/features/notes/SidebarNav.vue`
- `src/features/editor/EditorPane.vue`
- `src/features/settings/SettingsView.vue`
- `src/App.vue`
- `src/components/ui/AppIcon.vue`
- `src/styles/base.css`

测试与文档：

- `tests/unit/save-queue.test.ts`
- `tests/unit/note-session.test.ts`
- `tests/e2e/m2-flow.mjs`
- `tests/e2e/ipc-smoke.mjs`（未实现命令改为 `sync_execute`）
- `docs/IPC_CONTRACT.md`
- `docs/M2_REPORT.md`
- `.ai/PROJECT_STATE.md`、`.ai/TASKS.md`、`CHANGELOG.md`

## 7. M3 建议

1. 把 Phase 0.6 的行内渲染、表格、图片、代码块 Widget 接入正式 Editor Adapter，保持只修改最小 range。
2. 为编辑器增加源码/行内渲染切换，并确保切换不改变 Markdown 源码。
3. 图片粘贴与拖放写入工作区相对路径，资源协议继续做路径穿越校验。
4. 增加文件系统实时监听，替代 3 秒轮询（保留轮询作为兜底）。
5. 增加恢复中心 UI，列出所有恢复草稿。
6. 增加大目录/大量笔记的分页或虚拟列表。
7. 评估索引迁移到 SQLite FTS5 的收益，并以中文分词测试为前置条件。
8. 补充物理中文输入法人工回归与 1MB 文档编辑器性能回归。
