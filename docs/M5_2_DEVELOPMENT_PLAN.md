# QuickNote M5.2 云端账户开发计划

- 日期：2026-11-21
- 阶段：M5.2-A 计划（不实现代码）
- 前提：M5 同步逻辑冻结；M5.2 只改变“凭据来源”和“账号/仓库选择”，不改变 fetch/merge/push/冲突处理
- PAT：永久保留兼容模式

## 1. 阶段划分

| 阶段 | 目标 | 代码范围 | 退出条件 |
|---|---|---|---|
| M5.2-A（本阶段） | 可行性、架构、数据模型、安全设计、API 矩阵 | 仅文档 | 用户审核通过 |
| M5.2-B | GitHub App Device Flow + 仓库列表/创建 + 绑定 + Git HTTPS | 新增 `cloud/`、命令、设置 UI | 测试 GitHub App 真实授权、Clone/Fetch/Push、刷新、私有仓库创建 |
| M5.2-C | Gitee OAuth Broker + 仓库列表/创建 + PAT 回退 | 新增 Gitee Provider、Broker 客户端 | Broker 部署完成；真实授权与仓库 API 验证 |
| M5.2-D | 多账号 UI、账号切换、仓库选择器、绑定管理 | 前端 + 命令 | 两个账号/两个工作区隔离验证 |
| M5.2-E | PAT 迁移、安全审计、E2E、文档、回归 | 全量 | 安全清单通过；M1–M5 回归通过 |

> 不设时间估算；按退出条件推进。每个阶段结束更新 `.ai/PROJECT_STATE.md` 与 `.ai/TASKS.md`。

## 2. M5.2-A：验证与设计（当前）

交付：

- `docs/M5_2_OAUTH_FEASIBILITY.md`
- `docs/M5_2_PROVIDER_ARCHITECTURE.md`
- `docs/M5_2_ACCOUNT_DATA_MODEL.md`
- `docs/M5_2_SECURITY_DESIGN.md`
- `docs/M5_2_DEVELOPMENT_PLAN.md`
- `docs/M5_2_API_MATRIX.md`

需要用户完成的最小操作（不提供 Token）：

1. 创建 Gitee 测试 OAuth 应用（回调 `http://127.0.0.1:18231/callback`），保留 Client ID/Secret。
2. 创建 GitHub 测试 App：启用 Device Flow；权限 Metadata Read、Contents Read & Write、Repository creation Write；记录 Client ID。
3. 创建两个私有测试仓库（Gitee/GitHub）。
4. 准备仅含假数据的测试笔记目录。
5. 验证后撤销测试授权并删除测试仓库。

## 3. M5.2-B：GitHub 先行

### 3.1 范围

- `cloud/provider/*` Trait 与 Registry。
- `cloud/vault/windows.rs`：Windows Credential Manager 读写。
- `cloud/account/*`：AccountService、登录会话、刷新单飞。
- `cloud/github/device_flow.rs`：Device Flow。
- `cloud/github/api.rs`：用户资料、安装列表、仓库列表/详情/创建。
- `cloud/github/git.rs`：`x-access-token` 凭据。
- `cloud/repository/*`：RepositoryService、绑定。
- 新命令：
  - `cloud_list_providers`
  - `cloud_begin_login(provider)`
  - `cloud_poll_login(sessionId)`
  - `cloud_cancel_login(sessionId)`
  - `cloud_list_accounts`
  - `cloud_logout(accountId)`
  - `cloud_list_repositories(accountId, ownerType, page)`
  - `cloud_create_repository(accountId, request)`
  - `cloud_bind_workspace(accountId, repository, branch)`
  - `cloud_unbind_workspace(workspaceHash)`
  - `cloud_get_binding(workspaceHash)`
- 前端：
  - 设置/同步中心“云端账户”区域。
  - Device Code 对话框（复制、打开浏览器、倒计时、取消）。
  - 仓库选择器（个人/组织、私有、默认分支、只读标记）。
  - 创建私有仓库对话框。
  - 绑定状态与凭据模式展示。

### 3.2 不改动

- `git/sync.rs` 的同步算法。
- `sync_preview` / `sync_execute` 的签名。
- 冲突中心、删除传播、历史格式（可向后兼容增加字段）。
- M5 PAT 配置与命令。

### 3.3 测试

| 类型 | 内容 |
|---|---|
| 单元 | state/PKCE、Token 过期、单飞刷新、Vault、绑定唯一性 |
| Mock HTTP | Device Flow 轮询（pending/slow_down/expired/denied）、401/403/404/429/5xx |
| 集成 | 本地 bare remote + 假凭据，确认同步引擎行为不变 |
| 真实沙箱 | 用户测试 App + 测试仓库：授权、列表、创建私有仓库、Clone/Fetch/Push、刷新后继续同步 |
| 安全 | 日志/JSON/argv/URL 不含 Token；撤销后提示重新登录 |
| E2E | 登录（Mock 或测试 App）、仓库列表、创建、绑定、同步预览/执行 |

### 3.4 退出条件

- GitHub App 真实授权成功，Token 自动刷新可用。
- Clone/Fetch/Push 在 Token 过期前、刷新后均成功。
- 软件内创建个人私有仓库成功；组织仓库在具备权限时成功。
- 未安装 App 时给出明确安装引导。
- 所有安全断言通过。
- M5 全量回归通过。

## 4. M5.2-C：Gitee Broker

### 4.1 范围

- `cloud/gitee/oauth.rs`：Broker 客户端（start/exchange/refresh/revoke）。
- `cloud/gitee/api.rs`：用户资料、个人/组织仓库、仓库详情、创建私有仓库。
- `cloud/gitee/git.rs`：OAuth Token 或 PAT 凭据。
- Gitee 绑定与 PAT 回退。
- 前端：Gitee 登录按钮、Broker 等待页、仓库选择/创建。

### 4.2 前置验证（必须先完成）

1. Gitee OAuth 真实授权与 Refresh。
2. OAuth Access Token 是否可用于 Git HTTPS。
3. 本地回调地址是否被 Gitee 允许（若不用 Broker 回调）。
4. 个人/组织私有仓库创建、默认分支、权限字段。
5. Gitee 撤销授权方式。

### 4.3 分支策略

- **如果 OAuth Token 可用于 Git HTTPS**：统一使用 OAuth Token，PAT 作为回退。
- **如果不可用**：OAuth 只用于账户/仓库 API；Git 同步要求用户额外配置 PAT，UI 明确提示“Git 凭据使用私人令牌”。
- **如果 Broker 未就绪**：Gitee 继续只支持 M5 PAT，不阻塞 GitHub 功能。

### 4.4 退出条件

- Broker 端到端授权成功，Token 不进入 EXE/日志/JSON。
- 仓库列表、创建私有仓库、默认分支读取成功。
- Git 同步在选定凭据模式下成功，失败提示可理解。
- 撤销/过期/权限不足路径有测试。
- M5 PAT 回归通过。

## 5. M5.2-D：多账号与 UI

### 5.1 范围

- 账号列表：平台、登录名、状态、过期时间、最后使用时间。
- 多账号登录/切换/退出。
- 工作区绑定管理：
  - 显示当前绑定账号/平台/仓库/分支。
  - 更换绑定（不自动迁移笔记）。
  - 解绑（保留 `.git` 与笔记）。
- 仓库选择器：
  - 个人/组织分组、分页、搜索（若 API 支持）。
  - 只读仓库标注；不可写仓库禁止绑定。
- 创建仓库：
  - 名称校验、私有固定、默认分支 `main`、归属选择。
  - 创建成功后自动刷新列表并可选绑定。

### 5.2 退出条件

- 账号 A/B 分别绑定工作区 A/B，Token 不串用。
- 删除账号前有绑定检查。
- 多账号 UI 无 Token 明文。
- 切换账号不影响已有绑定。
- 全部错误码有中文提示。

## 6. M5.2-E：兼容、审计与发布准备

- M5 PAT 迁移：旧配置自动生成 PAT 绑定；不改 `config.json` 既有字段。
- 安全审计：按 `M5_2_SECURITY_DESIGN.md` 清单逐项验证。
- 测试：
  - 单元/集成/E2E/真实沙箱。
  - 刷新轮换、崩溃窗口、撤销、权限不足、限流。
  - M1–M5 全量回归。
- 文档：
  - 更新 `GITEE_USER_GUIDE.md`、`IPC_CONTRACT.md`、`DATA_MODEL.md`、`ARCHITECTURE.md`。
  - 新增云端账户用户指南（M5.2-E）。
- 发布开关：
  - `cloudAccountsEnabled=false` 默认关闭，逐步开启。
  - Provider 级开关：`giteeOAuthEnabled`、`githubAppEnabled`。
  - 关闭时回退 PAT，不影响同步。

## 7. 测试矩阵

| 场景 | 单元 | Mock HTTP | 本地 Git | 真实沙箱 | E2E |
|---|---|---|---|---|---|
| 设备码登录成功 | ✓ | ✓ | — | ✓ | ✓ |
| 用户取消/超时 | ✓ | ✓ | — | ✓ | ✓ |
| state 不匹配 | ✓ | ✓ | — | — | — |
| Token 刷新成功 | ✓ | ✓ | — | ✓ | ✓ |
| Refresh 轮换 | ✓ | ✓ | — | ✓ | — |
| Refresh 失败 → 重新登录 | ✓ | ✓ | — | ✓ | ✓ |
| 仓库列表（个人/组织） | — | ✓ | — | ✓ | ✓ |
| 创建私有仓库 | — | ✓ | — | ✓ | ✓ |
| 绑定/解绑 | ✓ | — | ✓ | ✓ | ✓ |
| Clone/Fetch/Push | — | — | ✓ | ✓ | ✓ |
| Token 过期后同步 | — | ✓ | ✓ | ✓ | ✓ |
| 权限不足 | — | ✓ | ✓ | ✓ | ✓ |
| 多账号隔离 | ✓ | — | ✓ | ✓ | ✓ |
| PAT 兼容 | ✓ | — | ✓ | ✓ | ✓ |
| Token 不泄露 | ✓ | — | — | ✓ | ✓ |

## 8. 风险与决策点

| 决策点 | 影响 | 建议 |
|---|---|---|
| Gitee 是否使用 Broker | 决定 Gitee OAuth 能否落地 | 先做 GitHub；Gitee 等 Broker 就绪 |
| Gitee OAuth Token 是否可用于 Git | 决定是否统一凭据 | 先实测；否则 OAuth API + PAT Git |
| GitHub App 安装引导方式 | 影响私有仓库可见性 | 登录后检测 installations，提供安装按钮 |
| 是否支持程序化撤销 | 需要 Secret 或 Broker | 桌面端引导网页撤销；Broker 可选 |
| 多账号 UI 复杂度 | 影响设置页结构 | 先做账号列表 + 绑定，再做仓库搜索 |
| 是否引入 Broker 运维 | 长期成本 | 无状态 Broker 优先；明确隐私与保留策略 |

## 9. 回滚方案

- 关闭 `cloudAccountsEnabled`：UI 隐藏云端账户，继续 PAT。
- 删除 `%APPDATA%\QuickNote\cloud\`：移除账号与绑定元数据，不影响笔记与 `.git`。
- 删除 Credential Manager `QuickNote.Cloud` 条目：清除 Token。
- 不修改 Git 历史、不删除工作区、不执行 force push。

## 10. 完成定义

M5.2 完成需同时满足：

1. GitHub App 与 Gitee（若 Broker 就绪）真实授权可用。
2. 仓库列表、创建私有仓库、绑定、同步形成闭环。
3. Token 刷新、轮换、撤销、过期路径有测试。
4. 多账号隔离与 PAT 兼容通过。
5. 安全清单全部通过。
6. M1–M5 回归通过。
7. 用户明确验收并决定是否进入 M6。
