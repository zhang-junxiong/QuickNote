# QuickNote M5.2 Provider 迁移计划

- 日期：2026-11-21
- 阶段：M5.2-B.2 架构整理
- 目标：在**不重写已通过的 GitHub 功能**的前提下，为 M5.2-C Gitee Provider 建立统一接口
- 原则：先定接口与迁移步骤，不在 B.2 大规模改代码；每个步骤必须可回归、可回滚

## 1. 当前实现边界

```text
commands/cloud.rs
  └── CloudService
        ├── GitHubClient          Device Flow、Token 刷新、用户、安装、仓库 API
        ├── CloudStore            accounts.json、credentials.json、bindings
        ├── SecretVault           Windows Credential Manager
        ├── 登录会话 HashMap       device_code、interval、过期时间
        ├── 账号 RwLock            CloudAccount
        ├── 刷新锁 HashMap         accountId → tokio Mutex
        └── bind_workspace        绑定 + resolve_sync_context

commands/sync.rs
  └── CloudService::resolve_sync_context
        └── GitAuth { username, token }
              └── git/sync.rs（不感知 Provider）
```

已知问题：

- `CloudService` 同时承担账号、GitHub API、刷新、仓库、绑定与同步凭据解析，职责过多。
- 没有 `AccountProvider` / `RepositoryProvider` / `GitCredentialProvider` Trait。
- 新增 Gitee 时如果复制 `CloudService`，会出现两套登录/刷新/绑定逻辑。

## 2. 目标接口

### 2.1 通用类型

```rust
pub enum ProviderId {
    GitHub,
    Gitee,
}

pub struct ProviderCapabilities {
    pub device_flow: bool,
    pub oauth_broker: bool,
    pub refresh_token: bool,
    pub create_personal_repo: bool,
    pub create_org_repo: bool,
    pub git_https_user_token: bool,
}
```

### 2.2 AccountProvider

```rust
#[async_trait]
pub trait AccountProvider: Send + Sync {
    fn id(&self) -> ProviderId;
    fn capabilities(&self) -> ProviderCapabilities;

    async fn begin_login(&self) -> Result<LoginChallenge, CloudError>;
    async fn poll_login(&self, session: &LoginSession) -> Result<LoginOutcome, CloudError>;
    async fn refresh(&self, refresh_token: &SecretString) -> Result<TokenSet, CloudError>;
    async fn profile(&self, access_token: &SecretString) -> Result<ProviderProfile, CloudError>;
}
```

`LoginChallenge`：

```rust
enum LoginChallenge {
    DeviceCode { user_code, verification_uri, expires_in, interval, session },
    Redirect { url, state },
    BrokerTicket { url, state },
}
```

GitHub：`DeviceCode`；Gitee：`BrokerTicket`/`Redirect`。

### 2.3 RepositoryProvider

```rust
#[async_trait]
pub trait RepositoryProvider: Send + Sync {
    async fn list_repositories(
        &self,
        access: &SecretString,
        page: Page,
        search: Option<&str>,
    ) -> Result<RepositoryPage, CloudError>;

    async fn list_organizations(
        &self,
        access: &SecretString,
    ) -> Result<Vec<OrganizationInfo>, CloudError>;

    async fn get_repository(
        &self,
        access: &SecretString,
        owner: &str,
        name: &str,
    ) -> Result<RepositoryInfo, CloudError>;

    async fn create_repository(
        &self,
        access: &SecretString,
        request: CreateRepositoryRequest,
    ) -> Result<RepositoryInfo, CloudError>;
}
```

平台差异（安装、组织、权限字段、分页）全部封装在实现内部；返回统一的 `RepositoryInfo`。

### 2.4 GitCredentialProvider

```rust
pub trait GitCredentialProvider: Send + Sync {
    fn git_credential(
        &self,
        account: &CloudAccount,
        repository: &RepositoryInfo,
        access: &SecretString,
    ) -> Result<GitCredential, CloudError>;
}
```

- GitHub：`username = "x-access-token"`。
- Gitee：OAuth Token 或 PAT；若 OAuth Token 不可用于 Git，则返回明确的 `Unsupported`，由上层要求 PAT。
- 输出转换为 M5 现有 `GitAuth`；`git/sync.rs` 不变。

### 2.5 ProviderRegistry

```rust
pub struct ProviderRegistry {
    providers: HashMap<ProviderId, ProviderHandle>,
}

pub struct ProviderHandle {
    pub account: Arc<dyn AccountProvider>,
    pub repository: Arc<dyn RepositoryProvider>,
    pub git: Arc<dyn GitCredentialProvider>,
}
```

### 2.6 CredentialService / RepositoryService

```rust
pub struct CredentialService {
    accounts: RwLock<Vec<CloudAccount>>,
    vault: Arc<dyn SecretVault>,
    registry: Arc<ProviderRegistry>,
    refresh_locks: AccountLockRegistry,
}

impl CredentialService {
    pub async fn begin_login(&self, provider: ProviderId) -> Result<LoginStart, CloudError>;
    pub async fn poll_login(&self, session_id: &str) -> Result<LoginPoll, CloudError>;
    pub async fn ensure_access_token(&self, account_id: &str) -> Result<SecretString, CloudError>;
    pub async fn logout(&self, account_id: &str) -> Result<(), CloudError>;
    pub async fn resolve_sync_auth(
        &self,
        workspace: &WorkspaceRoot,
    ) -> Result<Option<GitAuth>, CloudError>;
}

pub struct RepositoryService {
    store: CloudStore,
    registry: Arc<ProviderRegistry>,
    credentials: Arc<CredentialService>,
}

impl RepositoryService {
    pub async fn list(&self, account_id: &str) -> Result<RepositoryPage, CloudError>;
    pub async fn create(&self, account_id: &str, request: CreateRepositoryRequest)
        -> Result<RepositoryInfo, CloudError>;
    pub async fn bind(&self, workspace: &WorkspaceRoot, input: BindInput)
        -> Result<BindingResult, CloudError>;
    pub async fn unbind(&self, workspace: &WorkspaceRoot) -> Result<bool, CloudError>;
}
```

`CloudService` 保留为 Facade，命令层签名与 DTO 不变：

```text
commands/cloud.rs → CloudService → CredentialService + RepositoryService + ProviderRegistry
```

## 3. 最小迁移步骤

### 步骤 1：只加 Trait 与空适配器

- 新增 `cloud/provider.rs`：ProviderId、Capabilities、Trait、错误映射。
- `GitHubProvider` 包装现有 `GitHubClient`，方法内部直接调用现有函数。
- 不改变 `CloudService` 行为；现有测试全部通过。

### 步骤 2：把 GitHub 实现移入适配器

- `GitHubClient` 改为 `pub(crate)` 或保留；`GitHubProvider` 作为唯一对外实现。
- `CloudService` 的 `github: Option<GitHubClient>` 改为 `registry.get(GitHub)`。
- 登录会话仍由 `CredentialService` 持有；Provider 只负责请求/解析。
- 命令签名、DTO、错误码不变。

### 步骤 3：拆分 CredentialService 与 RepositoryService

- 账号、Vault、刷新锁、登录会话移到 `CredentialService`。
- 仓库列表、创建、绑定、解绑移到 `RepositoryService`。
- `CloudService` 只做 Facade 与命令适配。
- 移动代码为主，不改算法；逐函数搬迁并跑测试。

### 步骤 4：PAT 适配

- 新增 `ManualPatCredentialProvider`（Gitee PAT）。
- `mode=pat` 时仍使用 `QuickNote.Gitee / gitee:default`。
- 不把 PAT 塞进 OAuth Provider；避免 Gitee OAuth 代码与 PAT 耦合。

### 步骤 5：Gitee Provider

- 在 Trait 稳定后实现 `GiteeProvider`：Broker 登录、仓库 API、Git 凭据。
- Gitee 与 GitHub 不共享具体实现代码，只共享 Trait、Vault、Store、绑定模型。
- Gitee OAuth Token 不可用于 Git 时，GitCredentialProvider 返回 `Unsupported`，UI 提示配置 PAT。

## 4. 兼容性约束

1. **命令与 DTO 不变**：`cloud_*`、`sync_*` 命令签名和前端类型保持兼容。
2. **M5 同步引擎不变**：`git/sync.rs` 只接收 `GitAuth`。
3. **现有配置不变**：`config.json`、`cloud/accounts.json`、`credentials.json`、`bindings/` 格式不变。
4. **GitHub 行为不变**：登录、刷新、仓库、绑定、同步的现有测试必须全部通过。
5. **PAT 兼容**：无绑定工作区继续走 M5 Gitee PAT。
6. **不强制迁移数据**：新 Trait 读取旧 JSON；字段保持可选。

## 5. 测试与验收

| 层级 | 内容 |
|---|---|
| 单元 | Trait 合约：ProviderId、Capabilities、错误映射、DTO 映射 |
| 迁移 parity | 同一组 Mock 响应分别走旧 `CloudService` 与新 `CredentialService/RepositoryService`，输出一致 |
| 集成 | GitHub Device Flow、刷新、仓库、绑定、App 内同步 |
| 回归 | M1–M5 E2E 123/123；Mock E2E 13/13；Rust 全量 |
| 安全 | Token 不进入 JSON/日志/argv/URL；Vault 写入失败；刷新单飞 |
| 真实 | 现有真实 GitHub App/测试仓库；不做真实 Gitee 直到 M5.2-C |

## 6. 风险与回滚

| 风险 | 缓解 |
|---|---|
| Trait 设计不适合 Gitee | 先用 GitHub 验证；Gitee 差异放入 Capabilities 与实现内部 |
| 搬迁导致 GitHub 回归 | 逐函数搬迁、Parity 测试、每步跑全量 |
| async Trait 对象安全 | 使用 `async-trait` 或 `BoxFuture`；避免泛型方法 |
| 登录会话状态归属不清 | 会话留在 CredentialService；Provider 无状态 |
| 绑定逻辑重复 | 统一 RepositoryService；Provider 只提供 API |
| 回滚 | 保留 `CloudService` Facade；必要时切换回旧实现；不改 JSON 格式 |

## 7. 本阶段结论

- M5.2-B.2 **只输出迁移计划，不进行代码重构**。
- 当前 GitHub 功能保持原样，真实测试结果有效。
- M5.2-C 开始前先执行步骤 1–3，再实现 Gitee Provider。
