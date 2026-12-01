# QuickNote Gitee / Git 双向同步技术规范

## 1. 目标

以 Gitee 私有仓库作为远端 Git 仓库，实现用户手动触发的本地与远端双向同步。

QuickNote 不要求用户理解 Git。UI 用“同步”“上传”“获取更新”等用户语言表达，底层使用 Git。

## 2. 基本原则

1. 本地文件永远优先保留。
2. 同步失败不删除本地内容。
3. 禁止强制推送。
4. 禁止 `reset --hard`。
5. 不自动丢弃未跟踪文件。
6. 冲突时不自动选择本地或远端。
7. 每次同步前预览变化。
8. 同一仓库 Git 写操作串行执行。
9. Token 通过 Windows Credential Manager 或安全凭据存储管理。
10. Git 命令不得通过 Shell 字符串拼接用户输入。

## 3. 远端配置

保存：
- remote URL
- 默认分支
- 凭据引用 ID（非 Token 明文）
- 最近同步时间
- 仓库标识

Token 不写入 `config.json`、日志、命令行参数、仓库文件或崩溃报告。

推荐使用 Git credential helper 或通过安全 askpass/凭据接口注入。避免把 Token 放在命令参数中，因为命令行参数可能被进程查看。

**M5 实现：** Token 由 Rust 从 Windows Credential Manager 读取，经子进程环境变量 `GIT_CONFIG_COUNT=1`、`GIT_CONFIG_KEY_0=http.extraHeader`、`GIT_CONFIG_VALUE_0=Authorization: Basic ...` 注入 Git。Token 不进入 argv、配置文件、日志、仓库或前端返回值。发布版默认只允许 Gitee HTTPS；调试构建或显式设置 `QUICKNOTE_ALLOW_LOCAL_REMOTE=1` 时允许本地绝对路径/file:// 远端，仅用于 bare remote 自动化测试。

## 4. 首次连接流程

### 在第二台电脑接入已有笔记

把空文件夹登记为工作区，绑定第一台电脑所用的远端仓库和分支。在「云同步」预览远端文件，再选择「首次拉取」并确认。当前目录可以只包含 QuickNote 生成的共享身份文件。首次拉取使用确认过的远端提交，保留本地工作区注册和绑定，无需额外上传。完成后两台设备均可手动预览并双向同步。

确认前本地新增文件或远端分支更新时，需重新预览。已包含用户文件、子目录或独立 Git 历史的目录继续使用原有保护规则。

### 克隆已有仓库
1. 用户选择目标本地目录。
2. 检查目标目录为空或仅含允许的初始化内容。
3. 远端连通性检查。
4. 展示远端仓库和默认分支信息。
5. 克隆到安全临时目录或目标目录。
6. 验证克隆成功。
7. 原子切换/确认工作区。
8. 不得覆盖用户已有目录。

### 将已有本地笔记库连接远端
1. 检查本地目录。
2. 若目录含非 Git 文件，先扫描并预览。
3. 用户确认初始化 Git。
4. 创建本地初始提交。
5. 设置远端。
6. Fetch 远端。
7. 若远端为空，可推送初始提交。
8. 若远端已有提交，必须先比较历史并给出合并计划。
9. 不允许用强制推送覆盖远端。

## 5. 同步流程

### 每台电脑选择同步目录

「云同步 → 本机同步范围」默认同步全部目录。首次拉取前可读取远端目录，再在本机选择要检出的子目录。设置按本机工作区保存，后续设备仍可使用同一远端分支和自己的目录选择。

选定目录模式始终保留工作区标记、Git 规则文件和 `assets/images/` 共享图片。普通根目录笔记只在全部目录模式下检出。选择变化后需要重新预览。存在可能受影响的本机改动时会停止切换或同步。

本机使用 Git 稀疏检出，远端分支保留完整历史，取消选择不会产生云端删除。仓库权限和 Git 历史对象仍以整个仓库为边界。文件 ZIP 备份包含本机已检出的文件。带 Git 历史的 ZIP 备份需先切回全部目录。

推荐流程：

1. 获取仓库互斥锁。
2. 确保所有编辑会话 flush。
3. 检查未保存草稿。
4. `git status --porcelain=v2` 检查工作区。
5. 校验仓库内没有敏感文件或应用临时文件将被提交。
6. 对本地变化生成同步预览。
7. 远端 Fetch。
8. 读取本地 HEAD、远端 tracking ref 和 merge-base。
9. 判断状态：
   - 本地无变化、远端无变化：无需同步。
   - 仅本地领先：可提交并推送。
   - 仅远端领先：可安全快进更新。
   - 双方分叉但无冲突：创建安全合并提交。
   - 存在冲突：停止，进入冲突处理。
10. 用户确认同步预览。
11. 本地变更提交（提交信息可包含设备名和时间，不包含笔记正文）。
12. 整合远端变更。
13. Push（普通 push，不 force）。
14. 再次 Fetch/检查远端状态。
15. 确认本地和远端一致。
16. 记录同步结果并释放锁。

实现时需避免在确认前对工作区执行不可逆改写。可先使用临时 worktree/临时 index 或安全备份策略完成预演；具体方案需在技术设计中说明并测试。

## 6. 状态矩阵

| 本地状态 | 远端状态 | 行为 |
|---|---|---|
| 无变更 | 无变更 | 显示已同步 |
| 有本地提交 | 远端无新提交 | 普通 Push |
| 无本地提交 | 远端有新提交 | 安全 Fast-forward |
| 本地和远端有不同提交，无文件冲突 | 可合并 | 合并后 Push |
| 同一文件双方修改且无法自动合并 | 冲突 | 停止自动同步 |
| Token 无效 | 任意 | 停止并提示重新授权 |
| 网络中断 | 任意 | 保留本地，标记失败 |
| 远端权限不足 | 任意 | 保留本地，提示权限 |
| 仓库状态异常/存在未完成合并 | 任意 | 不继续写操作，提示恢复 |

**M5 实现补充：**
- 同一路径双方修改、远端删除 vs 本地修改、本地删除 vs 远端修改、双方新增同一路径都视为冲突，停止自动同步。
- 双方无共同历史（unrelated histories）不自动合并，要求改用克隆方式或人工处理。
- 仅远端领先使用 `merge --ff-only`；双方分叉使用普通 merge，不产生无意义的合并提交。
- 已确认冲突解决方案后才允许使用 `merge -X ours`；该选择由用户在冲突中心明确确认。
- 推送被拒绝（non-fast-forward）时返回 `GIT_MERGE_CONFLICT`，不重试、不 force，要求重新预览。

## 7. 冲突处理

冲突 UI 展示：
- 文件路径
- 本地版本内容
- 远端版本内容
- 基础版本（如可用）
- 差异视图

用户可选择：
- 手动编辑合并结果
- 将本地版本另存为新文件
- 将远端版本另存为新文件
- 明确选择一方（需二次确认）

解决前必须备份双方版本。不能直接在原文件上盲目覆盖。

对于二进制附件冲突：
- 不做文本合并。
- 保留双方文件，使用唯一文件名另存。
- 由用户确认引用关系。

## 8. 删除传播

- 删除在 Git 中是文件删除变更。
- 只有用户明确删除并确认后才进入待同步删除。
- 同步预览必须列出删除文件。
- 远端删除不能静默删除本地存在且有未提交修改的文件。
- 删除后仍可通过 Git 历史恢复。
- 本地回收站和 Git 历史职责分开。

## 9. 提交策略

- 一次用户发起的同步最多生成合理数量的提交。
- 提交信息可采用 `QuickNote sync: <device> <timestamp>`。
- 不在提交信息中放笔记内容。
- 设备名可由用户配置。
- 不为每次键入生成提交。
- 只提交允许同步的文件。
- 使用 `.gitignore` 排除日志、缓存、恢复草稿、临时文件、应用本地索引、凭据。

## 10. Git 命令执行安全

- 使用 `Command` 参数数组。
- 固定工作目录为当前仓库。
- 设置合理超时。
- 对 stdout/stderr 做长度限制。
- 不把 Token 写入命令行参数。
- 不允许用户输入作为任意 Git 子命令。
- 只允许白名单 Git 操作。
- 不执行任意 hook 脚本；需要评估仓库 hooks 风险。
- 对远端 URL 做协议校验，支持 HTTPS/SSH 的策略需明确。
- 禁止 URL 中内嵌 Token。

## 11. 同步前预览数据结构（建议）

```ts
type SyncChangeKind = "added" | "modified" | "deleted" | "renamed" | "conflict";

interface SyncChange {
  path: string;
  kind: SyncChangeKind;
  direction: "local-to-remote" | "remote-to-local" | "both";
  isBinary: boolean;
  oldPath?: string;
}

interface SyncPreview {
  localChanges: SyncChange[];
  remoteChanges: SyncChange[];
  conflicts: SyncChange[];
  canAutoSync: boolean;
  warnings: string[];
}
```

以上为接口建议，实际类型由前后端契约统一定义。

## 12. 同步验收

必须覆盖：
- 首次克隆。
- 本地新增上传。
- 本地修改上传。
- 本地删除传播。
- 远端新增拉取。
- 远端修改拉取。
- 远端删除处理。
- 两端修改不同文件。
- 两端修改同一文件。
- 同名图片冲突。
- 网络中断。
- Token 失效。
- 权限不足。
- 用户在同步过程中关闭窗口。
- 同步期间重复点击。
- 仓库存在未完成 merge/rebase。
- 未跟踪文件和忽略文件处理。

所有失败场景必须保证原始笔记内容仍可恢复。

## 13. M5 实现记录

- 后端：`src-tauri/src/git/sync.rs`、`git/auth.rs`、`services/sync.rs`、`commands/sync.rs`。
- 前端：`src/features/sync/SyncCenter.vue`、`services/git.service.ts`、`services/sync.service.ts`。
- 预览：`git fetch --prune origin` 后比较 `HEAD`、`origin/<branch>` 与 `merge-base`；解析 `git status --porcelain=v2 -z` 与 `git diff --name-status -z -M`。
- 同步提交：`QuickNote sync: <device> YYYY-MM-DD HH:mm:ss`；不含正文。
- 允许同步：工作区全部文件，除 `.quicknote/`、`.git/`、`*.tmp`、`*.log`、`.env`、`*.key`、`*.pem`、`*.pfx`、`*.p12`、`id_rsa*` 等应用/敏感文件。
- 初始化：非 Git 工作区首次同步时 `git init -b <branch>`，补充 `.gitignore` 与本地 Git 身份（仅在用户未配置时）。
- 历史：`%APPDATA%\QuickNote\sync\<workspace-hash>-history.json`，最多 50 条。
- 冲突解决方案：`%APPDATA%\QuickNote\sync\<workspace-hash>-resolutions.json`；成功同步后清除。
- 冲突备份：`%APPDATA%\QuickNote\sync\backups\<workspace-hash>\<timestamp>\`。
- 取消：`sync_cancel` 设置取消标志，在提交/合并/推送等安全阶段检查；已开始的 Git 命令由超时控制。
- 并发：`RepoLockRegistry` 非阻塞获取；重复点击返回 `GIT_REPOSITORY_BUSY`。
- 同步前保存：主窗口 flush 后调用 `system_flush_quick_window`，快速窗口回报 `system_sync_flush_ready`。
- 自动化测试：Rust 使用临时本地 bare remote 覆盖初始化、克隆、增删改、双向合并、冲突、二进制、未跟踪/敏感文件、未完成 merge、无共同历史、取消与网络失败；真实 Tauri E2E 覆盖配置、Token 存储、预览、执行、冲突中心、删除、克隆、快速窗口 flush 与历史。
- Windows：所有 Git 子进程使用 `CREATE_NO_WINDOW` 创建标志，避免发布版（GUI 子系统、无控制台）下 Git for Windows 偶发 `0xC000013A`（`STATUS_CONTROL_C_EXIT`）导致同步随机失败。
- M5.1 仓库边界：仅当 `git rev-parse --show-toplevel` 与工作区根目录一致时才视为笔记仓库；笔记目录嵌套在其他仓库中时独立初始化，绝不操作父仓库。
- 首次同步预览：远端已有提交时，只有尚未初始化的空目录（允许 QuickNote 共享身份文件）可确认首次拉取。本地仓库已初始化但无提交时仍提示改用克隆。首次扫描超过 5000 个文件时明确提示预览截断。
- M5.1 脱敏：日志与错误 DTO 覆盖 `Authorization: Basic <base64>`。
