# QuickNote M5.2-C1 报告：统一 Provider 架构迁移

- 日期：2026-11-21
- 阶段：M5.2-C1（统一 Provider 架构迁移）
- 范围：Provider Trait/Registry、GitHub 适配器、Service 拆分、账户旧状态兼容、PAT 兼容、全量回归
- 不包含：Gitee OAuth、Gitee Broker、新平台功能、多账号 UI 改版

## 1. 迁移前后架构差异

### 1.1 迁移前（M5.2-B.2）

```text
commands/cloud.rs、commands/sync.rs
  └── CloudService
        ├── GitHubClient           Device Flow、刷新、用户、安装、仓库 API
        ├── CloudStore             accounts/credentials/bindings
        ├── SecretVault            Windows Credential Manager
        ├── 登录会话 HashMap
        ├── 账号 RwLock
        ├── 刷新锁 HashMap
        ├── 仓库 DTO / 创建仓库
        ├── bind_workspace
        └── resolve_sync_context → GitAuth
```

问题：`CloudService` 同时承担账号、凭据、GitHub API、仓库、绑定和同步凭据解析；新增 Gitee 时容易复制出第二套登录/刷新/绑定逻辑。

### 1.2 迁移后（M5.2-C1）

```text
commands/cloud.rs、commands/sync.rs（命令与 DTO 不变）
  └── CloudService（兼容 Facade，仅委托）
        ├── ProviderRegistry
        │     └── GitHub ProviderHandle
        │           ├── GitHubProvider               AccountProvider
        │           ├── GitHubProvider               RepositoryProvider
        │           └── GitHubGitCredentialProvider  GitCredentialProvider
        ├── AccountService       账号、登录会话、Vault、刷新单飞、状态
        ├── CredentialService    绑定/PAT → GitAuth
        └── RepositoryService    仓库列表/组织/创建、绑定/解绑、绑定摘要
```

关键边界保持不变：

- `git/sync.rs` 不引用任何 Provider 或 `cloud::*`，只接收 `SyncOptions` 与 `GitAuth`。
- Provider 不读写工作区文件、不修改 Git remote；绑定与 `origin` 由 `RepositoryService` 负责。
- Token 只在 Rust 内部流转；DTO、日志、JSON、前端均不出现 Token 或 `device_code`。

## 2. 最高优先级：AccountStatus 兼容修复

| 项目 | 实现 |
|---|---|
| 旧值 `needsreauth` | 读取时映射为 `needs_reauth` |
| 新值 `needs_reauth` | 正常读取 |
| `active` / `revoked` | 正常读取 |
| 未知状态 | 返回明确反序列化错误，仅跳过该条记录 |
| 单条损坏 | 跳过该条，其他账号继续加载；原文件保留不覆盖 |
| 迁移写入 | `atomic::write_atomic` 临时文件 + 原子替换 |
| 原始备份 | 迁移前写 `accounts.json.pre-m5.2-c1.bak`；每次保存前写 `accounts.json.bak` |
| Credential Manager | 不读取、不删除、不重写任何 Token 条目 |

行为说明：

- 仅当存在旧值且没有损坏记录时才自动重写 `accounts.json`；若存在损坏记录，只跳过损坏项并保留原文件，避免在信息不完整时覆盖用户数据。
- 账号 UUID、`(provider, providerUserId)` 唯一性、`<uuid>:access` / `<uuid>:refresh` 引用均未改变。

## 3. Provider 抽象

新增 `src-tauri/src/cloud/provider.rs`：

- `ProviderId`：`GitHub` / `Gitee`，支持 `as_str` / `parse` / `Display`。
- `ProviderCapabilities`：Device Flow、Broker、Refresh、个人/组织仓库、Git HTTPS。
- `CloudError`：统一错误码、消息与脱敏详情；与 `AppError` 双向转换。
- `AuthChallenge`：`DeviceCode`（GitHub）、`Redirect` / `BrokerTicket`（为 Gitee 预留，本阶段未使用）。
- `LoginOutcome`：`Pending` / `SlowDown` / `Authorized` / `Expired` / `Denied`。
- `TokenSet`、`ProviderProfile`、`RepositoryPage`、`GitCredential`、`SecretString`。
- 三个 Trait：
  - `AccountProvider`：`id`、`capabilities`、`begin_login`、`poll_login`、`refresh`、`profile`。
  - `RepositoryProvider`：`list`、`organizations`、`get`、`create`。
  - `GitCredentialProvider`：`credential(account, repository, access_token)`。

Trait 要求 `Send + Sync`；异步方法使用 `async_trait`，保持对象安全，可放入 `Arc<dyn ...>`。

## 4. ProviderRegistry

- `ProviderRegistry::register` / `get` / `contains`。
- 当前仅注册 GitHub；`Gitee` 明确未注册。
- 未注册或初始化失败返回 `CLOUD_UNSUPPORTED`，消息包含 Provider 名称。
- Provider 初始化失败（例如未配置 `GITHUB_APP_CLIENT_ID`）不影响 PAT、本地笔记与其他模块。
- `CloudService::provider_info` 从 Registry 推导 `configured` 与 Capabilities，不再直接依赖 GitHub 分支。

## 5. GitHub 适配器迁移

- `GitHubProvider` 包装现有 `GitHubClient`，未重写 Device Flow、Token 刷新、用户资料、安装检测与仓库 API。
- `GitHubGitCredentialProvider` 返回 `username = "x-access-token"`，Token 仍由 M5 的 `GitAuth` 交给 Git 子进程环境变量注入。
- 绑定时的 `ls-remote` 写权限探测也改为通过 `GitCredentialProvider` 取凭据，不再在 `RepositoryService` 硬编码 `x-access-token`。
- 迁移前后保持：
  - 登录行为、轮询状态、过期/拒绝/降频处理一致。
  - 多账号 `(provider, providerUserId)` 更新语义与 UUID 不变。
  - 仓库列表合并安装仓库 + 用户仓库、搜索、分页与警告一致。
  - 创建个人/组织私有仓库行为一致。
  - Git HTTPS 认证与 Token 刷新一致。
  - IPC 错误码一致。

## 6. Service 层拆分

| 服务 | 职责 |
|---|---|
| `AccountService` | 账号快照、登录会话、Vault 读写、刷新单飞、`needs_reauth`、退出账号 |
| `CredentialService` | 解析绑定：`mode=oauth` 取账号 Token + Provider Git 凭据；无绑定或 `mode=pat` 走 M5 Gitee PAT |
| `RepositoryService` | 仓库列表/组织/详情/创建、绑定校验、`origin` 设置、解绑、绑定摘要、最近同步时间 |
| `CloudService` | 仅保留原方法签名并委托，保证 `commands/cloud.rs` 与前端调用不变 |

## 7. PAT 兼容

- `gitee:default` 凭据名不变。
- `config.json` 的 `giteeRemoteUrl`、`giteeUsername`、`giteeBranch`、`deviceName`、`lastSyncAt` 不删除、不改结构。
- 无绑定工作区继续走 `services::sync::options_from_config` + `load_auth`。
- 绑定存在但 `mode=pat` 时继续走 Gitee PAT。
- 未强制迁移用户，未删除旧 Token。
- M5 全部同步测试与 E2E 继续通过。

## 8. 数据模型与 IPC 兼容

- 存储路径不变：`cloud/accounts.json`、`cloud/credentials.json`、`cloud/bindings/<hash>.json`。
- 实体字段未删除、未重命名；`RepositoryInfo`、`WorkspaceRemoteBinding` 序列化不变。
- 所有 `cloud_*`、`sync_*` Tauri 命令名称、参数与 DTO 不变。
- 未注册 Provider 使用既有 `CLOUD_UNSUPPORTED` 错误码，不新增破坏性错误。
- 详细兼容说明见 `docs/IPC_CONTRACT.md` 第 11 节。

## 9. 新增与修改文件

### 新增

- `src-tauri/src/cloud/provider.rs`
- `src-tauri/src/cloud/github_provider.rs`
- `src-tauri/src/cloud/account_service.rs`
- `src-tauri/src/cloud/credential_service.rs`
- `src-tauri/src/cloud/repository_service.rs`
- `docs/M5_2_C1_REPORT.md`
- `docs/M5_2_PROVIDER_MIGRATION_RESULT.md`

### 修改

- `src-tauri/src/cloud/model.rs`：`AccountStatus` 兼容反序列化；`DeviceSession.provider`。
- `src-tauri/src/cloud/store.rs`：逐条容错加载、旧状态迁移、备份、`Clone`。
- `src-tauri/src/cloud/service.rs`：改为 Facade，保留原方法签名与原测试。
- `src-tauri/src/cloud/mod.rs`：注册新模块。
- `src-tauri/Cargo.toml`、`Cargo.lock`：新增 `async-trait`。
- `docs/M5_2_PROVIDER_ARCHITECTURE.md`、`docs/M5_2_ACCOUNT_DATA_MODEL.md`、`docs/IPC_CONTRACT.md`、`docs/ARCHITECTURE.md`。
- `.ai/PROJECT_STATE.md`、`.ai/TASKS.md`、`CHANGELOG.md`。

## 10. 测试结果（本次实际运行）

| 检查 | 结果 |
|---|---|
| `cargo fmt --all` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | 130/130 通过 |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过（0 warnings） |
| `npm run test` | 63/63 通过（8 个文件） |
| `npm run test:e2e`（开发版） | 123/123 通过（M1 10、M2 19、M3 48、M5 22、M4 24） |
| `tests/e2e/m5_2b-flow.mjs`（Mock GitHub） | 13/13 通过 |
| `npm run tauri build` | 通过；NSIS `QuickNote_0.1.0_x64-setup.exe` 5.13 MiB |

新增/覆盖的 Rust 测试：

1. 旧 `needsreauth` 数据迁移并保留 `.pre-m5.2-c1.bak`。
2. 未知状态只跳过单条记录，其他账号保留、原文件不被覆盖。
3. Provider 注册、查找与 Capabilities。
4. 未注册 Provider 返回 `CLOUD_UNSUPPORTED`。
5. GitHub Device Flow、刷新、多账号、绑定、PAT 路径沿用原 Facade 测试。
6. Token 网络异常、`invalid_grant`、Vault 失败、并发刷新单飞。
7. 绑定与同步上下文解析（Mock GitHub + 本地 bare remote）。

## 11. 真实 GitHub 重构后回归（C1）

使用 M5.2-B.1 留下的真实账号与真实测试仓库：

- 账号：`zhang-junxiong`，状态 `active`。
- 仓库：`zhang-junxiong/quicknote-m5-2b1-app-1795246790361`（保留，未删除）。
- 工作区：`%TEMP%\quicknote-m5-2b1-app-jvq4Rw\notes`（临时验收目录，不是用户真实笔记库）。

| 项目 | 结果 |
|---|---|
| 读取真实 GitHub 账号 | PASS |
| 真实仓库列表（4 个仓库，含验收仓库） | PASS |
| 绑定摘要 `oauth/github` 与仓库一致 | PASS |
| 创建回归笔记 | PASS |
| 真实 Fetch + 预览（本地变更 2） | PASS |
| 真实 Push（2 个文件，commit `be413fb`） | PASS |
| 同步后再次预览无剩余变更 | PASS |
| `accounts.json` / 绑定 / 日志不含 Token | PASS |

结果：**9/9 PASS**。

未在本轮重跑：

- 真实 Device Flow：需要用户再次手工授权，本轮使用现有有效 Token，标记 **NOT_TESTED**。
- 真实 Token 刷新：Access Token 尚未到期，未触发真实轮换；刷新逻辑由 Mock/单元测试覆盖，真实刷新标记 **NOT_TESTED**。
- 真实 Clone：C1 未修改 M5 克隆命令；B.1 已通过，本轮标记 **NOT_TESTED**。
- 第二真实账号、组织仓库、只读仓库、撤销授权：条件不具备，仍为 **NOT_TESTED**。

## 12. 未解决风险

1. `RepositoryService::validate_binding_remote` 仍只允许 `https://github.com/` 与调试本地远端；Gitee Provider 落地前必须改为按 Provider 校验。
2. Gitee Provider 未注册、未实现；`ProviderRegistry::get(Gitee)` 返回明确错误，这是本阶段预期行为。
3. 若 `accounts.json` 中存在未知状态记录，该记录会被跳过且原文件保留；需要用户手工修复或后续管理 UI 处理。
4. `credentials.json` 仍是整文件解析，未做逐条容错；当前只影响凭据元数据显示，不影响 Vault 中的 Token。
5. 真实 Device Flow、真实刷新、真实多账号与权限边界未在本轮重跑。
6. 未实现 Gitee OAuth、Broker、Gitee 仓库 API 与 Gitee Git 凭据。

## 13. 结论

M5.2-C1 在不改变 IPC、DTO、M5 同步算法与 PAT 路径的前提下，完成了 Provider Trait/Registry、GitHub 适配器包装与 Account/Credential/Repository 服务拆分；旧账户状态可兼容迁移，单条坏记录不会清空账号列表，真实 GitHub 账号、仓库列表、Fetch 与 Push 回归通过。可以进入用户验收；Gitee OAuth 尚未开始。
