# QuickNote M5.2 云端账户安全设计

- 日期：2026-11-21
- 阶段：M5.2-A 设计（不实现代码）
- 适用范围：Gitee OAuth、GitHub App、多账号、仓库创建、Git HTTPS 凭据
- 前提：不修改 M5 同步逻辑；Token 仍只通过 Windows Credential Manager 与 Git 子进程环境变量流转

## 1. 安全目标

1. **EXE 中不存在 Client Secret**。
2. **普通配置、日志、Git 仓库、命令行参数中不存在 Token/Refresh Token**。
3. **前端永远不接触 Token 明文**。
4. **授权流程可防 CSRF/重放/回调劫持**。
5. **刷新轮换可恢复**：失败不破坏本地笔记，最坏情况要求重新登录。
6. **多账号凭据隔离**：一个账号的 Token 不会被用于另一个账号的仓库。

## 2. 威胁模型

| 威胁 | 场景 | 影响 | 主要缓解 |
|---|---|---|---|
| T-01 EXE 逆向 | 攻击者提取 Client Secret | 可冒充应用 | 不内置 Secret；Gitee 使用 Broker；GitHub 使用 Device Flow |
| T-02 日志泄露 | Token 出现在错误/诊断日志 | 账号被接管 | 只记录元数据；统一脱敏；禁止打印 Secret |
| T-03 进程参数泄露 | Token 进入 argv | 同机进程可读 | 不使用命令行传递 Token |
| T-04 进程环境泄露 | Git 子进程环境含认证头 | 同用户进程可读 | 仅在有 Git 操作时注入；用后即弃；M6 评估 credential helper |
| T-05 URL 泄露 | Token 拼进 Git URL/代理日志 | 长期泄露 | 禁止 URL 内嵌凭据；M5 已校验 |
| T-06 CSRF/State 伪造 | 攻击者诱导应用接受自己的授权码 | 绑定错误账号 | 高熵 state、一次性、TTL、绑定发起会话 |
| T-07 回调劫持 | 恶意本地程序抢占 loopback 端口 | 截获授权码 | 随机端口 + state + PKCE（GitHub）；Gitee 使用 Broker |
| T-08 授权码重放 | 授权码被重复使用 | Token 被换取 | 一次性 code；服务端校验；PKCE |
| T-09 Refresh Token 轮换竞态 | 两个线程同时刷新 | 一个成功、一个使 Refresh 失效 | 账号级单飞锁 + 原子写入 |
| T-10 刷新崩溃窗口 | 服务端已轮换，本地未保存 | 下次刷新失败 | 先写 Refresh 再写 Access；失败标记重新登录 |
| T-11 多账号混淆 | 用 A 账号 Token 推 B 仓库 | 越权/推送失败 | 绑定固定 accountId；同步前校验账号与仓库 |
| T-12 本地恶意软件 | 读取 Credential Manager | Token 泄露 | Windows 用户级保护；最小权限；短 Token；可撤销 |
| T-13 Broker 被攻破 | Broker 数据库泄露 | 大量账号风险 | 无状态 Broker 优先；加密存储；最小日志；审计 |
| T-14 网络中间人 | 拦截 OAuth/API 流量 | Token 泄露 | 全 HTTPS；证书校验；不忽略 TLS 错误 |
| T-15 测试污染 | 真实 Token 进入测试代码 | 仓库泄露 | 仅假 Token；测试应用独立；验证后撤销 |

## 3. Client Secret 处理

### 3.1 Gitee

Gitee 授权码换 Token 需要 `client_secret`，官方文档未提供 PKCE/公共客户端方案。因此：

- **禁止**把 Client Secret 编译进 EXE、写入配置文件、写入日志。
- **推荐** OAuth Broker：
  - Broker 服务端持有 Client ID/Secret。
  - 桌面端只拿到短期 ticket 或 Token。
  - Broker 校验 state 与来源，限制回调地址，限流。
- **备选** 用户自建 OAuth 应用（高级选项）：
  - Client Secret 仍存 Credential Manager，但用户体验差，不作为默认。
- **保底** 继续使用 PAT：M5 已验证，无需 OAuth Secret。

### 3.2 GitHub

- 使用 **GitHub App Device Flow**：EXE 只保存 Client ID（公开信息），不保存 Client Secret。
- 权限在 GitHub App 注册时固定，运行时不能通过 `scope` 扩大。
- Refresh Token 刷新时，Device Flow 生成的 Token **不需要** Client Secret。
- 程序化撤销需要 Client Secret，因此：
  - 桌面端不实现“撤销所有授权” API；
  - 提供“打开 GitHub 授权设置”链接，由用户自行撤销；
  - 若未来需要程序化撤销，必须走 Broker。

## 4. OAuth 流程安全

### 4.1 State

- 每次登录生成至少 32 字节随机 `state`，Base64URL 编码。
- `state` 与以下信息绑定：
  - 登录会话 ID；
  - Provider；
  - 创建的本地时间（TTL 10 分钟）；
  - 可选：PKCE verifier。
- 回调必须同时匹配 `state` 与会话 ID；不匹配立即拒绝并清理会话。
- `state` 一次性使用；成功或失败后都失效。
- 不使用可预测值（时间戳、账号 ID、递增数）。

### 4.2 PKCE

- GitHub App Web Flow：使用 `code_challenge`（S256）+ `code_verifier`。
- GitHub Device Flow：不需要 PKCE，但使用设备码 + 轮询间隔。
- Gitee：官方文档未提供 PKCE；不假设支持。
  - 桌面端与 Broker 之间可使用 PKCE（Broker 作为授权服务器）；
  - Broker 到 Gitee 之间仍使用 Client Secret。

### 4.3 回调与端口

- 本地回调仅监听 `127.0.0.1`，不监听 `0.0.0.0`。
- 端口随机（例如 18231–18331），只接受一次请求。
- 回调路径固定 `/oauth/callback`，校验 `Host`/`Origin`/`state`。
- 回调响应只包含“可以关闭此页面”，不包含 Token。
- 若平台不允许 `http://127.0.0.1` 回调，使用 Broker 中转，不在 EXE 中暴露 Secret。

### 4.4 授权码

- 授权码只使用一次；换 Token 后立即丢弃。
- 不在日志中记录授权码。
- 不在前端保存授权码。
- 换 Token 请求使用 `Content-Type: application/x-www-form-urlencoded`，Token 放在 POST Body。

## 5. Token 存储与使用

### 5.1 存储

- Windows Credential Manager：
  - Service `QuickNote.Cloud`
  - Account `<uuid>:access` / `<uuid>:refresh`
- `accounts.json` / `credentials.json` 只保存元数据与过期时间。
- 现有 `QuickNote.Gitee / gitee:default` 保留给 PAT。
- Secret 类型不实现 `Serialize`、不实现明文 `Debug`、不实现 `Display`。
- 测试使用内存 Vault；禁止写入真实凭据。

### 5.2 使用

- 只有 `CredentialService` 与 `AccountService` 可以读取 Token。
- 同步命令通过 `resolve_git_auth` 获取 `GitAuth`；`GitAuth` 只在 Rust 内存中存在。
- Git 子进程使用 `GIT_CONFIG_COUNT` / `http.extraHeader` 注入，Token 不进入 argv、URL、文件。
- 前端只接收 `configured` / `expiresAt` / `status`，不接收 Token。
- 日志与错误 DTO 统一脱敏，包括 `Authorization: Basic <base64>`。

### 5.3 刷新轮换

```text
1. 账号级互斥锁（try_lock 或等待）
2. 重新检查 Token 是否已被其他线程刷新
3. 调用 Provider refresh
4. 先写 Refresh Token 到 Vault
5. 再写 Access Token 到 Vault
6. 更新 credentials.json / accounts.json（expiresAt、lastUsedAt）
7. 释放锁
```

失败处理：

- `invalid_grant` / 401：标记 `needs_reauth`，删除无效 Token。
- 网络错误：保留旧 Token，返回可重试错误；不标记 `needs_reauth`（除非已确认失效）。
- Vault 写入失败：不继续使用新 Token，标记 `needs_reauth`，提示用户。
- 崩溃窗口：最坏情况是 Refresh Token 已轮换但本地未保存 → 下次刷新失败 → 重新登录；本地笔记不受影响。

### 5.4 撤销

- GitHub：引导用户打开 `https://github.com/settings/applications` 撤销；桌面端不调用需要 Secret 的 API。
- Gitee：引导用户打开 Gitee 授权管理；若 Broker 提供撤销接口，由 Broker 执行。
- 本地退出账号：
  - 删除 Vault 中的 access/refresh；
  - 账号标记 `revoked` 或删除元数据；
  - 保留绑定并阻止同步，提示重新登录或解绑。

## 6. Gitee OAuth Broker 安全设计

### 6.1 最小部署

```text
Desktop (QuickNote)
   │  1. 打开系统浏览器
   ▼
Broker (HTTPS)
   │  2. /oauth/gitee/start?state=...&client_challenge=...
   ▼
Gitee /oauth/authorize
   │  3. 用户授权
   ▼
Broker /oauth/gitee/callback?code=...&state=...
   │  4. 校验 state，使用 client_secret 换 Token
   ▼
Desktop（一次 ticket 或 Token）
```

### 6.2 Broker 数据

| 数据 | 是否保存 | 说明 |
|---|---|---|
| Gitee Client ID/Secret | 服务端配置/密钥管理 | 不进入 EXE、不进入日志 |
| 用户 Access Token | 无状态模式不保存 | 只转发一次 |
| 用户 Refresh Token | 无状态模式不保存 | 由桌面端 Vault 保存 |
| 用户 Gitee ID/login | 可选，最小化 | 仅用于审计/去重 |
| IP/User-Agent | 可选，短期 | 安全审计与限流 |
| 笔记内容 | 永不 | Broker 不接触笔记 |

### 6.3 Broker 接口（建议）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/oauth/gitee/start` | 生成 state，跳转 Gitee 授权页 |
| `GET` | `/oauth/gitee/callback` | 校验 state，换 Token，返回一次性 ticket |
| `POST` | `/oauth/gitee/exchange` | 桌面端用 ticket 换 Token（一次性、短 TTL） |
| `POST` | `/oauth/gitee/refresh` | 可选；无状态模式不需要 |
| `POST` | `/oauth/gitee/revoke` | 可选；由 Broker 撤销 |

安全要求：

- 全站 HTTPS，HSTS。
- state 与 PKCE（桌面端↔Broker）绑定；ticket 一次性、TTL ≤ 60 秒。
- 限流与防重放；不记录 Authorization/Token/Code。
- 错误信息不包含 Token 或 Gitee 原始响应中的敏感字段。
- 部署方需提供隐私说明与数据保留策略。

### 6.4 是否需要服务端

- **需要**，除非每个用户自建 OAuth 应用并自行保存 Secret（不推荐）。
- 无状态 Broker 也需要服务端，但数据面最小；托管刷新模式则需要加密数据库与更高安全等级。

## 7. GitHub Device Flow 安全

1. `POST /login/device/code` 只带 `client_id` 与 `offline_access`，不带 Secret。
2. UI 显示 `user_code` 与 `verification_uri`；用户在自己的浏览器完成授权。
3. 轮询遵守 `interval`；收到 `slow_down` 后增加间隔。
4. 成功后立即保存 Refresh/Token；不把 `device_code` 写入日志。
5. 未安装 App 时，API 只能访问公开资源；引导用户安装到个人/组织。
6. Token 过期前 5 分钟刷新；刷新失败提示重新登录。
7. 撤销：打开 GitHub 设置页；本地删除 Vault 条目。

## 8. 多账号隔离

- `WorkspaceRemoteBinding.accountId` 是同步使用账号的唯一来源。
- `resolve_git_auth(workspace)` 只读取绑定账号；UI 当前选中账号不影响已有绑定。
- 刷新锁按账号 UUID 隔离。
- 删除账号前检查绑定，避免悬挂引用。
- 日志只记录账号 UUID 后 6 位，避免完整账号信息。
- 仓库操作前校验 `repository.owner/name` 与绑定的 `fullName` 一致，防止用错 Token 推错仓库。

## 9. 日志与错误

允许记录：

- 时间、Provider、账号 UUID 后 6 位；
- 操作类型（登录开始/成功/失败、刷新、仓库列表、创建仓库、绑定）；
- 结果、错误码、HTTP 状态码、重试次数；
- Token 过期时间（不含 Token）。

禁止记录：

- Access/Refresh Token、Authorization Header、Client Secret；
- OAuth code、device_code、ticket；
- 笔记正文、文件内容、Git 提交内容；
- 完整邮箱、手机号等隐私资料。

统一脱敏：

- `token`、`password`、`secret`、`authorization`、`refresh_token`、`client_secret`；
- `Authorization: Bearer ...`；
- `Authorization: Basic <base64>`；
- `ghu_`、`ghr_`、`gho_`、`gitee_` 前缀 Token。

## 10. 测试安全

1. 只使用假 Token（如 `fake-token-m5_2-e2e`）。
2. OAuth/GitHub App 使用独立测试应用与测试仓库。
3. 测试结束后撤销授权、删除测试应用、删除测试仓库。
4. 不把真实 Token 写入测试代码、快照、日志、截图。
5. 端点探测使用假 Client ID/Code，不产生真实授权。
6. 本地 bare remote 继续用于 Git 同步回归。

## 11. 残余风险

| 风险 | 等级 | 说明 | 建议 |
|---|---|---|---|
| 同用户进程读取 Git 子进程环境 | 低-中 | 环境变量注入的固有限制 | M6 评估 credential helper |
| Gitee Broker 信任 | 中 | Broker 可接触 Token | 无状态优先、审计、最小日志 |
| Gitee OAuth Token 能否用于 Git 未验证 | 中 | 影响统一凭据方案 | 先实测；失败则 PAT 混合 |
| GitHub App 安装/授权分离 | 低 | 用户可能授权后看不到私有仓库 | UI 引导安装并检测 |
| 刷新崩溃窗口 | 低 | 极端情况下需重新登录 | 先写 Refresh；错误提示 |
| 本地恶意软件 | 中 | 可读取 Credential Manager | 系统级防护、短 Token、可撤销 |
| Token 轮换后旧 Token 失效 | 低 | 多设备同时刷新可能竞争 | 账号级单飞锁；同一账号避免并发刷新 |

## 12. 安全验收清单

- [ ] EXE 中无 Client Secret / 私钥 / 真实 Token。
- [ ] `accounts.json`、`credentials.json`、绑定文件中无 Token。
- [ ] 日志与错误 DTO 中无 Token、Code、device_code。
- [ ] Git 命令 argv 中无 Token。
- [ ] Git URL 中无 Token。
- [ ] state 高熵、一次性、TTL 校验。
- [ ] GitHub Web Flow 使用 PKCE（如使用 Web Flow）。
- [ ] Refresh 单飞与“先 Refresh 后 Access”写入顺序。
- [ ] 账号删除/解绑不影响笔记与 `.git`。
- [ ] 多账号绑定不混用 Token。
- [ ] 撤销授权后同步提示重新登录，不删除本地数据。
- [ ] 测试仅使用假 Token 与测试应用。

## 13. M5.2-B 实现状态

| 控制 | 实现 | 验证 |
|---|---|---|
| Device Flow（无 Secret） | `cloud::github::start_device_flow` / `poll_device_flow` | Mock E2E 13/13 |
| Client ID 配置 | 运行时 `GITHUB_APP_CLIENT_ID` 或构建时注入 | 页面未配置提示 |
| Token 存储 | `QuickNote.Cloud / <uuid>:access`、`:refresh` | 单元测试：JSON 不含 Token |
| Token 不返回前端 | `CloudAccountDto` 只含元数据 | 前端类型与 E2E |
| Token 不写日志 | 日志统一脱敏；GitHub 请求只记录状态 | E2E 断言日志不含假 Token |
| Git HTTPS | `x-access-token` + `GitAuth` + M5 `http.extraHeader` | Mock E2E + 真实 GitHub Clone/Fetch/Push 通过（B.1） |
| Refresh 轮换 | 先 Refresh 后 Access；账号级 single-flight | 单元测试：并发刷新只产生一个新 Token |
| 网络失败 | 保留旧 Token，返回可重试错误 | 单元测试：旧 Refresh 保留、状态 active |
| invalid_grant | 标记 `needs_reauth` | 单元测试 |
| Vault 写入失败 | 标记 `needs_reauth`，不使用未保存 Token | 单元测试 |
| 多账号隔离 | UUID + 独立 Vault 条目 + 刷新锁 | 单元测试两账号 + 重复登录 |
| 账号删除保护 | 有绑定时返回 `CLOUD_ACCOUNT_HAS_BINDINGS` | 单元测试 |
| 程序化撤销 | 未实现（需要 Client Secret） | 引导 GitHub 设置 |
| Private Key | 未使用 | Device Flow 不需要 |
| Installation Token | 未使用 | 当前用 User Access Token |

**未验证：** 自然 8 小时过期、撤销授权、第二个真实 GitHub 账号隔离、组织仓库创建、只读仓库/403。M5.2-B.1 已真实验证 Device Flow、API、个人私有仓库创建、Git Clone/Fetch/Push、Token 轮换与 App 内同步。
