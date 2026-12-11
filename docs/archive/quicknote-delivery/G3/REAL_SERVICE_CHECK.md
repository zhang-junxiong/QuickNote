# G3 OpenAI 真实服务验收

A0-01、A6-01 需要在用户明确授权后进行真实请求。开发阶段使用合成样本和本地替身验证协议、权限、预算和错误路径。2026 年 11 月 23 日的授权运行记录和使用的隔离配置见 [真实服务证据](EVIDENCE/real-service/README.md)。 [G3 验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)

## 准备

1. 用独立 Windows 测试用户或虚拟机运行受审版本。QuickNote 的全局 OpenAI Key 属于该 Windows 用户。独立 AppData 负责文件隔离，凭据隔离依靠独立 Windows 用户。
2. 单独获得两次请求的授权，并在专用 OpenAI 项目确认模型权限和额度。烟测一次请求 Embeddings，一次请求 Responses。应用将合成库单次、当日和当月预算均设为 **50,000 美元微单位（0.05 USD）**。本机预算与 OpenAI 账户计量各自独立。
3. 核对受审源码和实际运行的 Windows 调试程序。该脚本使用程序的真实 HTTPS 端点，启动外壳和脚本外壳中都应清除模拟端点变量。 [Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) · [Embeddings](https://developers.openai.com/api/reference/resources/embeddings/methods/create) · [端点数据控制](https://developers.openai.com/api/docs/guides/your-data)

在受审仓库目录，从 PowerShell 启动隔离实例。

```powershell
$quickNoteG3Root = Join-Path ([System.IO.Path]::GetTempPath()) ('quicknote-g3-real-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path "$quickNoteG3Root\appdata","$quickNoteG3Root\fixtures\bootstrap","$quickNoteG3Root\webview" | Out-Null
$env:QUICKNOTE_G3_REAL_ROOT = $quickNoteG3Root
$env:QUICKNOTE_CONFIG_DIR = "$quickNoteG3Root\appdata"
$env:WEBVIEW2_USER_DATA_FOLDER = "$quickNoteG3Root\webview"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9279 --remote-debugging-address=127.0.0.1'
Remove-Item Env:QUICKNOTE_TEST_OPENAI_BASE -ErrorAction SilentlyContinue
$quickNoteG3Root
npm.cmd run tauri dev -- --no-watch
```

在 QuickNote 设置中登记隔离目录下的 `fixtures\bootstrap`。使用该测试用户在 QuickNote 的 AI 设置输入专用 Key。Key 只由用户经界面交给 Windows Credential Manager。命令行、环境变量、日志、截图和交接包使用无凭据内容。

## 执行

保持隔离应用在运行，并在第二个 PowerShell 终端定位到同一受审仓库。将第一条路径替换为上一步打印的目录。

```powershell
$env:QUICKNOTE_G3_REAL_ROOT = '此处填写隔离根的绝对路径'
$env:QUICKNOTE_CONFIG_DIR = "$env:QUICKNOTE_G3_REAL_ROOT\appdata"
$env:WEBVIEW2_USER_DATA_FOLDER = "$env:QUICKNOTE_G3_REAL_ROOT\webview"
$env:QUICKNOTE_CDP_URL = 'http://127.0.0.1:9279'
Remove-Item Env:QUICKNOTE_TEST_OPENAI_BASE -ErrorAction SilentlyContinue
$env:QUICKNOTE_G3_REAL_AUTHORIZED = '1'
node tests/e2e/g3-openai-smoke.mjs
Remove-Item Env:QUICKNOTE_G3_REAL_AUTHORIZED
```

脚本锁定这次授权的隔离目录，创建独立的合成笔记库，只发送一份观察记录。它先建立单片段 Embedding，再生成整理预览，核对真实用量已经结算且原文保持一致。最后丢弃预览并关闭合成库的 AI。输出仅包含固定端点、固定模型、计量微单位和状态。授权标记保留。失败后先核对隔离 AppData 下 `.quicknote/ai/<工作区分区>/usage.json` 的账本和 OpenAI 项目用量，再决定是否授权新的隔离轮次。

## 记录与边界

- 为 A0-01 记录受审提交、时间及其时区、测试环境、两条 `PASS` 用量行和最后一条 `DISABLED` 行。遇到失败记录脱敏错误码和未知用量。Responses 使用 `gpt-5.4-mini-2026-03-17`，请求固定 `store: false`。Embeddings 使用 `text-embedding-3-small`，只输入合成片段。保留控制由服务政策和账户设置共同决定。 [生成模型](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [向量模型](https://developers.openai.com/api/docs/models/text-embedding-3-small)
- 为 A6-01 确认合成库停止 AI 后，仍可使用普通笔记、基础 Wiki 的创建和既有 Wiki 的编辑、ZIP 备份恢复、以及本地 Git 同步入口。可使用同一合成库，或对照已归档的同源码 Windows 本地回归。应用故障路径使用本地替身覆盖。
- 完成后由测试用户从隔离应用关闭调试会话，并按专用 OpenAI 项目与测试用户生命周期处理 Key。烟测仅查询凭据配置状态。

[真实服务烟测脚本](../../../../tests/e2e/g3-openai-smoke.mjs)
