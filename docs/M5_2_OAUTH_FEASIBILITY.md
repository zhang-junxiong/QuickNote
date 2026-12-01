# QuickNote M5.2-A OAuth 可行性报告

- 日期：2026-11-21
- 阶段：M5.2-A 云端账户 OAuth 技术验证
- 范围：Gitee OAuth、GitHub App、仓库 API、Git HTTPS 认证、Client Secret 安全
- 约束：**未修改正式产品代码，未修改 M5 同步逻辑，未连接用户真实笔记仓库，未读取或索取任何真实 Token/密码**
- 结论状态说明：
  - **官方文档**：来自 Gitee/GitHub 官方文档。
  - **端点探测**：使用假凭据访问公开端点，仅证明端点可达与错误格式，不代表授权成功。
  - **待实测**：需要真实测试 OAuth App/GitHub App 与测试仓库才能确认。

## 1. 结论速答（验收十问）

| # | 问题 | 结论 | 证据等级 |
|---|---|---|---|
| 1 | Gitee OAuth 是否能安全用于 Windows 桌面应用？ | **不能把 Client Secret 放进 EXE**。Gitee 的授权码换 Token 需要 `client_secret`，官方文档未提供 PKCE/公共客户端方案；安全做法是使用由服务端持有 Secret 的 OAuth Broker，或让每个用户自建 OAuth 应用（体验差）。 | 官方文档 + 端点探测 |
| 2 | Gitee OAuth Access Token 能否用于 Git HTTPS？ | **待实测**。官方文档只明确 HTTPS 推拉使用账号 + 密码，开启 2FA 后必须用私人令牌替代密码；没有官方说明 OAuth Access Token 可直接作为 Git 密码。设计必须保留 PAT 混合模式。 | 待实测 |
| 3 | Gitee 是否需要 OAuth 辅助服务？ | **推荐必须**。桌面端无法安全保存 Secret；Broker 负责持有 Secret、换取/刷新 Token，并可选择不落盘 Token。 | 官方文档 + 现有客户端实践 |
| 4 | GitHub App Device Flow 是否适合 QuickNote？ | **适合**。GitHub 官方明确桌面应用/CLI 应使用 Device Flow；EXE 只需 Client ID，不需要 Client Secret。 | 官方文档 |
| 5 | GitHub Token 是否支持自动刷新？ | **支持**。默认 Access Token 8 小时，Refresh Token 6 个月；刷新会轮换并立即使旧 Access/Refresh Token 失效。Device Flow 生成的 Token 刷新时不需要 Client Secret。 | 官方文档 |
| 6 | GitHub App Token 能否用于 Git HTTPS？ | **可以**。授予 Contents 权限后，使用 `x-access-token:<token>` 作为用户名/密码进行 Clone/Fetch/Push。 | 官方文档 |
| 7 | 两个平台是否都支持软件内创建私有仓库？ | **GitHub 可以**（Repository creation 权限，`POST /user/repos`、`POST /orgs/{org}/repos`）；**Gitee 端点存在**（`POST /v5/user/repos`、`POST /v5/orgs/{org}/repos`），但个人/组织创建权限与默认分支参数**待实测**。 | GitHub 官方文档；Gitee API 生态 SDK + 待实测 |
| 8 | 多账号如何隔离凭据？ | 每个账号使用 UUID；Access/Refresh Token 分别存入 Windows Credential Manager 的独立条目；JSON 只保存账号元数据与 Credential Reference；刷新使用账号级互斥与原子更新。 | 设计结论 |
| 9 | 如何兼容现有 M5 PAT？ | 保留现有 Gitee URL/用户名/Token 配置与 `GitAuth` 注入链路；新增 `mode = "pat"` 的 WorkspaceRemoteBinding。OAuth 只是新增一种凭据来源，Git Sync Engine 不感知 Provider。 | 设计结论 |
| 10 | 最终推荐的架构是什么？ | **GitHub App Device Flow 直连 + Gitee OAuth Broker + PAT 兼容模式**；统一 Provider 接口；Token 只进 Credential Vault；Git Sync 继续消费 `GitAuth`。 | 设计结论 |

## 2. 验证方法

1. 阅读 Gitee 官方 OAuth 文档与 Gitee 帮助中心 HTTPS/2FA 文档。
2. 阅读 GitHub 官方 GitHub App 用户授权、Device Flow、Refresh Token、权限与 Git HTTPS 文档。
3. 对公开 OAuth 端点做假凭据探测：
   - Gitee `POST https://gitee.com/oauth/token`：返回 `401 invalid_client`（Doorkeeper），证明端点存在且要求有效客户端。
   - GitHub `POST https://github.com/login/device/code`：假 Client ID 返回 `404 Not Found`，证明端点存在且拒绝未知客户端。
4. 未创建真实 OAuth App/GitHub App，未执行真实授权，因此所有“授权成功、Token 可用于 Git”的结论均标注为待实测。

## 3. Gitee 验证

### 3.1 OAuth 授权码流程

官方文档给出的流程：

1. 浏览器/WebView 打开：
   `https://gitee.com/oauth/authorize?client_id={client_id}&redirect_uri={redirect_uri}&response_type=code&scope=user_info%20projects`
2. 用户登录并授权，Gitee 回调 `{redirect_uri}?code=...&state=...`。
3. 应用 `POST https://gitee.com/oauth/token`：
   - `grant_type=authorization_code`
   - `code`
   - `client_id`
   - `redirect_uri`
   - `client_secret`（官方建议放在 Body）
4. 返回 `access_token`、`token_type`、`expires_in`、`refresh_token`、`scope` 等。
5. Access Token 有效期约 1 天（示例 `expires_in: 86400`）；过期后用 `grant_type=refresh_token&refresh_token=...` 刷新。

关键事实：

| 项目 | 结论 | 证据 |
|---|---|---|
| state | 回调会携带 `state`，应用必须校验 | 官方文档示例 |
| PKCE | 官方 OAuth 文档未提供 `code_challenge`/`code_verifier` 参数 | 官方文档 |
| Client Secret | 换取 Token 必须提供 | 官方文档 |
| Access Token 有效期 | 约 86400 秒（1 天） | 官方文档 + 公开响应样例 |
| Refresh Token | 存在，但官方文档未给出固定有效期与是否轮换 | 官方文档未说明，**待实测** |
| 撤销授权 | 官方 OAuth 文档未列出公开 revoke 端点；可能只能由用户在 Gitee 设置中撤销 | **待实测** |
| 本地回调地址 | 是否允许 `http://127.0.0.1:<port>/callback` 取决于 OAuth 应用回调地址配置 | **待实测** |
| scope | `user_info projects pull_requests issues notes keys hook groups gists enterprises` | 官方文档 |

> 注意：Gitee 文档说明“如果之前已经授权过，需要跳过授权页时，scope 必须与上次授权一致”。这意味着 Scope 变更可能导致重新授权或行为不一致，Provider 应固定最小 Scope 集。

### 3.2 Gitee 仓库 API

Gitee API v5 设计参照 GitHub。以下端点由 Gitee API v5 生态 SDK（go-gitee、gitee-python-client 等）佐证存在；具体字段、权限与参数仍需以实测为准：

| 能力 | 方法与路径 | 说明 | 状态 |
|---|---|---|---|
| 用户资料 | `GET /api/v5/user` | 返回 `id`、`login`/`name` 等 | 端点存在；字段待实测 |
| 个人仓库列表 | `GET /api/v5/user/repos` | 分页、排序、类型参数 | 端点存在 |
| 组织仓库列表 | `GET /api/v5/orgs/{org}/repos` | 需要组织可见性与成员权限 | 端点存在；权限待实测 |
| 仓库详情 | `GET /api/v5/repos/{owner}/{repo}` | 含 `default_branch`、`private` 等 | 端点存在；字段待实测 |
| 创建个人仓库 | `POST /api/v5/user/repos` | `name`、`private=true`、`auto_init` 等 | 端点存在；参数/权限待实测 |
| 创建组织仓库 | `POST /api/v5/orgs/{org}/repos` | 需要组织管理员权限 | 端点存在；权限待实测 |
| 默认分支 | 仓库详情 `default_branch` | 创建时是否可指定需实测 | **待实测** |
| 读写权限 | 仓库详情可能含 `permission`（`admin`/`push`/`pull`） | 需要实测确认字段 | **待实测** |

Scope 建议：

- `user_info`：读取当前用户资料。
- `projects`：读取/创建仓库。
- `groups`：读取用户组织/组织仓库（如 API 需要）。
- 不申请 `issues`、`notes`、`keys`、`hook`、`gists`、`enterprises`，除非后续功能明确需要。

### 3.3 Gitee Git HTTPS 认证

官方帮助中心说明：

- Gitee 支持 HTTPS 与 SSH；HTTPS 每次 fetch/push 需要账号密码。
- 开启双因素认证后，HTTP 推拉不能使用登录密码，**必须使用私人令牌替代密码**。
- 社区与官方示例中，HTTPS 用户名是 Gitee 登录名，密码是私人令牌（PAT）。

**未知项：OAuth Access Token 是否与 PAT 等价可用于 Git HTTPS。** 目前没有官方文档明确说明。

因此设计上必须支持两种模式：

1. **OAuth 仅用于账户/仓库 API，Git 同步继续使用 PAT**（最稳妥）。
2. 若实测确认 OAuth Access Token 可作为 Git 密码，则可统一使用 OAuth Token，但仍保留 PAT 回退。

不允许把 Token 拼进 URL；继续复用 M5 的 `http.extraHeader` 环境变量注入方式。

### 3.4 Gitee Client Secret 安全方案比较

| 方案 | Secret 位置 | 桌面端安全性 | 用户体验 | 结论 |
|---|---|---|---|---|
| 把 Client Secret 编进 EXE | EXE | **不可接受**，可被提取 | 最好 | 禁止 |
| 每个用户自建 OAuth 应用并填写 Client ID/Secret | 用户输入/本地保存 | Secret 仍需本地保存，易泄露；普通用户无法完成 | 差 | 仅作为高级选项 |
| 本地回调 + 官方公共客户端（无 Secret） | 无 Secret | 需要 Gitee 支持 PKCE/公共客户端；官方文档未提供 | 好 | **待验证，当前不可依赖** |
| OAuth Broker（服务端持有 Secret） | 服务端 | 桌面端只保存短期 Token/Refresh Token；需信任 Broker | 好 | **推荐** |
| 继续使用 PAT | Credential Manager | 已有 M5 验证；无 OAuth Secret | 可接受 | **保留兼容** |

Broker 最小职责：

1. 接收桌面端生成的一次性 `state` 与 PKCE `code_challenge`（若 Broker 与桌面端之间使用 PKCE）。
2. 将用户引导到 Gitee 授权页（Broker 持有 Client ID/Secret）。
3. 接收 Gitee 回调，校验 `state`，用 `code` 换 Token。
4. 将 Access/Refresh Token 通过 TLS 返回桌面端，或在 Broker 侧加密保存并只返回短期票据。
5. 提供刷新接口；刷新时同样校验客户端身份。
6. 记录最少审计信息（时间、结果、账号 ID），不记录 Token、不记录笔记内容。

## 4. GitHub App 验证

### 4.1 授权方式

GitHub App 支持：

- **Web Application Flow**：浏览器回调 + `client_secret`；支持 PKCE（`code_challenge`/`S256`，官方“强烈建议”）。
- **Device Flow**：桌面/CLI 推荐；EXE 只需 Client ID；用户在浏览器输入 8 位 `user_code`；应用按 `interval` 轮询。
- **安装与授权分离**：用户可以先授权 App，但 App 只能访问已安装账号/仓库的资源。私有仓库访问需要安装 App。
- **用户访问令牌**：默认 8 小时过期；Refresh Token 6 个月；刷新会轮换，旧 Access/Refresh 立即失效。
- **Device Flow 的刷新**：官方明确刷新时 `client_secret` 可省略（“unless the user access token was generated using the device flow”）。
- **撤销**：用户可在 GitHub 设置中撤销授权；应用侧调用 `DELETE /applications/{client_id}/token` 需要 Basic `client_id:client_secret`。纯 Device Flow 桌面端没有 Secret，**不能自行调用该撤销接口**，只能引导用户到 GitHub 设置撤销。

### 4.2 最小权限

| 能力 | 权限 | 说明 |
|---|---|---|
| 读取仓库元数据/默认分支 | Metadata: Read | 所有 GitHub App 的基础权限 |
| Clone/Fetch/Push 文件 | Contents: Read & Write | Git HTTPS 所需 |
| 创建仓库 | Repository creation: Write | 官方说明：如果只为创建仓库，不需要 Administration 全部权限 |
| 读取组织信息 | Members: Read（仅在需要列出组织时） | 不是仓库内容权限 |
| 不需要 | Administration: Write、Workflows、Actions、Issues 等 | 除非后续功能明确需要 |

`POST /user/repos` 与 `POST /orgs/{org}/repos` 支持 GitHub App User Access Token + Repository creation（Write）。这一点已由 GitHub REST 文档确认。

### 4.3 GitHub 仓库 API

| 能力 | 方法与路径 | 权限/说明 |
|---|---|---|
| 用户资料 | `GET /user` | 用户访问令牌 |
| 用户可访问安装 | `GET /user/installations` | 列出 App 被安装的账号 |
| 安装内仓库 | `GET /user/installations/{installation_id}/repositories` | 私有仓库访问需要安装 |
| 个人仓库列表 | `GET /user/repos` | 受 App 权限与安装范围限制 |
| 组织仓库列表 | `GET /orgs/{org}/repos` | 需要组织安装与相应权限 |
| 仓库详情/默认分支 | `GET /repos/{owner}/{repo}` | `default_branch`、`private`、`permissions` |
| 创建个人私有仓库 | `POST /user/repos` | `name`、`private: true`；Repository creation（Write） |
| 创建组织私有仓库 | `POST /orgs/{org}/repos` | 需要组织安装与创建权限 |

默认分支：GitHub 新仓库通常使用账号的默认分支设置（默认 `main`）。Provider 应在创建后读取 `default_branch`，不要假设一定是 `main`。

### 4.4 GitHub Git HTTPS

GitHub 官方文档明确：

> 使用安装令牌或用户访问令牌进行 HTTP Git 访问时，需要 Contents 权限；将令牌作为 HTTP 密码，用户名为 `x-access-token`。

示例：

```
git clone https://x-access-token:<USER_ACCESS_TOKEN>@github.com/owner/repo.git
```

QuickNote 不会把 Token 放入 URL；仍通过 M5 的 `http.extraHeader` 环境变量注入：

```
Authorization: Basic base64("x-access-token:<token>")
```

Token 8 小时过期后，下一次 Fetch/Push 需要先用 Refresh Token 刷新；刷新失败则提示重新登录。

## 5. 实测记录

### 5.1 假凭据端点探测（2026-11-21）

| 请求 | 结果 | 说明 |
|---|---|---|
| `POST https://gitee.com/oauth/token`，假 `client_id`/`client_secret`/`code` | `401 Unauthorized`，`WWW-Authenticate: Bearer realm="Doorkeeper", error="invalid_client"` | 端点存在；要求有效客户端；不能证明真实授权成功 |
| `POST https://github.com/login/device/code`，假 `client_id` | `404 Not Found`，`{"error":"Not Found"}` | 端点存在；未知客户端被拒绝 |

### 5.2 未执行的验证

以下项目必须在 M5.2-B 之前用独立测试应用完成，当前为**待实测**：

1. Gitee OAuth 真实授权、Token 换取、Refresh、撤销。
2. Gitee OAuth Access Token 作为 Git HTTPS 密码的 Clone/Fetch/Push。
3. Gitee 本地回环回调地址是否被允许。
4. Gitee 个人/组织私有仓库创建、默认分支、权限字段。
5. GitHub App Device Flow 真实轮询、安装、私有仓库创建。
6. GitHub App User Token 的 Clone/Fetch/Push 与 Refresh 后继续可用。
7. GitHub App 在未安装/已安装状态下创建个人私有仓库的差异。

## 6. 需要用户完成的最小验证操作

不需要向开发方提供任何 Token。建议用户自行完成：

1. 在 Gitee 创建一个**独立测试 OAuth 应用**（仅用于验证），回调地址先填 `http://127.0.0.1:18231/callback`，记录 Client ID/Secret（不要发到聊天）。
2. 创建一个独立私有测试仓库 `quicknote-oauth-test`。
3. 在 GitHub 创建一个**独立测试 GitHub App**：
   - 启用 Device Flow；
   - 权限：Metadata Read、Contents Read & Write、Repository creation Write；
   - 记录 Client ID（不需要发送 Client Secret）。
4. 准备一个仅含假数据的测试笔记目录。
5. 按后续 M5.2-B 的验证脚本/界面完成授权与 Git 操作；验证结束后撤销测试应用授权并删除测试仓库。

> 如果用户不希望创建测试应用，可先只实现 GitHub Device Flow（无需 Secret），Gitee 继续使用 PAT，直到 Broker 就绪。

## 7. 风险与未决问题

| 编号 | 问题 | 影响 | 处理建议 |
|---|---|---|---|
| R-01 | Gitee OAuth Token 能否用于 Git HTTPS 未知 | 可能无法用 OAuth 统一 Git 凭据 | 先实测；否则 OAuth 只做 API，Git 用 PAT |
| R-02 | Gitee 需要 Broker 持有 Secret | 需要部署与运维服务 | 先设计 Broker 协议；可先发布 GitHub 直连 |
| R-03 | Gitee PKCE/公共客户端未文档化 | 无法做纯本地 OAuth | 不依赖；使用 Broker |
| R-04 | Gitee Refresh Token 有效期/轮换未知 | 长期离线后可能需要重新授权 | 实测；失败时引导重新登录 |
| R-05 | Gitee 撤销接口未知 | 用户可能只能去网页撤销 | 提供“打开 Gitee 授权管理”入口 |
| R-06 | GitHub App 安装与授权分离 | 用户授权后仍看不到私有仓库 | UI 引导安装 App；检测 installations |
| R-07 | GitHub Token 刷新轮换的崩溃窗口 | 刷新成功后本地未保存会导致下次刷新失败 | 先原子写 Refresh Token，再使用新 Access Token；失败提示重新登录 |
| R-08 | GitHub 撤销 API 需要 Secret | Device Flow 桌面端不能程序化撤销 | 引导用户到 GitHub 设置；或 Broker 代持 Secret |
| R-09 | 多账号 Token 混淆 | 可能向错误仓库推送 | Binding 固定 accountId + repositoryId；Git 命令前校验 |
| R-10 | 真实 OAuth 未实测 | 上述部分结论仅为文档推断 | M5.2-B 前完成最小验证 |

## 8. 推荐结论

1. **GitHub 优先**：GitHub App Device Flow 无 Secret、支持 Refresh、Token 可用于 Git HTTPS，适合作为第一个落地的云端账户 Provider。
2. **Gitee 采用 Broker**：桌面端不保存 Client Secret；Broker 负责授权码交换与刷新；OAuth Token 是否可用于 Git 需先实测，未确认前 Git 同步继续用 PAT。
3. **统一抽象、分步落地**：先实现 Provider 接口与 Credential Vault，再接 GitHub，再接 Gitee Broker，最后做多账号 UI 与仓库创建。
4. **M5 不变**：Git Sync Engine 继续接收 `GitAuth`，不引入 OAuth 依赖；PAT 模式永久保留。

## 9. 参考资料

- Gitee OAuth 官方文档：<https://gitee.com/api/v5/oauth_doc>
- Gitee HTTPS/SSH 推拉代码：<https://help.gitee.com/repository/base/通过https、ssh协议推拉代码/>
- Gitee 双因素认证（PAT 替代密码）：<https://help.gitee.com/account/two-factor-authentication>
- Gitee MCP Server Bearer 认证示例：<https://help.gitee.com/ai-productivity/mcp-server>
- GitHub App 用户访问令牌：<https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app>
- GitHub App Token 刷新：<https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens>
- GitHub App 权限：<https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app>
- GitHub App 代表用户认证：<https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-with-a-github-app-on-behalf-of-a-user>
- GitHub 创建仓库 REST：<https://docs.github.com/en/rest/repos/repos>
- GitHub 删除应用令牌：<https://docs.github.com/en/rest/apps/oauth-applications#delete-an-app-token>
