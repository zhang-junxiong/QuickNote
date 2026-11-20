# QuickNote 数据模型与文件约定

## 1. 核心原则

**Markdown 文件是笔记正文的唯一权威来源。**

SQLite（如果使用）只保存可重建的索引和 UI 辅助状态。不能出现“数据库有笔记、磁盘没有 Markdown 文件”的唯一副本情况。

## 2. 用户选择的笔记库目录

示例：

```text
D:\MyNotes\
├── Inbox\
│   ├── 快速记录 2026-11-20 13-45-00.md
│   └── 会议纪要.md
├── Notes\
│   ├── Work\
│   └── Life\
├── assets\
│   ├── images\
│   └── attachments\
├── .quicknote\
│   └── （仅放可重建且允许同步的轻量元数据；默认不存密钥）
└── README.md
```

应用配置、日志、缓存、恢复草稿和 Token 不放进笔记库。

## 3. 应用数据目录

建议使用 Windows AppData：

```text
%APPDATA%\QuickNote\
├── config.json
├── logs\quicknote.log
├── workspaces\<hash>\meta.json（置顶、最近打开）
├── recovery\<hash>\          （恢复草稿）
├── trash\<hash>\             （回收站）
├── index\<hash>.json         （可重建搜索索引）
└── sync\
    ├── <hash>-history.json   （最近 50 条同步记录）
    ├── <hash>-resolutions.json（待执行的冲突解决方案）
    └── backups\<hash>\<timestamp>\（冲突解决前备份）
```

具体路径由 Tauri path API 获取，不硬编码用户名目录。

## 4. 文件命名

M2 起实际规则（与 `services/notes.rs` 一致）：

- 普通新建：默认写入 `Inbox/<用户标题>.md`；用户可指定父文件夹。
- 快速记录：默认写入 `Inbox/快速记录 YYYY-MM-DD HH-mm-ss.md`；时间戳精确到秒，使用 `-` 代替 Windows 非法冒号。
- 标题省略 `.md` 扩展名；标题最长 80 个字符。
- 标题中的 `<>:"/\|?*` 与控制字符、Windows 保留名（`CON`、`NUL` 等）直接拒绝，不做替换。
- 同名文件自动追加 `-2`、`-3`……绝不覆盖已有文件。
- 文件名不是笔记正文的唯一标题来源；用户重命名时校验扩展名与路径。

## 5. Markdown 内容

建议纯 Markdown，不强制 YAML frontmatter。若使用 frontmatter，必须可选且符合常见 Markdown 工具兼容性。

建议不把内部应用状态写进正文。可考虑以标准 frontmatter 保存创建/修改时间，但必须评估 Typora 和其他编辑器兼容性，并在用户设置中说明。

## 6. 图片资源

- 默认 `assets/images/`。
- 统一规则：Markdown 中始终写入**相对当前笔记所在目录**的路径，例如 `../assets/images/image-<uuid>.png`；快速窗口与主窗口共用 `useEditorAssets`，不写绝对路径。
- 编辑器通过 `http://qnasset.localhost/?note=<笔记相对路径>&src=<图片引用>` 加载图片；Rust 以笔记所在目录为基准解析，canonicalize 后必须位于工作区根目录内。
- 允许工作区内 `../assets/...`；拒绝绝对路径、协议 URL、反斜杠、越界 `..` 与越界符号链接。
- 资源文件名唯一。
- 导入/粘贴时验证扩展名和 MIME。
- 禁止路径穿越。
- 删除 Markdown 时不要立即删除可能被其他 Markdown 引用的图片。
- 可提供“检查未引用附件”工具，但清理必须由用户确认。

## 7. 回收站

可采用笔记库内的隐藏目录或 AppData 管理，但必须考虑跨设备删除传播。

推荐策略：
- 用户删除文件时，将其移动到 AppData recovery/trash 或笔记库专用 trash 目录。
- 为跨设备同步，Git 工作区中应体现删除提交。
- 远端历史仍可恢复已提交的删除。
- 本地回收站副本不应自动提交到远端，除非明确设计。
- 永久清理需要用户确认。

## 8. 搜索索引

M2 实现为 `%APPDATA%\QuickNote\index\<workspace-hash>.json` 派生索引；SQLite/FTS5 仍为后续候选。

可存储：
- 相对路径
- 标题
- 正文纯文本索引
- 修改时间
- 文件大小
- 内容 hash
- 收藏/置顶状态
- 最近打开时间

不得存储：
- 唯一正文副本
- Token
- 密码
- Gitee 私有凭据

索引必须可从 Markdown 文件重建。

## 8.1 Gitee 同步元数据

- 配置：`config.json` 只保存 `giteeRemoteUrl`、`giteeUsername`、`giteeBranch`、`deviceName`、`lastSyncAt`。
- Token：Windows Credential Manager（service `QuickNote.Gitee`，account `gitee:default`），不写入任何文件。
- 同步历史：`sync/<workspace-hash>-history.json`，记录时间、设备、结果、新增/修改/删除/拉取/推送数量；不含笔记正文。
- 冲突解决方案：`sync/<workspace-hash>-resolutions.json`，路径 → `local` / `remote` / `both` / `merged`；成功同步后删除。
- 冲突备份：`sync/backups/<workspace-hash>/<timestamp>/<原相对路径>`；仅在保留远端、另存副本或保存合并内容前生成。
- 以上数据均位于 AppData，不进入笔记仓库，也不会被同步到 Gitee。

## 9. 文件变更与并发

每次写入应携带：
- 文件相对路径
- 当前内容
- expected revision/hash
- 新 revision/hash

若磁盘 hash 与 expected hash 不一致，拒绝覆盖并返回外部修改冲突。

自动保存：
1. 写入临时文件。
2. flush/sync。
3. 原子替换目标文件。
4. 更新内存 revision。
5. 通知索引更新。

如果原子替换不可用，必须采用安全降级方案并测试。

## 10. 目录更换

更换笔记根目录前：
- 保存所有编辑会话。
- 检查 Git 未提交修改。
- 扫描目标目录。
- 显示将切换到的路径。
- 不自动复制、移动或覆盖文件。
- 只有用户明确选择迁移时才执行复制，且先验证副本。
