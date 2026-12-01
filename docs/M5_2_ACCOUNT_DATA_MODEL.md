# QuickNote M5.2 多账号数据模型

- 日期：2026-11-21
- 阶段：M5.2-A 设计基线；M5.2-B/B.2 实现；M5.2-C1 兼容迁移
- 目标：定义云账号、凭据引用、仓库信息与工作区远端绑定的数据结构、存储位置与生命周期

## 1. 设计原则

1. **Token 不进入普通 JSON**：JSON 只保存账号元数据与 Credential Reference；Access/Refresh Token 只存在于 Windows Credential Manager。
2. **UUID 作为内部主键**：账号 ID 使用 UUID v4；平台用户 ID（`providerUserId`）单独保存，登录名可变更。
3. **一个工作区一个绑定**：每个笔记库只对应一个远端仓库，绑定文件按工作区哈希命名，天然唯一。
4. **多账号隔离**：不同账号的凭据条目、刷新锁、绑定互不共享；同步只使用绑定中的账号。
5. **兼容 M5**：现有 `giteeRemoteUrl`、`giteeUsername`、`giteeBranch`、`deviceName` 与 `gitee:default` 凭据保持可用。

## 2. 实体关系

```text
CloudAccount (1) ──── (0..2) CloudCredential   [access / refresh]
      │
      │ (0..n)
      ▼
WorkspaceRemoteBinding (每个工作区 1 个)
      │
      │ 引用
      ▼
RepositoryInfo (快照，可刷新)
```

- `CloudAccount`：平台账号身份与状态。
- `CloudCredential`：凭据引用与过期元数据；不含 Secret。
- `RepositoryInfo`：远端仓库的缓存快照。
- `WorkspaceRemoteBinding`：笔记库与账号/仓库/分支的绑定。

## 3. 存储布局

```text
%APPDATA%\QuickNote\
├── config.json                         # 现有 M5 配置继续保留
└── cloud\
    ├── accounts.json                   # CloudAccount 列表（无 Token）
    ├── credentials.json                # CloudCredential 元数据（无 Token）
    └── bindings\
        └── <workspace-hash>.json       # 每个工作区一个 WorkspaceRemoteBinding
```

Windows Credential Manager：

| Service | Account | 内容 |
|---|---|---|
| `QuickNote.Cloud` | `<account-uuid>:access` | Access Token |
| `QuickNote.Cloud` | `<account-uuid>:refresh` | Refresh Token |
| `QuickNote.Gitee` | `gitee:default` | 现有 M5 PAT（保留） |

不把 Token 写入 `accounts.json`、`credentials.json`、绑定文件、日志、仓库或前端。

## 4. CloudAccount

```ts
interface CloudAccount {
  id: string; // UUID v4
  provider: "gitee" | "github";
  providerUserId: string; // 平台用户 ID，字符串化
  login: string; // 当前登录名
  displayName: string | null;
  avatarUrl: string | null;
  status: "active" | "needs_reauth" | "revoked";
  createdAt: string; // ISO 8601
  lastUsedAt: string | null;
  tokenExpiresAt: string | null; // Access Token 过期时间
  refreshExpiresAt: string | null; // Refresh Token 过期时间
  scopes: string[]; // Gitee scope；GitHub 为空数组
  credentialId: string; // 对应 CloudCredential.id
}
```

约束：

- `(provider, providerUserId)` 唯一；重复登录同一平台账号会更新已有记录，而不是创建重复账号。
- `login` 仅用于展示；所有绑定使用 `id`，避免改名后失效。
- `status = needs_reauth` 时禁止同步，提示重新登录；不删除本地数据。
- `avatarUrl` 可为空；不缓存图片到仓库。

示例：

```json
{
  "schemaVersion": 1,
  "accounts": [
    {
      "id": "5f0c2c7e-6a0f-4a1e-9d6f-1f0f9f3a2b11",
      "provider": "github",
      "providerUserId": "1234567",
      "login": "octocat",
      "displayName": "Octo Cat",
      "avatarUrl": "https://avatars.githubusercontent.com/u/1234567",
      "status": "active",
      "createdAt": "2026-11-21T10:00:00+08:00",
      "lastUsedAt": "2026-11-21T10:05:00+08:00",
      "tokenExpiresAt": "2026-11-21T18:05:00+08:00",
      "refreshExpiresAt": "2027-05-21T10:05:00+08:00",
      "scopes": [],
      "credentialId": "5f0c2c7e-6a0f-4a1e-9d6f-1f0f9f3a2b11"
    }
  ]
}
```

## 5. CloudCredential

```ts
interface CloudCredential {
  id: string; // UUID，与 CloudAccount.credentialId 对应
  accountId: string;
  provider: "gitee" | "github";
  kind: "access" | "refresh";
  service: "QuickNote.Cloud";
  account: string; // "<accountId>:access" / "<accountId>:refresh"
  expiresAt: string | null;
  updatedAt: string;
}
```

规则：

- 一个账号最多两条：`access` 与 `refresh`。
- Gitee Access Token 约 1 天；GitHub 8 小时；Refresh Token 过期时间以平台返回为准。
- 刷新时先更新 Vault 中的 Refresh Token，再更新 Access Token，最后写 `credentials.json` 与 `accounts.json`。
- 若 Vault 写入失败，账号标记 `needs_reauth`，不继续使用旧 Token。
- 删除账号时删除两条 Vault 条目与元数据。

示例：

```json
{
  "schemaVersion": 1,
  "credentials": [
    {
      "id": "5f0c2c7e-6a0f-4a1e-9d6f-1f0f9f3a2b11",
      "accountId": "5f0c2c7e-6a0f-4a1e-9d6f-1f0f9f3a2b11",
      "provider": "github",
      "kind": "access",
      "service": "QuickNote.Cloud",
      "account": "5f0c2c7e-6a0f-4a1e-9d6f-1f0f9f3a2b11:access",
      "expiresAt": "2026-11-21T18:05:00+08:00",
      "updatedAt": "2026-11-21T10:05:00+08:00"
    }
  ]
}
```

## 6. RepositoryInfo

```ts
interface RepositoryInfo {
  provider: "gitee" | "github";
  providerRepoId: string;
  owner: string;
  name: string;
  fullName: string; // owner/name
  ownerType: "user" | "organization";
  private: boolean;
  defaultBranch: string;
  cloneUrlHttps: string;
  htmlUrl: string;
  permissions: {
    admin: boolean;
    push: boolean;
    pull: boolean;
  } | null;
  updatedAt: string | null;
}
```

规则：

- `permissions` 不可用时为 `null`，不能假设可写；同步前仍需实际 Fetch/Push 验证。
- `cloneUrlHttps` 必须是 HTTPS，不包含用户名、Token、查询参数或片段。
- `defaultBranch` 以平台返回为准；绑定分支默认使用它，QuickNote 默认 `main`。
- 不缓存仓库文件内容，只缓存元数据。

## 7. WorkspaceRemoteBinding

```ts
interface WorkspaceRemoteBinding {
  schemaVersion: 1;
  workspaceHash: string;
  mode: "pat" | "oauth";
  provider: "gitee" | "github";
  accountId: string | null; // PAT 模式为 null
  repository: RepositoryInfo | null; // PAT 模式可为 null
  remoteUrl: string;
  branch: string;
  lastSyncAt: string | null;
  createdAt: string;
  updatedAt: string;
}
```

约束：

- 文件路径固定为 `cloud/bindings/<workspace-hash>.json`，一个工作区只能有一个绑定。
- `mode = pat`：仅 Gitee；`accountId = null`；凭据使用 `QuickNote.Gitee / gitee:default`。
- `mode = oauth`：`accountId` 必填；`repository` 必填；凭据由账号 Token 解析。
- `remoteUrl` 必须通过现有 `validate_remote_url`（Gitee HTTPS）或 Provider 校验（GitHub HTTPS）。
- 绑定不写 `.git/config`、不写笔记目录；只写 AppData。
- 解绑只删除该绑定文件，不删除 `.git` 与笔记。

示例（OAuth）：

```json
{
  "schemaVersion": 1,
  "workspaceHash": "1be1f17f83bce044",
  "mode": "oauth",
  "provider": "github",
  "accountId": "5f0c2c7e-6a0f-4a1e-9d6f-1f0f9f3a2b11",
  "repository": {
    "provider": "github",
    "providerRepoId": "987654321",
    "owner": "octocat",
    "name": "quicknote-notes",
    "fullName": "octocat/quicknote-notes",
    "ownerType": "user",
    "private": true,
    "defaultBranch": "main",
    "cloneUrlHttps": "https://github.com/octocat/quicknote-notes.git",
    "htmlUrl": "https://github.com/octocat/quicknote-notes",
    "permissions": { "admin": true, "push": true, "pull": true },
    "updatedAt": "2026-11-21T10:00:00Z"
  },
  "remoteUrl": "https://github.com/octocat/quicknote-notes.git",
  "branch": "main",
  "lastSyncAt": null,
  "createdAt": "2026-11-21T10:05:00+08:00",
  "updatedAt": "2026-11-21T10:05:00+08:00"
}
```

示例（PAT，兼容 M5）：

```json
{
  "schemaVersion": 1,
  "workspaceHash": "1be1f17f83bce044",
  "mode": "pat",
  "provider": "gitee",
  "accountId": null,
  "repository": null,
  "remoteUrl": "https://gitee.com/owner/notes.git",
  "branch": "main",
  "lastSyncAt": "2026-11-21T10:10:00+08:00",
  "createdAt": "2026-11-21T10:05:00+08:00",
  "updatedAt": "2026-11-21T10:10:00+08:00"
}
```

## 8. 多账号规则

1. 同一平台可有多个账号；同一平台账号以 `(provider, providerUserId)` 唯一。
2. 一个工作区只绑定一个账号；绑定后不随 UI “当前账号”切换。
3. 多个工作区可绑定不同账号、不同平台。
4. 删除账号前检查 `bindings/`：
   - 有绑定：拒绝删除或要求先解绑/迁移。
   - 无绑定：删除 Vault 条目与元数据。
5. 刷新锁按 `accountId` 隔离；一个账号刷新失败不影响其他账号。
6. 同步记录继续写入现有 `sync/<hash>-history.json`，增加 `accountId` 与 `provider` 可选字段（向后兼容）。

## 9. 生命周期

### 9.1 登录

```text
begin_login → 用户完成授权 → complete_login
  → 校验 state/设备码
  → 换取 Token
  → 读取 profile
  → 写 Vault（refresh/access）
  → 写 accounts.json / credentials.json
  → 返回 CloudAccount（不含 Token）
```

### 9.2 刷新

```text
ensure_access_token(accountId)
  → 读取 access 元数据与 Vault Refresh
  → 未过期：直接返回
  → 过期：单飞刷新
  → 先写 Refresh，再写 Access
  → 更新 expiresAt / lastUsedAt
  → 失败：status=needs_reauth，返回 CLOUD_REAUTH_REQUIRED
```

### 9.3 撤销/退出

- 用户点击“退出账号”：
  - 尝试 Provider revoke（若支持）。
  - 删除 Vault 条目。
  - 账号标记 `revoked` 或直接删除元数据（保留绑定则标记）。
- 用户撤销授权（平台侧）：
  - 下次刷新/API 返回 401 → `needs_reauth`。
  - 不删除本地笔记、不删除 `.git`、不删除绑定。

### 9.4 解绑工作区

```text
删除 cloud/bindings/<hash>.json
保留 .git、笔记、同步历史、账号
```

### 9.5 删除账号

```text
检查绑定 → 无绑定 → 删除 Vault（access/refresh）→ 删除 accounts/credentials 记录
```

## 10. 迁移与兼容

1. **M5 配置保留**：`config.json` 中的 `giteeRemoteUrl`、`giteeUsername`、`giteeBranch`、`deviceName`、`lastSyncAt` 不删除。
2. **首次 M5.2 启动**：
   - 若存在 `giteeRemoteUrl` 且没有绑定文件，创建 `mode = pat` 的绑定。
   - 不复制、不迁移 Token；继续使用 `gitee:default`。
3. **PAT 同步命令**：继续走现有 `services::sync::load_auth`，行为不变。
4. **OAuth 同步命令**：只在新绑定 `mode = oauth` 时启用；旧绑定不受影响。
5. **回滚**：删除 `cloud/` 目录即可回到 M5 行为；笔记与 `.git` 不受影响。

## 11. 校验规则

| 字段 | 规则 |
|---|---|
| `id` / `accountId` / `credentialId` | UUID v4 |
| `provider` | `gitee` / `github` |
| `providerUserId` | 非空字符串，长度 ≤ 64 |
| `login` | 非空，长度 ≤ 256，不含控制字符 |
| `branch` | 复用 `validate_branch` |
| `remoteUrl` | 只允许 HTTPS；不允许内嵌用户名/Token/查询参数/片段 |
| `fullName` | `owner/name`，各段非空，不含 `..`、控制字符 |
| `private` | 新建仓库固定 `true` |
| `defaultBranch` | 非空；建议 `main` |
| 绑定数量 | 每个 `workspaceHash` 最多 1 个 |
| 账号删除 | 有绑定时拒绝 |

## 12. 隐私与审计

- 不保存笔记正文、文件内容、Git 提交内容。
- 不保存 Token 到 JSON/日志/仓库。
- 同步历史可增加 `provider` 与 `accountId`，但不含 Token、邮箱或隐私资料。
- `avatarUrl` 仅用于 UI；不下载缓存到笔记仓库。
- 日志只记录账号 UUID 后 6 位或脱敏登录名，避免完整敏感信息。

## 13. M5.2-B 实际实现

实现路径：

- 账号：`%APPDATA%\QuickNote\cloud\accounts.json`。
- 凭据元数据：`%APPDATA%\QuickNote\cloud\credentials.json`。
- 绑定：`%APPDATA%\QuickNote\cloud\bindings\<workspace-hash>.json`。
- Vault：Windows Credential Manager，service `QuickNote.Cloud`，account `<uuid>:access` / `<uuid>:refresh`。

与设计一致：

- `CloudAccount` 保存 `id`、`provider`、`providerUserId`、`login`、`displayName`、`avatarUrl`、`status`、`accessCredentialRef`、`refreshCredentialRef`、过期时间。
- `CloudCredential` 只保存引用与过期元数据；Access/Refresh 各一条，`id` 分别为 `<uuid>:access` / `<uuid>:refresh`。
- `RepositoryInfo` 缓存仓库元数据，不缓存文件内容。
- `WorkspaceRemoteBinding` 一个工作区一个文件；`mode=oauth` 时固定 `accountId`。

实现差异：

- `CloudSyncStatus` 是同步中心读取绑定摘要的轻量 DTO，不是持久化实体。
- Gitee PAT 目前仍使用 M5 的 `config.json` + `gitee:default`，尚未自动生成 `mode=pat` 绑定文件；无绑定时同步走原 PAT 路径。M5.2-C1 未改变该行为。
- `credentials.json` 不保存 `scope`；scope 存在 `accounts.json` 的 `scopes` 中。

## 14. M5.2-C1 兼容与迁移

### 14.1 AccountStatus

`status` 仍序列化为 `snake_case`：

```json
"status": "active" | "needs_reauth" | "revoked"
```

读取时额外兼容历史值：

| 文件中的值 | 读取结果 | 下次保存 |
|---|---|---|
| `active` | `Active` | `active` |
| `needs_reauth` | `NeedsReauth` | `needs_reauth` |
| `needsreauth`（历史） | `NeedsReauth` | `needs_reauth` |
| `revoked` | `Revoked` | `revoked` |
| 未知字符串 | 该条记录解析失败 | 不写入 |

### 14.2 容错加载

- `accounts.json` 逐条反序列化，一条失败不会清空整个列表。
- 损坏记录被跳过并记录脱敏日志；其他账号仍可在 UI 显示与使用。
- 若存在损坏记录，`accounts.json` 原文件保持不变，避免丢失未知字段。
- 若只存在旧值 `needsreauth` 且无损坏记录，则：
  1. 复制原始文件为 `accounts.json.pre-m5.2-c1.bak`；
  2. 用原子写入保存新格式；
  3. 保存前另生成 `accounts.json.bak`。

### 14.3 不变项

- 存储路径、`schemaVersion = 1`、字段名与嵌套结构不变。
- 账号 UUID 不变，不因重构重新生成。
- `(provider, providerUserId)` 唯一约束不变。
- `accessCredentialRef` / `refreshCredentialRef` 仍为 `<uuid>:access` / `<uuid>:refresh`。
- 迁移不读取、不删除、不重写 Windows Credential Manager 中的 Token。
- 绑定文件与 `RepositoryInfo` 结构不变。

### 14.4 凭据引用关系（C1 复核）

- `CloudAccount.accessCredentialRef` → `QuickNote.Cloud` / `<uuid>:access`。
- `CloudAccount.refreshCredentialRef` → `QuickNote.Cloud` / `<uuid>:refresh`。
- `CloudCredential.account` 保存同一引用字符串，仅用于元数据展示与过期时间。
- Gitee PAT 仍为 `QuickNote.Gitee` / `gitee:default`，与云端账号凭据完全独立。
- 一个账号的 Access 与 Refresh 是两条独立 Vault 条目；刷新时先写 Refresh，再写 Access。
