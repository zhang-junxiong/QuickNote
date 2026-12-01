# QuickNote M5.2-B.2 报告 — GitHub 阶段收尾、架构整理与多账号补测

- 日期：2026-11-21
- 阶段：M5.2-B.2
- 基线：M5.2-B.1 commit `30a6538`
- 范围：文档统一、第二真实账号补测条件检查、权限边界、Token 生命周期测试、Provider 抽象准备
- 结论：**文档与 Token 生命周期补测完成；真实第二账号/权限边界因条件不足标记 NOT_TESTED；Provider 只输出迁移计划，未重构 GitHub 功能。**

## 1. 文档统一

| 文档 | 处理 |
|---|---|
| `docs/M5_2_B_REPORT.md` | 修正“真实 GitHub 未执行”的旧结论；B001–B018 更新为真实结果；保留 Mock 与真实分栏 |
| `docs/M5_2_PROVIDER_ARCHITECTURE.md` | 保留原架构；补充 M5.2-B 实现状态与迁移计划引用 |
| `docs/M5_2_ACCOUNT_DATA_MODEL.md` | 保持实际实现字段；未改数据格式 |
| `docs/M5_2_SECURITY_DESIGN.md` | 更新真实 Git HTTPS 已通过；保留自然过期/撤销未验证 |
| `docs/M5_2_B1_REAL_GITHUB_ACCEPTANCE.md` | 保留原始真实验收结果；测试数更新为 126 |
| `docs/IPC_CONTRACT.md` | 云端命令与 DTO 已记录；无接口变更 |
| `docs/ARCHITECTURE.md` | 云端账户章节已记录；无架构变更 |
| `CHANGELOG.md` | 记录 GitHub 远端 URL 修复与真实测试 |
| `.ai/PROJECT_STATE.md` | 更新真实状态、决策、风险与记录 |
| `.ai/TASKS.md` | B.1 真实项完成；B.2 新增收尾项 |

**保留：** 原始 M5/M5.1/M5.2-A/M5.2-B/M5.2-B.1 报告未被删除或覆盖。

## 2. 真实多账号补测

**状态：NOT_TESTED。**

原因：当前只提供/授权了一个真实 GitHub 账号（`zhang-junxiong`），没有第二个独立测试账号。

已完成的替代验证（Mock，不作为真实结论）：

- Mock E2E 中创建两个账号（id 42/43），账号列表同时存在。
- 重复登录同一账号更新原账号，不重复创建。
- 两账号独立 Vault 条目与刷新锁。
- 工作区绑定固定 accountId，切换 UI 当前账号不改变已有绑定。

真实待验证：

1. 两个真实账号同时存在。
2. 分别获取各自仓库。
3. 两个工作区绑定不同账号。
4. 分别同步。
5. 切换 UI 账号后原工作区仍用原账号。
6. Token 不串用。
7. 退出一个账号不影响另一个。

## 3. 权限边界测试

**真实状态：NOT_TESTED。**

| 场景 | 状态 | 原因 |
|---|---|---|
| 只读仓库不能绑定 | **NOT_TESTED** | 真实测试仓库均为 admin/push；无只读独立仓库 |
| 无写入权限 Push 被拒绝 | **NOT_TESTED** | 无只读仓库/第二账号 |
| App 未安装提示 | **NOT_TESTED** | App 已安装；卸载会中断现有真实验收 |
| 仓库移出 App 授权范围后停止同步 | **NOT_TESTED** | 需用户在 GitHub 调整安装范围 |
| 撤销授权后 needs_reauth | **NOT_TESTED** | 撤销会破坏当前真实账号，留待用户明确操作 |

代码保护（静态检查）：

- `RepositoryInfo::writable() == Some(false)` 时 `cloud_bind_workspace` 返回 `CLOUD_REPO_PERMISSION_DENIED`。
- UI 对 `permissions.push === false` 禁用“选择绑定”。
- `permissions == null` 时不推断可写，绑定后通过首次 Fetch/Push 验证。
- 同步命令无权限时由 Git/HTTP 错误映射为用户可理解错误。

## 4. Token 生命周期测试

| 场景 | 状态 | 说明 |
|---|---|---|
| 立即刷新轮换（真实） | **PASS** | M5.2-B.1：真实 Refresh、新 Token API/Git、旧 Token 401 |
| 刷新网络异常 | **PASS（单元）** | 新测试：`CloudNetworkError`，旧 Refresh 保留，账号保持 `active` |
| `invalid_grant` | **PASS（单元）** | 新测试：标记 `needs_reauth`，返回 `CLOUD_AUTH_REQUIRED` |
| Vault 写入失败 | **PASS（单元）** | 新测试：返回错误并标记 `needs_reauth`，不使用未保存 Token |
| 两个同步请求同时刷新 | **PASS（单元）** | 新测试：账号级 single-flight，两个调用得到同一新 Token |
| 刷新过程中应用异常退出 | **NOT_TESTED** | 进程崩溃难以安全模拟；设计为“先 Refresh 后 Access”，失败需重新登录 |
| 自然等待 8 小时过期 | **NOT_TESTED** | 已通过立即轮换验证同一代码路径 |

### 4.1 发现并修复

- `AccountStatus` 原使用 `rename_all = "lowercase"`，序列化为 `needsreauth`，与前端/设计要求的 `needs_reauth` 不一致。已改为 `snake_case` 并新增序列化测试。
- Vault 写入失败原先只返回错误，不标记 `needs_reauth`。已改为写入失败时标记 `needs_reauth`，避免继续使用未安全保存的 Token。

## 5. Provider 抽象准备

输出：`docs/M5_2_PROVIDER_MIGRATION_PLAN.md`。

结论：

- 当前 `CloudService` 同时承担账号、GitHub API、刷新、仓库、绑定与同步凭据解析，职责过多。
- 目标接口：`AccountProvider`、`RepositoryProvider`、`GitCredentialProvider`、`ProviderRegistry`、`CredentialService`、`RepositoryService`。
- GitHub 实现将包装为 `GitHubProvider`；Gitee 不复制 GitHub 逻辑。
- `Git Sync Engine` 继续只接收 `GitAuth`。
- PAT 作为独立 `ManualPatCredentialProvider`，不混入 OAuth Provider。
- **本阶段未重构代码**；迁移在 M5.2-C 前分步执行，每步跑全量回归。

## 6. 测试结果

### 6.1 Mock / 自动化

| 检查 | 结果 |
|---|---|
| `cargo fmt --all` | 通过 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `cargo test` | **126/126 通过** |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过 |
| `npm run test` | 通过（63 项） |
| Mock E2E `test:e2e:m5.2b` | **13/13 通过** |
| 全量 E2E `test:e2e` | **123/123 通过**（M1 10、M2 19、M3 48、M5 22、M4 24） |
| `npm run tauri build` | 通过；NSIS **5.11 MiB** |

### 6.2 真实 GitHub

| 项目 | 结果 |
|---|---|
| Device Flow / 用户资料 / 安装 / 仓库列表 | **PASS**（M5.2-B.1） |
| 个人私有仓库创建 | **PASS** |
| Git Clone/Fetch/Push（User Access Token） | **PASS** |
| Token 立即刷新 + 刷新后 Git | **PASS** |
| App 内真实同步 | **PASS** |
| 第二真实账号 / 只读仓库 / App 未安装 / 撤销授权 / 自然过期 | **NOT_TESTED** |

真实与 Mock 结果分开记录，未把 Mock 结果写成真实通过。

## 7. 未完成事项

1. 第二个真实 GitHub 账号的多账号隔离。
2. 只读仓库、无写入权限、App 未安装、授权范围移除、撤销授权。
3. 自然等待 8 小时 Token 过期。
4. 刷新过程中进程崩溃的恢复验证。
5. Provider Trait/Registry 的代码迁移（计划已完成，实施留到 M5.2-C 前）。
6. 从 GitHub 克隆到新目录的云端克隆 UI。
7. 组织仓库创建。

## 8. 已知风险

- 真实权限边界与多账号尚未验证，当前只有单账号可写仓库的真实证据。
- `AccountStatus` 修复只影响 `needs_reauth` 序列化；旧数据若已写入 `needsreauth`，读取会失败并可能被默认处理。当前未发现旧数据。
- Vault 写入失败会标记重新授权；用户需要重新登录，但本地笔记不受影响。
- Device Flow 桌面端仍无法程序化撤销授权。
- 真实测试仓库保留，未删除；后续清理需用户确认。

## 9. 下一阶段建议

1. 用户提供第二个独立 GitHub 测试账号与只读测试仓库后，补测多账号与权限边界。
2. 执行 Provider 迁移计划步骤 1–3（Trait、GitHub 适配器、CredentialService/RepositoryService 拆分），保持命令/DTO 不变。
3. 之后再开始 M5.2-C Gitee OAuth Broker。
