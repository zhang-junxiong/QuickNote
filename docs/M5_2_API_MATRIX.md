# QuickNote M5.2 Gitee / GitHub API 矩阵

- 日期：2026-11-21
- 用途：Provider 实现的对照表；实现前必须完成标记为 ❓ 的实测项
- 图例：
  - ✅ 官方文档明确
  - ⚠️ 官方文档间接/生态 SDK 佐证，字段或行为需复核
  - ❓ 待实测（当前不能作为实现依据）
  - — 不适用/不提供

## 1. OAuth 与 Token

| 能力 | Gitee | GitHub App | 证据/备注 |
|---|---|---|---|
| 授权码流程 | ✅ `https://gitee.com/oauth/authorize` | ✅ `https://github.com/login/oauth/authorize` | 官方文档 |
| state | ✅ 回调携带 | ✅ 官方强烈建议 | 必须校验 |
| PKCE | ❓ 官方 OAuth 文档未提供 `code_challenge` | ✅ `code_challenge` + `S256` | GitHub 官方文档；Gitee 需实测 |
| Device Flow | — 官方未提供 | ✅ `https://github.com/login/device/code` | GitHub 桌面/CLI 推荐 |
| Client Secret | ✅ 换 Token 必须 | ✅ Web Flow 需要；Device Flow 不需要 | Gitee 需 Broker |
| Access Token 有效期 | ✅ 约 86400 秒（1 天） | ✅ 默认 8 小时（28800 秒） | 官方文档 |
| Refresh Token | ✅ 存在 | ✅ 存在 | 官方文档 |
| Refresh Token 有效期 | ❓ 官方未说明 | ✅ 6 个月（15897600 秒） | GitHub 官方文档 |
| 刷新是否轮换 | ❓ 待实测 | ✅ 旧 Access/Refresh 立即失效 | GitHub 官方文档 |
| Device Flow 刷新是否需要 Secret | — | ✅ 不需要 | GitHub 官方文档 |
| 程序化撤销 | ❓ 未文档化 | ⚠️ API 需要 Client Secret；Device Flow 桌面端不可用 | GitHub REST 文档 |
| 用户侧撤销入口 | ✅ Gitee 授权管理（网页） | ✅ GitHub Settings → Applications | 引导用户操作 |
| Token 前缀 | ❓ | ✅ Access `ghu_` / Refresh `ghr_` | GitHub 官方文档 |

## 2. 权限与 Scope

| 能力 | Gitee Scope | GitHub App 权限 | 备注 |
|---|---|---|---|
| 读取用户资料 | `user_info` | 用户访问令牌 + App 权限 | GitHub 无需 Scope |
| 读取仓库 | `projects` | Metadata: Read + Contents: Read | 私有仓库需安装 App |
| 写入仓库（Git Push） | `projects` | Contents: Read & Write | GitHub Git HTTPS |
| 创建个人私有仓库 | `projects`（推测） | Repository creation: Write | Gitee ❓ |
| 创建组织私有仓库 | `projects` + 组织权限（推测） | Repository creation: Write + 组织安装 | Gitee ❓ |
| 列出组织 | `groups`（推测） | Members: Read（如需要） | Gitee ❓ |
| 其他 | 不申请 issues/notes/keys/hook/gists/enterprises | 不申请 Administration/Workflows/Actions | 最小权限 |

> GitHub App 的 `scope` 只支持 `offline_access`，不控制权限；权限在 App 注册时设置。

## 3. 用户与仓库 API

| 能力 | Gitee API v5 | GitHub REST | 状态 |
|---|---|---|---|
| 当前用户资料 | `GET /user` | `GET /user` | Gitee ⚠️；GitHub ✅ |
| 用户可访问安装 | — | `GET /user/installations` | GitHub ✅ |
| 安装内仓库 | — | `GET /user/installations/{installation_id}/repositories` | GitHub ✅ |
| 个人仓库列表 | `GET /user/repos` | `GET /user/repos` | Gitee ⚠️；GitHub ✅ |
| 组织列表 | `GET /user/orgs`（推测） | `GET /user/orgs` | Gitee ❓；GitHub ✅ |
| 组织仓库列表 | `GET /orgs/{org}/repos` | `GET /orgs/{org}/repos` | Gitee ⚠️；GitHub ✅ |
| 仓库详情 | `GET /repos/{owner}/{repo}` | `GET /repos/{owner}/{repo}` | Gitee ⚠️；GitHub ✅ |
| 默认分支 | 详情 `default_branch` | 详情 `default_branch` | Gitee ⚠️；GitHub ✅ |
| 私有标记 | 详情 `private` | 详情 `private` | Gitee ⚠️；GitHub ✅ |
| 权限字段 | 详情 `permission`（`admin`/`push`/`pull`）❓ | 详情 `permissions`（`admin`/`push`/`pull`） | Gitee ❓；GitHub ✅ |
| 创建个人私有仓库 | `POST /user/repos` | `POST /user/repos` | Gitee ⚠️；GitHub ✅ |
| 创建组织私有仓库 | `POST /orgs/{org}/repos` | `POST /orgs/{org}/repos` | Gitee ⚠️；GitHub ✅ |
| 创建时指定默认分支 | ❓ | ❓（创建后读取 `default_branch`） | 统一创建后读取 |
| 分页 | `page` / `per_page` | `page` / `per_page` | 两者均支持 |
| 速率限制 | ❓ | ✅ 有明确文档与响应头 | Gitee 需实测 |

## 4. Git HTTPS

| 项目 | Gitee | GitHub App | 证据 |
|---|---|---|---|
| 协议 | HTTPS | HTTPS | 官方文档 |
| 用户名 | Gitee 登录名（PAT 模式） | `x-access-token` | Gitee 官方帮助；GitHub 官方文档 |
| 密码 | PAT（已确认）；OAuth Token ❓ | User Access Token | Gitee OAuth Token 待实测 |
| 所需权限 | `projects`（PAT） | Contents: Read & Write | 官方文档 |
| Token 过期后 | PAT 长期有效（用户撤销前） | 8 小时后需刷新 | GitHub 官方文档 |
| 刷新后是否继续可用 | — | ✅ 新 Token 继续可用 | 官方文档 |
| 是否支持 Token 放 URL | 技术可行但禁止 | 技术可行但禁止 | QuickNote 安全策略 |
| QuickNote 注入方式 | `http.extraHeader` 环境变量 | 同左 | 复用 M5 |

## 5. 示例请求（占位符，不含真实凭据）

### 5.1 Gitee 授权 URL

```text
https://gitee.com/oauth/authorize?client_id=CLIENT_ID&redirect_uri=https%3A%2F%2Fbroker.example.com%2Foauth%2Fgitee%2Fcallback&response_type=code&scope=user_info%20projects&state=RANDOM_STATE
```

### 5.2 Gitee 换取 Token

```http
POST https://gitee.com/oauth/token
Content-Type: application/x-www-form-urlencoded
User-Agent: QuickNote/0.1

grant_type=authorization_code
&code=AUTH_CODE
&client_id=CLIENT_ID
&redirect_uri=https%3A%2F%2Fbroker.example.com%2Foauth%2Fgitee%2Fcallback
&client_secret=CLIENT_SECRET
```

### 5.3 Gitee 刷新 Token

```http
POST https://gitee.com/oauth/token
Content-Type: application/x-www-form-urlencoded
User-Agent: QuickNote/0.1

grant_type=refresh_token&refresh_token=REFRESH_TOKEN
```

### 5.4 Gitee 创建个人私有仓库

```http
POST https://gitee.com/api/v5/user/repos
Authorization: Bearer ACCESS_TOKEN
Content-Type: application/json

{
  "name": "quicknote-notes",
  "description": "QuickNote notes",
  "private": true,
  "auto_init": false,
  "default_branch": "main"
}
```

> `Authorization: Bearer` 对 OAuth Token 的支持、`default_branch` 参数、返回字段均需实测；如 Bearer 不支持，才退回 `access_token` 查询参数，并确保不记录 URL。

### 5.5 GitHub Device Flow 开始

```http
POST https://github.com/login/device/code
Accept: application/json

client_id=CLIENT_ID&scope=offline_access
```

响应：

```json
{
  "device_code": "...",
  "user_code": "WDJB-MJHT",
  "verification_uri": "https://github.com/login/device",
  "expires_in": 900,
  "interval": 5
}
```

### 5.6 GitHub Device Flow 轮询

```http
POST https://github.com/login/oauth/access_token
Accept: application/json

client_id=CLIENT_ID
&device_code=DEVICE_CODE
&grant_type=urn:ietf:params:oauth:grant-type:device_code
```

成功响应：

```json
{
  "access_token": "ghu_...",
  "expires_in": 28800,
  "refresh_token": "ghr_...",
  "refresh_token_expires_in": 15897600,
  "token_type": "bearer",
  "scope": ""
}
```

### 5.7 GitHub 刷新 Token

```http
POST https://github.com/login/oauth/access_token
Accept: application/json

client_id=CLIENT_ID
&grant_type=refresh_token
&refresh_token=REFRESH_TOKEN
```

> Device Flow 生成的 Token 刷新时不需要 `client_secret`；Web Flow 生成的需要。

### 5.8 GitHub 创建个人私有仓库

```http
POST https://api.github.com/user/repos
Accept: application/vnd.github+json
Authorization: Bearer USER_ACCESS_TOKEN
X-GitHub-Api-Version: 2026-03-10
Content-Type: application/json

{
  "name": "quicknote-notes",
  "description": "QuickNote notes",
  "private": true,
  "auto_init": false
}
```

### 5.9 GitHub 创建组织私有仓库

```http
POST https://api.github.com/orgs/ORG/repos
Accept: application/vnd.github+json
Authorization: Bearer USER_ACCESS_TOKEN
X-GitHub-Api-Version: 2026-03-10
Content-Type: application/json

{
  "name": "quicknote-notes",
  "private": true,
  "auto_init": false
}
```

### 5.10 GitHub Git HTTPS

```text
git clone https://x-access-token:USER_ACCESS_TOKEN@github.com/owner/repo.git
```

QuickNote 实际实现使用环境变量注入，不把 Token 放入 URL：

```text
GIT_CONFIG_COUNT=1
GIT_CONFIG_KEY_0=http.extraHeader
GIT_CONFIG_VALUE_0=Authorization: Basic base64("x-access-token:USER_ACCESS_TOKEN")
```

## 6. 错误码与常见响应

| HTTP/状态 | 可能原因 | 处理 |
|---|---|---|
| 400 | 参数错误/授权码已用 | 重新发起授权 |
| 401 | Token 无效/过期/已撤销 | 刷新；失败则重新登录 |
| 403 | 权限不足/组织限制/限流 | 提示权限或稍后重试 |
| 404 | 仓库不存在/无访问权限/未知客户端 | 区分仓库与客户端；不泄露是否存在 |
| 409 | 仓库名冲突 | 提示更换名称 |
| 422 | 创建仓库参数无效 | 显示字段校验错误 |
| 429 | 限流 | 读取 `Retry-After`，退避 |
| 5xx | 平台故障 | 可重试；保留本地数据 |

## 7. 待实测清单（实现前必须完成）

1. Gitee OAuth 真实授权、Token 换取、Refresh、撤销。
2. Gitee OAuth Access Token 作为 Git HTTPS 密码的 Clone/Fetch/Push。
3. Gitee 本地回环回调是否被允许。
4. Gitee `POST /user/repos`、`POST /orgs/{org}/repos` 的参数、默认分支与权限。
5. Gitee 仓库详情中的 `permission` 字段与组织仓库可见性。
6. Gitee API 是否接受 `Authorization: Bearer <OAuth Token>`。
7. GitHub App Device Flow 真实轮询、安装、私有仓库创建。
8. GitHub App User Token 的 Clone/Fetch/Push、Refresh 后继续可用。
9. GitHub App 在未安装/已安装状态下创建个人私有仓库的差异。
10. GitHub 组织仓库创建所需的组织安装与权限。

## 8. 参考资料

- Gitee OAuth：<https://gitee.com/api/v5/oauth_doc>
- Gitee HTTPS/SSH：<https://help.gitee.com/repository/base/通过https、ssh协议推拉代码/>
- Gitee 2FA/PAT：<https://help.gitee.com/account/two-factor-authentication>
- Gitee API v5（Swagger UI）：<https://gitee.com/api/v5/swagger>
- GitHub App 用户 Token：<https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app>
- GitHub App Token 刷新：<https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens>
- GitHub App 权限：<https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app>
- GitHub App 代表用户：<https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-with-a-github-app-on-behalf-of-a-user>
- GitHub 仓库 REST：<https://docs.github.com/en/rest/repos/repos>
- GitHub 删除应用令牌：<https://docs.github.com/en/rest/apps/oauth-applications#delete-an-app-token>
