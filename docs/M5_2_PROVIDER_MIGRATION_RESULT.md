# QuickNote M5.2 Provider 迁移结果

- 日期：2026-11-21
- 阶段：M5.2-C1
- 对应计划：`docs/M5_2_PROVIDER_MIGRATION_PLAN.md`
- 结论：迁移计划步骤 1–3 已完成；PAT 兼容路径保持；未开始 Gitee Provider/OAuth

## 1. 完成情况

| 计划步骤 | 状态 | 结果 |
|---|---|---|
| 步骤 1：Trait 与空适配器 | 完成 | `cloud/provider.rs` 定义通用类型、三个 Trait 与 Registry |
| 步骤 2：GitHub 实现移入适配器 | 完成 | `GitHubProvider` 包装现有 `GitHubClient`，行为不变 |
| 步骤 3：拆分服务层 | 完成 | `AccountService`、`CredentialService`、`RepositoryService`；`CloudService` 仅为 Facade |
| 步骤 4：PAT 适配 | 兼容已保留 | 未新增独立类型；无绑定与 `mode=pat` 继续使用 M5 `gitee:default` |
| 步骤 5：Gitee Provider | 未开始 | 按约束不实现 Gitee OAuth/Broker |

## 2. 模块与职责

```text
src-tauri/src/cloud/
├── model.rs               DTO、CloudAccount、AccountStatus 兼容反序列化
├── store.rs               accounts/credentials/bindings、容错加载、旧状态迁移
├── vault.rs               SecretString、Windows Credential Manager
├── provider.rs            ProviderId、Capabilities、CloudError、Trait、Registry
├── github.rs              GitHubClient（Device Flow、刷新、用户、安装、仓库 HTTP）
├── github_provider.rs     GitHubProvider、GitHubGitCredentialProvider
├── account_service.rs     账号、登录会话、Vault、刷新单飞、退出
├── credential_service.rs  绑定/PAT → GitAuth
├── repository_service.rs  仓库列表/创建、绑定/解绑、同步摘要
├── service.rs             CloudService Facade
└── mod.rs
```

边界：

- Provider 不读写笔记文件，不执行 Git，不修改 remote。
- `RepositoryService` 负责绑定文件与 `origin`，通过 Provider 获取仓库信息与 Git 凭据。
- `git/sync.rs` 保持只依赖 `SyncOptions` 与 `GitAuth`。

## 3. 核心接口

```rust
pub enum ProviderId { GitHub, Gitee }

pub struct ProviderCapabilities {
    pub device_flow: bool,
    pub oauth_broker: bool,
    pub refresh_token: bool,
    pub create_personal_repo: bool,
    pub create_org_repo: bool,
    pub git_https_token: bool,
}

#[async_trait]
pub trait AccountProvider: Send + Sync {
    fn id(&self) -> ProviderId;
    fn capabilities(&self) -> ProviderCapabilities;
    async fn begin_login(&self) -> Result<AuthChallenge, CloudError>;
    async fn poll_login(
        &self,
        device_code: &SecretString,
        interval: u64,
    ) -> Result<LoginOutcome, CloudError>;
    async fn refresh(&self, refresh_token: &SecretString) -> Result<TokenSet, CloudError>;
    async fn profile(&self, access_token: &SecretString) -> Result<ProviderProfile, CloudError>;
}

#[async_trait]
pub trait RepositoryProvider: Send + Sync {
    async fn list(
        &self,
        access_token: &SecretString,
        page: u32,
        per_page: u32,
        search: Option<&str>,
    ) -> Result<RepositoryPage, CloudError>;
    async fn organizations(
        &self,
        access_token: &SecretString,
    ) -> Result<Vec<CloudOrganizationDto>, CloudError>;
    async fn get(
        &self,
        access_token: &SecretString,
        owner: &str,
        repo: &str,
    ) -> Result<RepositoryInfo, CloudError>;
    async fn create(
        &self,
        access_token: &SecretString,
        request: &CreateCloudRepositoryRequest,
    ) -> Result<RepositoryInfo, CloudError>;
}

pub trait GitCredentialProvider: Send + Sync {
    fn credential(
        &self,
        account: &CloudAccount,
        repository: &RepositoryInfo,
        access_token: &SecretString,
    ) -> Result<GitCredential, CloudError>;
}
```

设计说明：

- `device_code`、`access_token`、`refresh_token`、`GitCredential.secret` 均使用 `SecretString`，没有 `Debug` 明文输出。
- `poll_login` 显式接收 `interval`，Provider 不持有轮询状态；登录会话由 `AccountService` 管理。
- `AuthChallenge::Redirect` / `BrokerTicket` 为 Gitee 预留，本阶段未使用。
- `CloudError` 与 `AppError` 互转，前端看到的错误码与 M5.2-B 一致。

## 4. Registry 行为

- `register(id, ProviderHandle)` 注册账号、仓库、Git 凭据三个实现与 Capabilities。
- `get(id)` 返回 `ProviderHandle` 的克隆（内部 `Arc`）。
- 未注册：`CLOUD_UNSUPPORTED`，消息如 `Provider gitee 尚未注册或初始化失败`。
- GitHub 初始化失败（缺 Client ID、HTTP Client 构建失败）只记录 `provider_error`，不注册 GitHub；Gitee 与 PAT 不受影响。
- 当前注册表只有 GitHub；没有用 `if/else` 把平台业务塞回 `CloudService`。

## 5. 原职责映射

| 原 `CloudService` 职责 | 迁移后 |
|---|---|
| `begin_login` / `poll_login` / `cancel_login` | `AccountService` + `AccountProvider` |
| 登录会话与轮询间隔 | `AccountService::sessions` |
| 账号列表、资料更新、状态 | `AccountService` |
| Access/Refresh Token 读写 | `SecretVault`（`AccountService` 内部） |
| Token 刷新、单飞、轮换顺序 | `AccountService::ensure_access_token` |
| 仓库列表、组织、创建 | `RepositoryService` + `RepositoryProvider` |
| 绑定、权限/分支/远端检查、`origin` | `RepositoryService` |
| 解绑与绑定摘要 | `RepositoryService` |
| 同步凭据解析 | `CredentialService::resolve_sync_context` |
| Git 凭据格式 | `GitCredentialProvider` → `GitAuth` |
| Provider 配置状态 | `ProviderRegistry` → `CloudService::provider_info` |
| 最近同步时间写回绑定 | `RepositoryService::touch_binding_sync_time` |

## 6. 兼容性结果

### 6.1 IPC 与 DTO

- 命令名、参数、返回 DTO 未修改。
- `CloudProviderInfo`、`CloudAccount`、`CloudRepository`、`CloudBinding`、`CloudLoginStart/Poll` 字段未修改。
- `sync_get_status`、`sync_preview`、`sync_execute`、冲突与历史命令未修改。

### 6.2 账户数据

- 存储结构不变，`schemaVersion` 仍为 1。
- 旧 `status: "needsreauth"` 读取为 `NeedsReauth`，保存时写 `"needs_reauth"`。
- 单条账户解析失败：跳过该条，保留其他账号，原文件不重写。
- 迁移写入使用原子替换；保留 `.pre-m5.2-c1.bak` 与常规 `.bak`。
- 未触碰 Credential Manager 中的 Access/Refresh Token。
- 账号 UUID 与 `(provider, providerUserId)` 唯一约束不变。

### 6.3 PAT

- `gitee:default` 与服务名 `QuickNote.Gitee` 不变。
- `config.json` 字段与语义不变。
- 无绑定、`mode=pat`、Gitee 配置页与同步命令均继续走 M5 路径。
- 未删除、未迁移、未强制用户重新输入 Token。

### 6.4 GitHub

- Device Flow 请求、轮询状态、降频、过期、拒绝逻辑由原 `GitHubClient` 执行。
- 刷新仍先写 Refresh 再写 Access；网络错误保留旧 Refresh。
- 多账号仍按 `(provider, providerUserId)` 更新原 UUID。
- 仓库列表仍合并安装仓库与用户仓库，搜索与分页结果一致。
- 绑定仍检查 `permissions.push`、分支、本地 Git 与远端空仓库。
- Git HTTPS 仍使用 `x-access-token` + Token，经环境变量注入。

## 7. 验证结果

| 项目 | 结果 |
|---|---|
| Rust 单元/集成测试 | 130/130 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| 前端 typecheck / lint / unit | 通过 / 通过 / 63 |
| 开发版全量 E2E | 123/123 |
| Mock GitHub E2E | 13/13 |
| 真实 GitHub 回归（账号、仓库、预览、Push） | 9/9 |
| 发布版构建 | NSIS 5.13 MiB |

真实回归细节与未覆盖项见 `docs/M5_2_C1_REPORT.md` 第 11 节。

## 8. 回滚方案

- 代码回滚：回退 M5.2-C1 提交即可；数据格式未变，无需数据回滚。
- 账户文件：如迁移后需要旧格式，可从 `accounts.json.pre-m5.2-c1.bak` 恢复；Token 不受影响。
- 功能回滚：`CloudService` 保留原方法签名，回退后 IPC 与前端无需修改。
- 不使用 Git 历史重写、不删除用户数据。

## 9. 后续工作（不在 C1 范围）

1. `ProviderRegistry` 注册 Gitee Provider（Broker 授权码 + 刷新）。
2. 将绑定远端校验改为 Provider 能力/规则，移除 `github.com` 硬编码。
3. Gitee 仓库列表/创建与 Git 凭据；若 OAuth Token 不适用于 Git HTTPS，明确回退 PAT。
4. 真实 Gitee 沙箱验收与撤销。
5. 多账号 UI 与权限边界补测。
