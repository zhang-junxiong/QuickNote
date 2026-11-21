# QuickNote M5.2-B 报告 — GitHub App 授权与仓库管理

- 日期：2026-11-21
- 阶段：M5.2-B
- 基线：M5.2-A commit `49be3ae`
- 范围：GitHub App Device Flow、账号管理、安装检测、仓库列表/创建、工作区绑定、Git HTTPS 认证接入 M5
- 结论：**功能、Mock/自动化验证与真实 GitHub 核心验收均已完成；自然过期、撤销授权、真实多账号、组织仓库等剩余项待补充验证。**
- 未修改 M5 的 fetch/merge/push/冲突/删除/历史算法；未删除 Gitee PAT。

## 1. 本次完成内容

### 1.1 云端账户基础架构

- 新增 Rust `cloud` 模块：
  - `CloudService`：登录会话、账号、刷新、仓库、绑定。
  - `CloudStore`：AppData `cloud/` 下的账号、凭据元数据与绑定文件。
  - `SecretVault`：Windows Credential Manager（service `QuickNote.Cloud`）；测试使用内存 Vault。
  - `GitHubClient`：Device Flow、Token 刷新、用户资料、安装、仓库 API。
  - `GitHubConfig`：从 `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_SLUG` 读取；调试构建可用 `QUICKNOTE_GITHUB_API_BASE` / `QUICKNOTE_GITHUB_WEB_BASE` 指向本地 Mock。
- 多账号：`(provider, providerUserId)` 唯一；UUID 主键；重复登录更新原账号；账号级刷新锁。
- Token：Access/Refresh 分条存储；JSON 只保存引用与过期时间；不返回前端。

### 1.2 GitHub Device Flow

- `cloud_begin_github_login`：请求 `POST https://github.com/login/device/code`，返回 `user_code`、`verification_uri`、`expires_in`、`interval`。
- `cloud_poll_github_login`：严格按 `interval` 轮询，处理：
  - `authorization_pending`
  - `slow_down`
  - `expired_token`
  - `access_denied`
  - `incorrect_client_credentials`
  - `incorrect_device_code`
  - `device_flow_disabled`
- `cloud_cancel_github_login`：清理内存会话。
- `device_code` 不写日志、不返回前端；前端只显示 `user_code` 与授权 URL。
- 授权成功后读取 `GET /user`，创建/更新 `CloudAccount`。

### 1.3 安装检测与仓库

- `GET /user/installations`：检测 App 安装；无安装时提示安装并选择仓库。
- `GET /user/installations/{id}/repositories`：读取安装授权仓库。
- `GET /user/repos`：补充用户可访问仓库。
- 合并去重，返回：
  - 仓库 ID、owner、name、fullName、描述、HTTPS Clone URL、HTML URL。
  - private/visibility、defaultBranch、ownerType、permissions、isEmpty、updatedAt。
- 分页：每个 API 最多 10 页 × 100 条。
- 只读仓库（`permissions.push === false`）禁止绑定，但可查看。

### 1.4 创建私有仓库

- `POST /user/repos`（个人）与 `POST /orgs/{org}/repos`（组织，权限不足时明确提示）。
- 默认 `private=true`、`auto_init=false`；默认分支由平台返回，创建后重新读取仓库详情。
- 创建成功但绑定失败：保留远端仓库，显示“远端创建成功，绑定未完成”，可继续绑定。

### 1.5 工作区绑定

- `cloud_bind_workspace`：
  - 检查账号 Token、仓库详情、写入权限、HTTPS URL。
  - 检查本地 Git 状态、HEAD、当前分支、远端是否为空。
  - 生成警告：分支不一致、本地未初始化、远端非空且本地无提交。
  - 写入 `%APPDATA%\QuickNote\cloud\bindings\<workspace-hash>.json`。
  - 本地已是 Git 仓库时设置 `origin`。
- 一个工作区一个绑定；更换需 `overwrite` 或先解绑。
- `cloud_unbind_workspace` 只删除绑定，不删除 `.git` 与笔记。

### 1.6 接入 M5 同步

- `CredentialService` 逻辑位于 `CloudService::resolve_sync_context`：
  - 无绑定：沿用 M5 Gitee PAT。
  - `mode=oauth`：刷新 Token → `GitAuth { username: "x-access-token", token }`。
  - `mode=pat`：沿用 Gitee PAT。
- `sync_preview`、`sync_execute` 改为从绑定解析，不改 `git/sync.rs` 算法。
- 同步成功后更新绑定的 `lastSyncAt`。

### 1.7 前端

- 新增 `/cloud` 云端账户页面：
  - GitHub 账号列表、头像、状态、Token 过期、绑定数量、退出。
  - Device Flow 对话框：授权码、复制、打开 GitHub、倒计时、状态、取消。
  - 仓库列表：个人/组织、搜索、私有/只读标记、默认分支、更新时间。
  - 创建私有仓库对话框。
  - 绑定预览、分支选择、警告、解绑。
- 侧栏新增“云端账户”；同步中心显示云端账号/仓库/模式与入口。
- 未配置 Client ID 时页面明确提示，不显示伪造的登录成功。

## 2. GitHub App 配置读取

| 配置 | 用途 | 要求 |
|---|---|---|
| `GITHUB_APP_CLIENT_ID` | Device Flow Client ID | **公开标识**；运行时环境变量或构建时注入；缺失时功能禁用并提示 |
| `GITHUB_APP_SLUG` | 安装页 URL | 可选，默认 `quicknote-test` |
| `QUICKNOTE_GITHUB_API_BASE` | 自动化测试 API 基址 | 仅调试构建；只允许 `127.0.0.1`/`localhost` |
| `QUICKNOTE_GITHUB_WEB_BASE` | 自动化测试 OAuth 基址 | 同上 |

**未使用** Private Key、Client Secret、Installation Token。Device Flow 生成的 User Access Token 用于 API 与 Git HTTPS；不需要 Private Key。

## 3. 测试结果

### 3.1 Rust 单元/集成测试

- `cargo fmt --all`：通过。
- `cargo clippy --all-targets -- -D warnings`：通过。
- `cargo test`：**126 通过**（108 项既有 + 12 项云端 + 1 项 GitHub 远端校验 + 5 项 Token 生命周期）。
- 新增覆盖：
  - Device Flow 登录 Mock（设备码、Token、用户、仓库）。
  - Token 只进 Vault，不进 `accounts.json`。
  - Refresh 轮换：新 Access/Refresh 写入，JSON 不含 Token。
  - 多账号隔离 + 重复登录更新。
  - 有绑定时禁止删除账号。
  - 从绑定解析 GitHub `GitAuth`（`x-access-token`）。
  - 仓库权限/可见性映射、错误码映射、仓库名校验。
  - Store/Vault 往返、Secret Debug 脱敏。

### 3.2 Mock E2E（真实 Tauri 窗口 + Mock GitHub HTTP）

`npm run test:e2e:m5.2b`：**13/13 通过**。

覆盖：

1. 设置本地工作区。
2. 云端账户页面加载。
3. GitHub Provider 已配置。
4. Device Flow 显示授权码。
5. Device Flow 授权并读取账号资料。
6. 仓库列表与私有标记。
7. 软件内创建私有仓库。
8. 工作区绑定。
9. 绑定写入 AppData 且为 OAuth 模式。
10. Token 不进入 `accounts.json`/日志。
11. 绑定后使用 M5 同步引擎生成预览。
12. 使用 GitHub 绑定执行 Git Push。
13. 解绑并清理测试账号。

说明：该测试使用本地 Mock HTTP 与本地 bare remote，用来验证 QuickNote 的完整业务闭环和 Git 集成，**不能替代真实 GitHub 授权**。

### 3.3 M1–M5 回归

`npm run test:e2e`：**123/123 通过**（M1 10、M2 19、M3 48、M5 22、M4 24）。
Gitee PAT 路径保持可用（M5 E2E 包含 Gitee 本地 bare remote 同步、冲突、删除、历史）。

### 3.4 真实 GitHub 测试

详细证据见 `docs/M5_2_B1_REAL_GITHUB_ACCEPTANCE.md`。真实测试已使用 `GITHUB_APP_CLIENT_ID`、`QuickNote-Test` 和真实私有测试仓库完成。

| 编号 | 项目 | 真实结果 |
|---|---|---|
| B001 | GitHub Device Flow 真实授权 | **PASS** |
| B002 | 真实用户资料 | **PASS** |
| B003 | 多账号基础（真实账号） | **NOT_TESTED**（真实仅一个账号；Mock 已验证） |
| B004 | 真实仓库列表 | **PASS** |
| B005 | 真实安装检测 | **PASS** |
| B006 | 真实仓库权限 | **PASS**（admin/push/pull） |
| B007 | 真实私有仓库创建 | **PASS**（个人；组织 NOT_TESTED） |
| B008 | 真实仓库绑定 | **PASS** |
| B009 | 真实 GitHub Clone | **PASS** |
| B010 | 真实 GitHub Fetch | **PASS** |
| B011 | 真实 GitHub Push | **PASS** |
| B012 | 真实 Token 刷新 | **PASS（立即轮换）**；自然到期 NOT_TESTED |
| B013 | 刷新后真实同步 | **PASS** |
| B014 | 真实账号隔离 | **NOT_TESTED**（真实仅一个账号；Mock 已验证） |
| B015 | 旧 Gitee PAT | **PASS** |
| B016 | 安全检查 | **PASS** |
| B017 | M1–M5 回归 | **PASS** |
| B018 | Windows Release | **PASS** |

真实测试期间发现并修复：M5 的远端 URL 校验只允许 Gitee，导致 GitHub 绑定后同步预览失败。`git/sync.rs` 新增 `validate_sync_remote_url`，允许 Gitee/GitHub HTTPS；`preview`、`execute`、`remote_info` 改用该函数。修复后真实 GitHub 同步预览、首次同步、同步后预览全部通过。

**仍未真实验证：** 自然等待 8 小时 Token 过期、GitHub 撤销授权、第二个真实 GitHub 账号隔离、组织仓库创建、只读仓库拒绝、403 权限不足。

### 3.5 发布版

- `npm run tauri build`：通过；NSIS 安装包 **5.11 MiB**。
  路径：`src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe`。
- 发布版 M5 E2E：**22/22 通过**（CDP 9227、`tauri.localhost`、本地 bare remote）。
- 发布版未设置 `GITHUB_APP_CLIENT_ID` 时，云端账户页显示“GitHub Provider 未配置”，M5 PAT 与本地功能正常。
- 截图：`.screenshots/m5_2b-release-provider-disabled.png`。

## 4. 安全审计

| 项目 | 结果 |
|---|---|
| Client Secret 进入 EXE | 否；Device Flow 不使用 Secret |
| Private Key 进入 EXE | 否；未实现 Installation Token |
| Access/Refresh Token 返回前端 | 否；只返回账号元数据 |
| Token 写入 JSON | 否；测试断言 `accounts.json` 不含 Token |
| Token 写入日志 | 否；测试断言日志不含 Token；日志统一脱敏 |
| Token 写入 Git URL | 否；复用 M5 `http.extraHeader` 环境变量 |
| Token 进入 argv | 否 |
| device_code 进入日志 | 否 |
| OAuth code 进入日志 | 否 |
| `state` | Device Flow 使用 `device_code` + 会话；Web Flow 未启用 |
| 刷新轮换 | 先写 Refresh、再写 Access；账号级 single-flight |
| 网络失败 | 保留旧凭据，不标记重新登录 |
| invalid_grant | 标记 `needs_reauth`，提示重新授权 |
| 账号删除 | 有绑定时拒绝 |
| 撤销 | 引导用户到 GitHub 设置；未实现需要 Secret 的程序化撤销 |

## 5. 截图

- `.screenshots/m5_2b-device-login.png`：Device Flow 授权码对话框。
- `.screenshots/m5_2b-account.png`：GitHub 账号列表。
- `.screenshots/m5_2b-repositories.png`：仓库列表与私有标记。
- `.screenshots/m5_2b-create-repository.png`：创建私有仓库对话框。
- `.screenshots/m5_2b-bind-preview.png`：绑定预览与分支。
- `.screenshots/m5_2b-binding.png`：绑定后的仓库状态。
- `.screenshots/m5_2b-sync-result.png`：使用绑定执行 M5 同步后的结果。
- `.screenshots/m5_2b-release-provider-disabled.png`：发布版未配置 Client ID 的提示。

> 除 `m5_2b-release-provider-disabled.png` 外，M5.2-B 截图使用 Mock GitHub 数据（账号 `octocat`、仓库 `octocat/notes`、授权码 `ABCD-EFGH`），用于验证 UI 与流程，不代表真实 GitHub 账号。

## 6. 发布版构建

- `npm run tauri build`：通过；NSIS 安装包 **5.11 MiB**。
- 发布版 EXE 启动正常；发布版 M5 E2E 22/22。
- GitHub 功能需要构建时或运行时设置 `GITHUB_APP_CLIENT_ID`；未配置时明确提示，不影响现有同步。

## 7. 未完成事项

1. 自然等待 Access Token 8 小时过期后的自动刷新（已通过立即轮换验证代码路径）。
2. GitHub 撤销授权后的 `needs_reauth` 真实状态。
3. 第二个真实 GitHub 账号的多账号隔离（Mock 已验证）。
4. 组织仓库真实创建与只读仓库/403 权限不足验证。
5. 程序化撤销授权：Device Flow 桌面端无 Client Secret，按设计只能引导用户到 GitHub 设置。
6. 绑定流程当前针对已选本地工作区，不包含“从 GitHub 克隆到新目录”的云端克隆 UI。
7. 仓库列表每类 API 最多 1000 条；极大账号需要后续优化。

## 8. 已知风险

- 未配置 `GITHUB_APP_CLIENT_ID` 时 GitHub 功能不可用；这是显式配置错误，不会伪造成功。
- GitHub App 安装与用户授权分离；未安装时只能看到有限资源。
- 私有仓库访问依赖 App 安装范围；用户可能授权了账号但未选择目标仓库。
- 真实 Git HTTPS 已用 User Access Token 验证；Installation Token/Private Key 未使用。
- Token 刷新轮换存在极端崩溃窗口；已采用“先 Refresh 后 Access”降低风险。
- 绑定使用仓库 `clone_url`；若 GitHub 返回非 HTTPS 或异常 URL，绑定会拒绝。
- 本地测试使用绝对路径 remote 仅限调试构建，发布版默认拒绝。
- 真实多账号隔离、自然过期与撤销授权仍待验证。

## 9. 下一步（M5.2-C / 验收）

1. 保留 `GITHUB_APP_CLIENT_ID` 配置；真实测试已通过，不需要 Client Secret/Private Key。
2. 补测自然过期、撤销授权、第二真实账号、组织仓库与只读仓库。
3. 进入 M5.2-C 前先补齐 Provider Trait/Registry，再实现 Gitee OAuth Broker。
4. 保留两个真实测试仓库；如用户要求删除，另行确认后手动清理。
