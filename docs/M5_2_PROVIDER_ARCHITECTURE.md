# QuickNote M5.2 统一 Provider 架构

- 日期：2026-11-21
- 阶段：M5.2-A 架构设计（不实现代码）
- 目标：在不改变 M5 Git 同步引擎的前提下，为 Gitee/GitHub 的多账号、仓库列表、仓库创建与凭据管理提供统一抽象

## 1. 设计原则

1. **Git Sync Engine 不依赖 OAuth**：同步模块只接收 `GitAuth { username, token }`，不知道 Token 来自 PAT、OAuth 还是 Broker。
2. **Provider 隔离**：Gitee 与 GitHub 的授权、刷新、仓库 API 分别实现，不互相引用；上层只依赖 Trait。
3. **Secret 只在 Rust 与 Credential Manager**：前端只看到账号元数据、登录状态和 RepositoryInfo，不接触 Access/Refresh Token。
4. **一个笔记库一个远端绑定**：WorkspaceRemoteBinding 是唯一事实来源；多个笔记库可绑定不同账号/平台。
5. **失败不破坏本地**：授权失败、刷新失败、仓库创建失败都不影响本地笔记与已有 Git 绑定。
6. **PAT 永久兼容**：现有 M5 的 Gitee URL/用户名/Token 模式保留，作为独立 `mode = pat`。

## 2. 模块划分

```text
src-tauri/src/cloud/
├── mod.rs
├── provider/
│   ├── mod.rs              # ProviderId, ProviderCapabilities, ProviderRegistry
│   ├── account.rs          # AccountProvider trait
│   ├── repository.rs       # RepositoryProvider trait
│   └── git_credential.rs   # GitCredentialProvider trait
├── gitee/
│   ├── oauth.rs            # Gitee OAuth（Broker 模式）
│   ├── api.rs              # Gitee API v5
│   └── git.rs              # Gitee Git 凭据（OAuth 或 PAT）
├── github/
│   ├── device_flow.rs      # GitHub App Device Flow
│   ├── api.rs              # GitHub REST
│   └── git.rs              # x-access-token 凭据
├── account/
│   ├── service.rs          # AccountService
│   ├── model.rs            # CloudAccount, CloudCredential
│   └── state.rs            # 登录/刷新状态机
├── repository/
│   ├── service.rs          # RepositoryService
│   ├── model.rs            # RepositoryInfo, WorkspaceRemoteBinding
│   └── binding.rs          # 绑定与解绑
└── vault/
    ├── mod.rs              # CredentialVault trait
    └── windows.rs          # Windows Credential Manager 实现
```

M5 的 `git/sync.rs`、`commands/sync.rs` 不直接引用 `cloud::gitee` 或 `cloud::github`；只通过 `CredentialService` 获取 `GitAuth`。

## 3. 核心 Trait

### 3.1 通用类型

```rust
pub enum ProviderId {
    Gitee,
    GitHub,
}

pub struct ProviderCapabilities {
    pub authorization_code: bool,
    pub pkce: bool,
    pub device_flow: bool,
    pub broker_required: bool,
    pub refresh_token: bool,
    pub revoke_api: bool,
    pub create_personal_repo: bool,
    pub create_org_repo: bool,
    pub git_https_token: bool,
}

pub struct SecretString(String); // 不实现 Serialize/Debug 明文输出

pub struct GitCredential {
    pub username: String,
    pub secret: SecretString,
    pub expires_at: Option<DateTime<Utc>>,
}
```

`GitCredential` 在 Rust 内部转换为 M5 已有的 `GitAuth`；转换后立即从内存中尽可能短地持有明文。

### 3.2 AccountProvider

```rust
#[async_trait]
pub trait AccountProvider: Send + Sync {
    fn id(&self) -> ProviderId;
    fn capabilities(&self) -> ProviderCapabilities;

    /// 开始登录：返回浏览器 URL（授权码/ Broker）或设备码（Device Flow）。
    async fn begin_auth(&self, context: AuthContext) -> Result<AuthChallenge, CloudError>;

    /// 完成登录：校验 state/设备码，换取 Token，读取用户资料。
    async fn complete_auth(
        &self,
        context: AuthContext,
        response: AuthResponse,
    ) -> Result<AuthorizedAccount, CloudError>;

    /// 刷新 Access Token；返回新的 Access/Refresh Token 与过期时间。
    async fn refresh(&self, refresh_token: &SecretString) -> Result<TokenSet, CloudError>;

    /// 撤销授权（若 Provider 支持）。
    async fn revoke(&self, tokens: &TokenSet) -> Result<(), CloudError>;
}
```

输入/输出：

| 方法 | 输入 | 输出 | 主要错误 |
|---|---|---|---|
| `begin_auth` | `AuthContext { account_hint, requested_scopes }` | `AuthChallenge::Redirect { url, state }` / `DeviceCode { user_code, verification_uri, expires_in, interval }` / `BrokerRedirect { url, state }` | `ProviderUnavailable`、`Unsupported` |
| `complete_auth` | `AuthResponse::{Callback{code,state}, DevicePoll{device_code}, BrokerTicket{ticket,state}}` | `AuthorizedAccount { provider_user_id, login, display_name, tokens }` | `StateMismatch`、`AccessDenied`、`Expired`、`Network` |
| `refresh` | 旧 Refresh Token | `TokenSet { access, refresh, expires_at, scopes }` | `RefreshFailed`、`ReauthRequired` |
| `revoke` | `TokenSet` | `()` | `Unsupported`、`Network` |

### 3.3 RepositoryProvider

```rust
#[async_trait]
pub trait RepositoryProvider: Send + Sync {
    fn id(&self) -> ProviderId;

    async fn profile(&self, access: &SecretString) -> Result<ProviderProfile, CloudError>;

    async fn list_personal(
        &self,
        access: &SecretString,
        page: Page,
    ) -> Result<PageResult<RepositoryInfo>, CloudError>;

    async fn list_organizations(
        &self,
        access: &SecretString,
    ) -> Result<Vec<OrganizationInfo>, CloudError>;

    async fn list_org_repositories(
        &self,
        access: &SecretString,
        org: &str,
        page: Page,
    ) -> Result<PageResult<RepositoryInfo>, CloudError>;

    async fn get_repository(
        &self,
        access: &SecretString,
        owner: &str,
        repo: &str,
    ) -> Result<RepositoryInfo, CloudError>;

    async fn create_repository(
        &self,
        access: &SecretString,
        request: CreateRepositoryRequest,
    ) -> Result<RepositoryInfo, CloudError>;
}
```

`CreateRepositoryRequest`：

```rust
pub struct CreateRepositoryRequest {
    pub owner: RepositoryOwner, // User | Organization(String)
    pub name: String,
    pub description: Option<String>,
    pub private: bool,          // 固定 true（QuickNote 默认）
    pub default_branch: String, // 默认 "main"
    pub auto_init: bool,        // false：由 QuickNote 首次推送创建内容
}
```

约束：

- `name` 只允许字母、数字、`-`、`_`、`.`，长度按平台限制。
- `private` 固定为 `true`；如果 Provider 不支持私有仓库，返回 `Unsupported`。
- `default_branch` 默认 `main`；创建后以返回的 `default_branch` 为准。
- 组织仓库需要用户具备组织管理员/创建权限；不足返回 `RepoPermissionDenied`。

### 3.4 GitCredentialProvider

```rust
#[async_trait]
pub trait GitCredentialProvider: Send + Sync {
    fn id(&self) -> ProviderId;

    /// 返回供 Git HTTPS 使用的凭据。调用方必须已通过 AccountService 确保 Token 未过期。
    async fn git_credential(
        &self,
        account: &CloudAccount,
        repository: &RepositoryInfo,
        access: &SecretString,
    ) -> Result<GitCredential, CloudError>;
}
```

- Gitee：优先返回 `GitCredential { username: <login>, secret: <OAuth token 或 PAT> }`；如果 OAuth Token 实测不可用于 Git，则此 Provider 只返回 PAT 模式引用，或返回 `Unsupported` 并提示用户配置 PAT。
- GitHub：返回 `GitCredential { username: "x-access-token", secret: <user access token> }`。
- Token 不写入 Git URL；由 M5 `GitAuth` 通过子进程环境变量注入。

### 3.5 ProviderRegistry

```rust
pub struct ProviderRegistry {
    providers: HashMap<ProviderId, ProviderHandle>,
}

pub struct ProviderHandle {
    pub account: Arc<dyn AccountProvider>,
    pub repository: Arc<dyn RepositoryProvider>,
    pub git: Arc<dyn GitCredentialProvider>,
    pub capabilities: ProviderCapabilities,
}

impl ProviderRegistry {
    pub fn register(&mut self, handle: ProviderHandle);
    pub fn get(&self, id: ProviderId) -> Result<&ProviderHandle, CloudError>;
    pub fn list(&self) -> Vec<ProviderCapabilities>;
}
```

Registry 在启动时注册：

- `GiteeProvider`（Broker 模式；PAT 由 CredentialService 处理，不走 OAuth Provider）。
- `GitHubProvider`（Device Flow）。

## 4. 服务层

### 4.1 AccountService

职责：

1. 发起登录会话（内存保存 `state`、PKCE verifier、设备码、创建时间；TTL 10 分钟）。
2. 校验回调 `state`，拒绝重放与过期会话。
3. 调用 Provider 换取 Token、读取用户资料。
4. 以 `(provider, provider_user_id)` 去重，更新或创建 `CloudAccount`。
5. 将 Token 写入 CredentialVault，JSON 只保存元数据。
6. 提供 `ensure_access_token(account_id)`：过期前 5 分钟刷新，单飞（single-flight）。
7. 提供 `logout(account_id, revoke)`：删除 Vault 条目，必要时调用 Provider revoke，再删除账号元数据；不删除笔记与本地 Git 仓库。
8. 刷新失败时把账号标记为 `NeedsReauth`，不删除任何本地数据；同步命令收到 `CLOUD_REAUTH_REQUIRED` 并提示重新登录。

```rust
pub struct AccountService {
    registry: Arc<ProviderRegistry>,
    vault: Arc<dyn CredentialVault>,
    accounts: Arc<RwLock<AccountStore>>,
    refresh_locks: AccountLockRegistry,
}

impl AccountService {
    pub async fn begin_login(&self, provider: ProviderId) -> Result<AuthSession, CloudError>;
    pub async fn complete_login(
        &self,
        session_id: &str,
        response: AuthResponse,
    ) -> Result<CloudAccount, CloudError>;
    pub async fn ensure_access_token(&self, account_id: Uuid) -> Result<SecretString, CloudError>;
    pub async fn mark_needs_reauth(&self, account_id: Uuid, reason: &str);
    pub async fn logout(&self, account_id: Uuid, revoke: bool) -> Result<(), CloudError>;
}
```

单飞刷新：

```text
ensure_access_token(account):
  if token valid (> now + 5min): return token
  guard = refresh_locks.try_lock(account.id) or wait
  if another thread refreshed: re-read vault and return new token
  tokens = provider.refresh(vault.refresh_token)
  vault.put(refresh, tokens.refresh)   // 先写 Refresh
  vault.put(access, tokens.access)     // 再写 Access
  account.expires_at = tokens.expires_at
  account.status = Active
  persist account metadata
  return tokens.access
```

### 4.2 CredentialVault

```rust
pub trait CredentialVault: Send + Sync {
    fn put(&self, reference: &CredentialRef, secret: &SecretString) -> Result<(), VaultError>;
    fn get(&self, reference: &CredentialRef) -> Result<Option<SecretString>, VaultError>;
    fn delete(&self, reference: &CredentialRef) -> Result<(), VaultError>;
}

pub struct CredentialRef {
    pub service: &'static str, // "QuickNote.Cloud"
    pub account: String,       // "<uuid>:access" / "<uuid>:refresh"
}
```

- Windows Credential Manager 单条写入是原子操作；Access/Refresh 分两条写入，顺序固定为 Refresh 先、Access 后。
- 不在日志中打印 `CredentialRef.account` 以外的内容；Secret 永不 `Debug`/`Serialize`。
- 测试使用内存 Vault；禁止写入真实凭据。

### 4.3 RepositoryService

职责：

1. 列出账号可访问的个人/组织仓库。
2. 过滤掉无推送权限的仓库（若权限信息可用），但保留只读仓库并标注。
3. 获取仓库详情、默认分支、私有标记。
4. 创建私有仓库（个人/组织），默认 `main`。
5. 绑定/解绑工作区：
   - 一个工作区只能有一个 `WorkspaceRemoteBinding`。
   - 绑定前验证仓库可写、分支有效、远端为空或与本地兼容。
   - 绑定只写 AppData，不修改笔记内容。
6. 为同步命令解析 `GitAuth`：

```rust
pub async fn resolve_git_auth(
    &self,
    workspace: &WorkspaceRoot,
) -> Result<Option<GitAuth>, CloudError>;
```

- `mode = pat`：读取现有 Credential Manager `gitee:default`，行为与 M5 完全一致。
- `mode = oauth`：`AccountService::ensure_access_token` → `GitCredentialProvider::git_credential` → `GitAuth`。

### 4.4 与 M5 的接口边界

```text
commands/sync.rs
   └── CredentialService::resolve_git_auth(workspace)
         ├── PAT: 现有 services::sync::load_auth
         └── OAuth: AccountService + GitCredentialProvider
   └── git::sync::preview/execute(..., auth: Option<&GitAuth>)
```

M5 的 `SyncOptions`、`preview`、`execute`、`push`、冲突处理不需要修改；唯一的改动点是获取 `GitAuth` 的来源。

## 5. 登录流程

### 5.1 GitHub App Device Flow

```text
1. 用户点击“使用 GitHub 登录”
2. AccountService.begin_login(GitHub)
3. Provider POST https://github.com/login/device/code（client_id，scope=offline_access）
4. UI 显示 user_code、verification_uri、过期时间
5. 用户浏览器打开 https://github.com/login/device 输入 code
6. Provider 按 interval 轮询 /login/oauth/access_token
7. 成功：得到 access_token、refresh_token、expires_in
8. RepositoryProvider.profile → provider_user_id / login / avatar
9. Vault 写入 refresh/access；AccountStore 写入元数据
10. 若未安装 App：提示“安装到账号/组织”，打开安装页
11. RepositoryService 列出可访问仓库
```

轮询错误处理：

- `authorization_pending`：继续等待。
- `slow_down`：按返回的 interval 增加 5 秒。
- `expired_token`：重新开始 Device Flow。
- `access_denied`：用户取消，清理会话。
- `device_flow_disabled`：应用配置错误，提示管理员。

### 5.2 Gitee OAuth Broker

```text
1. 用户点击“使用 Gitee 登录”
2. 桌面端生成 state + PKCE verifier（如 Broker 支持），打开 Broker 授权页
3. Broker 使用自己的 Client ID 跳转 Gitee /oauth/authorize
4. 用户授权，Gitee 回调 Broker
5. Broker 校验 state，用 client_secret 换 Token
6. Broker 通过 TLS 返回一次性 ticket；桌面端用 ticket 换 Token
   （或 Broker 加密保存 Refresh Token，只返回短期 Access Token）
7. 桌面端写入 Vault，读取用户资料
8. Git 凭据：OAuth Token（待实测）或引导用户配置 PAT
```

Broker 的两种模式：

| 模式 | Broker 是否保存 Token | 优点 | 缺点 |
|---|---|---|---|
| 无状态 | 否，只做一次性交换 | 数据最少，泄露面小 | 每次刷新都要经过 Broker；Refresh Token 在桌面端 |
| 托管刷新 | 是，加密保存 Refresh Token | 桌面端不长期持有 Refresh Token | Broker 成为高价值目标；需要审计与加密 |

M5.2 建议先用**无状态 Broker**，桌面端保存 Refresh Token；如果后续需要“跨设备免登录”，再评估托管刷新。

## 6. 多账号与绑定

- 同一平台可有多个 `CloudAccount`，以 UUID 为主键，`provider_user_id` 唯一约束为 `(provider, provider_user_id)`。
- 账号切换只影响“新建绑定”和“当前选中的账号”，不改变已有绑定的账号。
- 每个工作区的同步始终使用其 `WorkspaceRemoteBinding.account_id`，与 UI 当前选中账号无关。
- 删除账号前必须检查是否有绑定：有绑定则要求先解绑或迁移，不自动删除绑定。
- 解绑只删除 AppData 绑定与 Vault 凭据，不删除本地 `.git` 与笔记。

## 7. 错误模型

```rust
pub enum CloudErrorCode {
    ProviderUnavailable,
    Unsupported,
    AuthCancelled,
    AuthStateMismatch,
    AuthDenied,
    AuthExpired,
    RefreshFailed,
    ReauthRequired,
    InsufficientScope,
    RepoNotFound,
    RepoPermissionDenied,
    RepoCreateFailed,
    RepoNotWritable,
    RateLimited,
    Network,
    BrokerError,
    VaultUnavailable,
    Internal,
}
```

映射到统一 `AppError`：

| CloudErrorCode | AppError ErrorCode | 用户提示 |
|---|---|---|
| AuthCancelled | `OPERATION_CANCELLED` | 已取消登录 |
| AuthStateMismatch | `CLOUD_AUTH_STATE_MISMATCH` | 授权状态校验失败，请重试 |
| RefreshFailed / ReauthRequired | `CLOUD_REAUTH_REQUIRED` | 登录已过期，请重新登录 |
| InsufficientScope | `CLOUD_INSUFFICIENT_SCOPE` | 授权权限不足，请重新授权 |
| RepoPermissionDenied | `CLOUD_REPO_PERMISSION_DENIED` | 没有该仓库的写入权限 |
| RepoCreateFailed | `CLOUD_REPO_CREATE_FAILED` | 创建仓库失败 |
| RateLimited | `CLOUD_RATE_LIMITED` | 请求过于频繁，请稍后重试 |
| Network | `CLOUD_NETWORK_ERROR` | 网络错误 |
| VaultUnavailable | `CREDENTIAL_STORE_UNAVAILABLE` | 无法访问 Windows 凭据管理器 |

## 8. UI 流程

1. 设置/同步中心新增“云端账户”区域：账号列表、登录、切换、退出。
2. 登录对话框：
   - GitHub：显示 `user_code`、复制按钮、打开浏览器按钮、倒计时。
   - Gitee：打开系统浏览器到 Broker 授权页；本地只显示“等待授权完成”。
3. 仓库选择：
   - 个人/组织分组；私有标记；默认分支；只读标记。
   - “创建私有仓库”对话框：名称、描述、归属（个人/组织）、默认分支 `main`。
4. 绑定：
   - 选择仓库 → 检查本地目录 → 初始化/克隆 → 写入绑定。
5. 同步中心显示当前绑定的账号、平台、仓库与凭据模式（OAuth/PAT）。

## 9. 测试策略

| 层级 | 内容 |
|---|---|
| 单元测试 | state/PKCE 生成与校验；Token 过期判断；单飞刷新；Vault 读写；绑定唯一性 |
| Provider 合约测试 | 用 Mock HTTP Server 模拟 Gitee/GitHub 响应：成功、401、403、404、429、5xx、慢响应 |
| 集成测试 | 临时本地 bare remote + 假 Git 凭据，验证同步引擎不依赖 Provider |
| 安全测试 | Token 不入日志/JSON/argv/URL；refresh 轮换崩溃窗口；state 重放；错误脱敏 |
| 真实沙箱测试 | 用户创建的测试 OAuth App/GitHub App + 测试仓库；验证后撤销 |
| E2E | 登录（可用 Mock Provider 注入）、仓库列表、创建仓库、绑定、同步预览/执行 |

## 10. 非目标

- 不在设计阶段实现任何 Provider 代码（M5.2-B/C1 已按计划实现 GitHub Provider）。
- 不改变 M5 的同步算法、冲突处理、删除传播与历史。
- 不引入后台自动同步。
- 不把 Token 返回前端。
- 不支持 SSH（继续 HTTPS）。
- 不实现企业版、GitLab、Bitbucket。

## 11. M5.2-B 实现状态（历史）

M5.2-B 只实现 GitHub，未引入 Gitee Provider。为避免为单一 Provider 提前增加抽象层，B 阶段采用如下映射：

| 设计模块 | 当前实现 | 说明 |
|---|---|---|
| `AccountProvider` | `cloud::github::GitHubClient` + `CloudService` | Device Flow、用户资料、Refresh |
| `RepositoryProvider` | `cloud::github::GitHubClient` | 安装、仓库列表/详情/创建 |
| `GitCredentialProvider` | `CloudService::resolve_sync_context` | 返回 `GitAuth { x-access-token, token }` |
| `ProviderRegistry` | `CloudService::provider_info` | 仅 GitHub；未引入动态注册表 |
| `AccountService` | `cloud::service::CloudService` | 登录会话、账号、刷新、删除 |
| `CredentialVault` | `cloud::vault::SecretVault` | Windows Credential Manager + 内存测试实现 |
| `RepositoryService` | `repository_dto` / `bind_workspace` / `resolve_sync_context` | 仓库映射、绑定、同步凭据 |

保持不变的关键边界：

- `git/sync.rs` 不引用 `cloud::*`；只接收 `SyncOptions` 与 `GitAuth`。
- `commands/sync.rs` 通过 `CloudService::resolve_sync_context` 获取凭据。
- Token 不出 Rust；Git 子进程认证仍走 M5 的 `http.extraHeader`。

**B 阶段已知架构差距（M5.2-C1 已关闭）：** 当时尚未建立独立 `AccountProvider` / `RepositoryProvider` Trait 与 `ProviderRegistry`。M5.2-C1 已补齐，见第 12 节。

迁移步骤、接口签名、兼容性与回滚方案见 `docs/M5_2_PROVIDER_MIGRATION_PLAN.md`。M5.2-B.2 只输出计划，未重构代码。

## 12. M5.2-C1 实现状态（已落地）

M5.2-C1 已按迁移计划步骤 1–3 完成，B 阶段的“已知架构差距”关闭：

| 设计模块 | C1 实现 |
|---|---|
| `AccountProvider` | `cloud::github_provider::GitHubProvider` |
| `RepositoryProvider` | 同一 `GitHubProvider` |
| `GitCredentialProvider` | `GitHubGitCredentialProvider`（`x-access-token`） |
| `ProviderRegistry` | `cloud::provider::ProviderRegistry`，当前只注册 GitHub |
| `AccountService` | `cloud::account_service::AccountService` |
| `CredentialVault` | `cloud::vault::SecretVault`（未改） |
| `CredentialService` | `cloud::credential_service::CredentialService`（绑定/PAT → `GitAuth`） |
| `RepositoryService` | `cloud::repository_service::RepositoryService` |
| Facade | `CloudService` 保留原方法签名，命令层与 DTO 不变 |

实现边界：

- `GitHubProvider` 复用 `GitHubClient`，Device Flow、刷新与仓库 API 没有重写。
- `AccountService` 持有账号、登录会话、Vault、刷新锁与 `needs_reauth`。
- `CredentialService` 无绑定时走 M5 Gitee PAT；`mode=oauth` 时通过 Registry 获取 Git 凭据并转换为 `GitAuth`。
- `RepositoryService` 负责仓库、绑定、`origin` 与远端探测；不执行同步算法。
- 未注册 Provider 返回 `CLOUD_UNSUPPORTED`；Gitee 未注册，未伪造登录。
- 账户旧值 `needsreauth` 读取时归一化为 `needs_reauth`；单条坏记录跳过，不清空列表；迁移原子写入并保留备份。

详细结果见 `docs/M5_2_PROVIDER_MIGRATION_RESULT.md`，实施与测试见 `docs/M5_2_C1_REPORT.md`。

仍需在 Gitee 阶段处理：

- `RepositoryService::validate_binding_remote` 仍只允许 `https://github.com/` 与调试本地远端，需要改为 Provider 规则。
- `AuthChallenge::Redirect` / `BrokerTicket` 已预留但未使用。
- Gitee OAuth、Broker、Gitee 仓库 API 与 Git 凭据均未实现。
