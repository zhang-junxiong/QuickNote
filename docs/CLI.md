# 在本机使用 QuickNote CLI

QuickNote 提供配套的 `quicknote-cli.exe`。主程序运行并且你在「工作区管理与备份 → 命令行授权」明确启用后，同一安装目录的命令行程序才能访问选定范围。默认关闭，每次授权限定当前工作区的一个目录及其子目录。选择根目录相当于允许读取整个普通笔记库。请优先选一个专用文件夹。

## 授权边界

- 默认只读。另行勾选“允许新建”才可以直接在授权目录新建文件。不会替换同名笔记，不提供删除、修改已有笔记、自动同步或调用模型的命令。
- 仅读取落盘的 Markdown。检索、列表和路径相对于授权目录，不读取配置、保险库、隐藏目录及恢复草稿。正在编辑的未保存内容请先在界面保存。
- 当前用户的本机进程都可能启动这份 CLI。授权约束 QuickNote 命令，不限制其他程序已有的文件系统权限，也不控制第三方 Agent 如何处理它读取的内容。
- 退出、切换工作区或撤销会使本轮授权失效。目录被替换或移动后请重新核对。会话编号用于防止误用旧授权，不是登录密码。
- 打开与受控新建均由运行中的桌面应用处理。数据通过本机命名管道传送，不开启网络端口。授权内容保存在内存中，不写入笔记库。

## PowerShell 7 示例

先在「工具 → 命令行授权」选目录并授予只读权限。打开程序所在文件夹，在 PowerShell 中运行下面的命令。普通操作返回 UTF-8 JSON，不会自动打开桌面应用。

```powershell
$cli = Join-Path (Get-Location) 'quicknote-cli.exe'
$status = & $cli status | ConvertFrom-Json
if (!$status.ok) { throw $status.error.message }
$status.data | Select-Object workspaceId, folder, allowCreate
$session = $status.data.session
```

确认工作区和范围后再运行检索。列表和搜索默认至多 20 项，可指定 1 至 100。查询按路径和正文匹配，第一个匹配行从 1 开始计数。摘录最多给出该行开头 240 个字符。扫描遇到异常、大文件、数量上限或超过 64 MiB 的本次读取预算时，`incomplete` 会标为 true。此时请缩小授权范围或查询条件。

```powershell
& $cli list --session $session
& $cli search '会议' --session $session --limit 10
& $cli read '周会/会议纪要.md' --session $session
```

要新建，先撤销上次的只读授权，重新选目录并明确勾选允许新建。重新获取会话编号后，正文从标准输入传入。标题只能是文件名，文件将放在选择的目录内。输入的行尾会保留。

```powershell
$status = & $cli status | ConvertFrom-Json
if (!$status.ok -or !$status.data.allowCreate) { throw '未授权新建' }
$session = $status.data.session
'# 周会整理' | & $cli capture '周会整理' --session $session --stdin
```

| 退出码 | 结果 |
|---|---|
| 0 | 成功。检查 `data`。新建返回相对路径和版本摘要。 |
| 2 | 参数或正文无效。新建正文限 256 KiB 非空 UTF-8。 |
| 3 | 连接不可用、未授权或繁忙。先核对主程序、安装目录和授权。 |
| 4 | 桌面端拒绝，读取 `error.code` 与 `error.message`。 |
| 5 | 无法确认结果。先检查目标文件，不要自动重试新建。 |

## 配套 Skill

[QuickNote Skill](../skills/quicknote/SKILL.md) 只使用上述命令。Codex 可将整个 `skills/quicknote` 文件夹放在个人技能目录内。保留已有的同名技能，更新前先检查差异。也可以把它交给兼容 SKILL.md 的 Agent。程序不修改 PATH，使用时请告诉 Agent 配套 CLI 的路径。

例如，先在 QuickNote 共享一个项目文件夹，再告诉 Codex “使用 $quicknote 查找本周的评审记录，列出尚未确认的事项并注明来源，暂时不要新建文件”。
