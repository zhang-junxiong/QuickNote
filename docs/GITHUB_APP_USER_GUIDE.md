# QuickNote GitHub App 用户指南

- 适用版本：QuickNote M5.2-B 及后续版本
- 授权方式：GitHub App Device Flow
- 重要：QuickNote 不需要 Client Secret、Private Key 或 Installation Token

## 1. 准备 GitHub App

QuickNote 使用一个 GitHub App（测试阶段为 `QuickNote-Test`）。App 需要：

1. 在 GitHub App 设置中启用 **Device Flow**。
2. 权限：
   - **Metadata: Read**
   - **Contents: Read & Write**
   - **Repository creation: Write**（需要软件内创建仓库时）
3. 安装到你的个人账号或组织，并选择需要同步的仓库。

> 安装与用户授权是两件事：只完成登录但没有安装 App 时，私有仓库不可见。

## 2. 配置 Client ID（公开标识）

Client ID 不是密码，可以随客户端分发。**不要**使用 Client Secret 或 Private Key。

### 开发/调试

```powershell
$env:GITHUB_APP_CLIENT_ID = "你的 GitHub App Client ID"
$env:GITHUB_APP_SLUG = "quicknote-test"   # 可选，默认 quicknote-test
npm run tauri dev
```

### 发布版构建

```powershell
$env:GITHUB_APP_CLIENT_ID = "你的 GitHub App Client ID"
$env:GITHUB_APP_SLUG = "quicknote-test"
npm run tauri build
```

### 发布版运行时

如果构建时没有注入 Client ID，可在启动 QuickNote 前设置环境变量：

```powershell
$env:GITHUB_APP_CLIENT_ID = "你的 GitHub App Client ID"
Start-Process "D:\Code\QuickNote\src-tauri\target\release\quicknote.exe"
```

未配置时，云端账户页会明确提示“GitHub Provider 未配置”，不会显示虚假登录。

## 3. 登录 GitHub

1. 打开 QuickNote → 侧栏「云端账户」。
2. 点击「添加 GitHub 账号」。
3. 弹窗显示 8 位授权码，例如 `WDJB-MJHT`。
4. 点击「复制授权码」，再点击「打开 GitHub」。
5. 在 GitHub 页面输入授权码并确认授权。
6. 回到 QuickNote，等待状态变为“已连接”。

Device Flow 不需要回调地址、Client Secret 或私钥。

## 4. 安装 GitHub App 并授权仓库

登录成功后：

- 如果已经安装 App 并选择了仓库：仓库列表会直接显示。
- 如果尚未安装：仓库区会提示安装。点击「安装并授权仓库」，在 GitHub 选择：
  - 个人账号或组织；
  - 全部仓库或仅选择目标私有仓库。
- 安装后回到 QuickNote，点击「刷新」重新读取仓库。

如果列表为空，依次检查：

1. App 是否已安装。
2. 安装时是否选择了目标仓库。
3. 组织是否允许该 App 访问。
4. 当前账号是否有仓库访问权限。

## 5. 选择已有仓库并绑定

1. 在「GitHub 仓库」中搜索/选择仓库。
2. 只读仓库会显示“只读”，不能绑定为双向同步仓库。
3. 点击「选择绑定」。
4. 确认分支（默认使用仓库的 `default_branch`，通常为 `main`）。
5. 点击「确认绑定」。

绑定后：

- 绑定信息写入 `%APPDATA%\QuickNote\cloud\bindings\<workspace-hash>.json`。
- 本地 Git 仓库会设置 `origin` 为 GitHub HTTPS 地址（若本地已初始化）。
- 不会把 Token 写入 `.git/config`。
- 一个笔记库只绑定一个远端仓库。

如果远端已有内容而本地尚未提交，QuickNote 会提示改用克隆方式，避免覆盖。

## 6. 创建私有仓库

1. 点击「创建私有仓库」。
2. 选择归属：
   - 个人账号；
   - 组织（需要组织创建权限与 App 安装）。
3. 填写仓库名称（字母、数字、`-`、`_`、`.`）。
4. 默认分支通常为 `main`，实际以 GitHub 返回为准。
5. 默认私有，不初始化 README。
6. 点击「创建私有仓库」。

创建成功后会自动刷新列表；如果绑定失败，远端仓库会保留，可重新选择绑定。

## 7. 同步

绑定完成后：

1. 打开「同步中心」。
2. 点击「同步预览」。
3. 确认后点击「初始化并同步」或「开始同步」。
4. 在确认条中点击「确认执行」。

Git 认证方式：

- 用户名：`x-access-token`
- 密码：GitHub App User Access Token
- Token 通过 M5 的 `http.extraHeader` 子进程环境变量注入，不进入 URL、argv 或日志。

## 8. Token 刷新与重新授权

- Access Token 默认 8 小时过期。
- QuickNote 在到期前 5 分钟自动刷新。
- 刷新会轮换 Access/Refresh Token；旧 Token 立即失效。
- 刷新失败或用户在 GitHub 撤销授权后：
  - 账号显示“需要重新授权”；
  - 同步返回 `CLOUD_AUTH_REQUIRED`；
  - 点击「添加 GitHub 账号」重新登录即可更新原账号，不会重复创建。

## 9. 多账号

- 同一 GitHub 平台可以登录多个账号。
- 重复登录同一账号会更新原账号，不重复添加。
- 每个账号有独立 UUID、Access/Refresh Token 与刷新锁。
- 一个工作区绑定固定账号；切换 UI 当前账号不会改变已有绑定。
- 退出账号前必须解绑其所有工作区；否则会提示先解绑或迁移。

## 10. 退出与撤销

### QuickNote 内退出

点击账号右侧「退出」。QuickNote 会：

- 检查是否有绑定；有绑定则拒绝退出；
- 删除 Windows Credential Manager 中的 Token；
- 删除账号元数据；
- 不删除本地笔记、`.git` 或远端仓库。

### GitHub 侧撤销

打开 <https://github.com/settings/applications>，找到 QuickNote-Test 并撤销授权。

Device Flow 桌面端没有 Client Secret，不能调用 GitHub 的“删除应用令牌”API；这是设计限制，不是故障。

## 11. 常见错误

| 错误码/现象 | 原因 | 处理 |
|---|---|---|
| `CLOUD_PROVIDER_NOT_CONFIGURED` | 未设置 Client ID | 设置 `GITHUB_APP_CLIENT_ID` 后重启 |
| `CLOUD_AUTH_REQUIRED` | Token 过期/撤销 | 重新登录 GitHub |
| `CLOUD_REPO_PERMISSION_DENIED` | 无仓库权限/未安装 App | 安装 App、选择仓库或检查账号权限 |
| `CLOUD_REPO_CREATE_FAILED` | 仓库名冲突/组织权限不足 | 更换名称或检查组织权限 |
| `CLOUD_RATE_LIMITED` | GitHub API 限流 | 稍后重试 |
| `CLOUD_NETWORK_ERROR` | 网络/代理问题 | 检查网络后重试 |
| 仓库列表为空 | 未安装或未选择仓库 | 点击安装并授权仓库 |
| 绑定失败 | 分支/URL/本地状态不兼容 | 查看预览警告；必要时先提交或改用克隆 |

## 12. 安全提醒

1. 不要把 Client Secret、Private Key、Access Token 发给任何人。
2. 不要把 Token 拼进 Git URL。
3. 截图时确保授权码/Token 不可见。
4. 不再使用某账号时，先在 QuickNote 解绑并退出，再到 GitHub 撤销授权。
5. QuickNote 不会在后台自动同步；每次同步都需要用户确认。
6. 测试请使用独立 GitHub App 与测试仓库，验证后撤销授权。
