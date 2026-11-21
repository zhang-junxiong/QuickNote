# QuickNote M5.2-B.1 真实 GitHub 授权与 Git HTTPS 验收报告

- 日期：2026-11-21
- 阶段：M5.2-B.1
- 基线：M5.2-B commit `43e7982` + 真实环境修复
- 测试账号：`zhang-junxiong`（GitHub）
- 测试 App：`QuickNote-Test`（Device Flow）
- 说明：本报告只记录真实 GitHub 结果；Mock 结果单独列出，不混用。

## 1. Mock 测试结果（不作为真实结论）

| 项目 | 结果 |
|---|---|
| `cargo test` | **121/121 通过**（含 12 项云端） |
| `npm run test:e2e:m5.2b` | **13/13 通过**（Mock GitHub + 本地 bare remote） |
| `npm run test:e2e` | **123/123 通过**（M1 10、M2 19、M3 48、M5 22、M4 24） |
| 发布版 M5 E2E | **22/22 通过** |
| 发布版构建 | NSIS **5.11 MiB** |

## 2. 真实 Device Flow 结果

| 检查 | 状态 | 证据 |
|---|---|---|
| `GITHUB_APP_CLIENT_ID` 配置 | **PASS** | 用户环境变量存在（长度 20，未输出值）；发布版可读取 |
| GitHub App Device Flow 启用 | **PASS** | 成功获取 `device_code`、`user_code`、`verification_uri`、`interval` |
| 独立脚本 Device Flow 授权 | **PASS** | 用户完成授权；获得 Access/Refresh Token |
| QuickNote 发布版 Device Flow 授权 | **PASS** | 授权码显示、轮询成功，账号 `zhang-junxiong` 出现在账号列表 |
| 用户资料 | **PASS** | `GET /user`：id `105429792`，login `zhang-junxiong` |
| Token 写入 Windows Credential Manager | **PASS** | `cmdkey /list` 存在 `<uuid>:access.QuickNote.Cloud` 与 `<uuid>:refresh.QuickNote.Cloud` |
| 账号列表 | **PASS** | 状态 `active`，显示 Token 过期时间 |
| Token 返回前端 | **PASS（代码/UI）** | DTO 不含 Token；前端仅显示账号元数据 |

## 3. 真实 GitHub API 结果

| API | 状态 | 结果 |
|---|---|---|
| `GET /user` | **PASS** | `200`，`zhang-junxiong` |
| `GET /user/installations` | **PASS** | `200`，1 个安装 |
| `GET /user/installations/{id}/repositories` | **PASS** | `200`，包含 `quicknote-oauth-test` |
| `GET /user/repos` | **PASS** | `200`，账号可访问 2–3 个仓库 |
| `GET /repos/{owner}/{repo}` | **PASS** | `200`，默认分支 `main`，`private=true`，`permissions.admin/push/pull=true` |
| `POST /user/repos`（独立脚本） | **PASS** | `201`，`zhang-junxiong/quicknote-m5-2b1-1795246628713`，私有，`main` |
| `POST /user/repos`（QuickNote App 内） | **PASS** | `201`，`zhang-junxiong/quicknote-m5-2b1-app-1795246790361`，私有，`main` |
| 私有仓库访问 | **PASS** | 安装仓库与用户仓库均返回私有测试仓库 |
| 仓库写权限 | **PASS** | `permissions.push=true`；真实 Push 成功 |
| 默认分支 | **PASS** | 两个新仓库均为 `main` |
| 创建权限 | **PASS** | 个人私有仓库创建成功 |
| 分页 | **NOT_TESTED** | 账号仓库数量 < 100；代码支持最多 10 页 × 100 |
| Token 失效 | **PASS（轮换后旧 Token）** | 刷新后旧 Access Token 请求 `GET /user` 返回 `401` |
| 403/只读仓库权限不足 | **NOT_TESTED** | 测试仓库均为可写；未构造只读仓库 |

## 4. 真实 Git Clone / Fetch / Push 结果

| 操作 | 状态 | 说明 |
|---|---|---|
| Git HTTPS Clone（User Access Token） | **PASS** | 使用 `x-access-token` + User Access Token；克隆后 `README.md` 存在 |
| Git HTTPS Fetch（User Access Token） | **PASS** | 退出码 0 |
| Git HTTPS Push（User Access Token） | **PASS** | 首次推送成功；独立测试仓库收到提交 |
| 刷新后 Git Push | **PASS** | 使用轮换后的新 Access Token 再次 Push 成功 |
| QuickNote App 内首次同步（真实 GitHub） | **PASS** | 预览列出本地新增；同步结果“新增 2 · 推送 2”；再次预览 0 变更 |
| Token 进入 Git URL | **PASS（代码）** | 未使用带 Token 的 URL；子进程使用 `http.extraHeader` 环境变量 |
| Token 进入 argv | **PASS（代码）** | Git 命令参数不含 Token |
| Installation Access Token | **未使用** | User Access Token 已满足 Clone/Fetch/Push |
| Private Key | **未使用** | 未生成 JWT、未申请 Installation Token |

### 4.1 发现并修复的真实问题

**现象：** 真实 GitHub 绑定后，同步预览显示“无法连接远端仓库：仅支持 gitee.com 仓库地址”，无法预览/执行。

**原因：** M5 的 `validate_remote_url` 仅允许 Gitee；`preview`、`execute` 与 `remote_info` 直接复用它。

**修复：**

- `git/sync.rs` 新增 `validate_sync_remote_url`：允许 Gitee/GitHub HTTPS（调试构建仍允许本地测试远端）。
- `preview`、`execute`、`remote_info` 改用该函数；Gitee 配置校验仍保持只允许 Gitee。
- 新增单元测试 `validates_sync_remote_urls`。
- 重新构建发布版并复测：真实 GitHub 同步预览、首次同步、同步后预览全部通过。

**未修改** M5 的 fetch/merge/push/冲突/删除算法。

## 5. 真实 Token 刷新结果

| 检查 | 状态 | 说明 |
|---|---|---|
| Access Token 有效期 | **PASS（读取）** | GitHub 返回 `expires_in=28800`（8 小时） |
| Refresh Token 有效期 | **PASS（读取）** | `refresh_token_expires_in=15638400`（约 6 个月） |
| Refresh Token 轮换 | **PASS** | 真实刷新返回新 Access/Refresh Token |
| 旧 Access Token 失效 | **PASS** | 刷新后旧 Token `GET /user` → `401` |
| 刷新后 API 请求 | **PASS** | 新 Token `GET /user` → `200` |
| 刷新后 Git 操作 | **PASS** | 新 Token Push 成功 |
| 自然等待 8 小时到期 | **NOT_TESTED** | 未等待自然过期；通过立即轮换验证了相同代码路径 |
| Refresh 失败处理 | **NOT_TESTED** | 未构造真实 invalid_grant/网络失败 |
| 撤销授权后的状态 | **NOT_TESTED** | 未在 GitHub 设置中撤销，避免影响后续测试 |

## 6. GitHub 权限验证

| 权限 | 结果 |
|---|---|
| Metadata Read | **PASS** | 可读取用户、安装、仓库元数据 |
| Contents Read & Write | **PASS** | Clone/Fetch/Push 成功 |
| Repository creation Write | **PASS** | 创建个人私有仓库成功 |
| 安装检测 | **PASS** | `/user/installations` 返回 1 个安装 |
| 私有仓库可见性 | **PASS** | 安装仓库中包含私有 `quicknote-oauth-test` |
| 组织仓库创建 | **NOT_TESTED** | 未使用组织账号/组织安装 |
| 只读仓库拒绝 | **NOT_TESTED** | 未构造只读测试仓库 |

未申请 Administration 全权限；未使用 Private Key；未创建 Installation Token。

## 7. 安全检查

| 检查 | 状态 | 证据 |
|---|---|---|
| Token 不进入 `accounts.json` | **PASS** | 文件内容不含 `ghu_`/`ghr_`/`gho_` |
| Token 不进入绑定 JSON | **PASS** | 绑定文件仅含仓库元数据与 URL |
| Token 不进入日志 | **PASS** | `quicknote.log` 不含 Token 前缀 |
| Token 不进入 Git URL | **PASS（代码/脚本）** | 使用 `http.extraHeader` 环境变量 |
| Token 不进入 argv | **PASS（代码/脚本）** | Git 参数数组不含 Token |
| Token 不返回前端 | **PASS（代码）** | DTO 无 Token 字段 |
| Private Key 不进入客户端 | **PASS** | 未使用 Private Key |
| 账号间凭据不串用 | **PASS（Mock）/ NOT_TESTED（真实多账号）** | 真实环境仅一个 GitHub 账号；Mock 已验证两账号隔离 |
| Git 危险命令 | **PASS** | 未使用 force push / reset --hard / clean -fd |
| 测试仓库内容 | **PASS** | `quicknote-oauth-test` 仅读取，未修改 |
| 用户密码/Token 索取 | **PASS** | 未索取；用户仅在 GitHub 官方页面授权 |

## 8. Installation Token 是否必要

**不必要。**

- GitHub App User Access Token + `x-access-token` 已完成真实 Clone/Fetch/Push。
- 未使用 Installation Access Token、Private Key 或 JWT。
- 当前方案不需要把 PEM 私钥放入 EXE、源码、日志或配置。

如果未来需要：
- 组织级自动化、长期后台任务或无法使用 User Token 的场景，再评估 Installation Token。
- 届时优先方案是独立 Credential Broker 持有 Private Key（方案 B），而不是把私钥放入客户端。

## 9. 是否需要 Credential Broker

**GitHub：不需要。**

- Device Flow 无 Client Secret、无 Private Key。
- Refresh 不需要 Client Secret（Device Flow Token）。

**Gitee：仍然需要**（M5.2-C 范围），因为 Gitee 授权码换 Token 需要 Client Secret，桌面端不能安全保存。

## 10. 下一阶段建议

1. 保留当前 GitHub User Access Token + M5 同步方案；不引入 Private Key/Installation Token。
2. 补充真实测试：
   - 自然等到 Access Token 8 小时过期后的自动刷新。
   - 在 GitHub 设置中撤销授权后的 `needs_reauth` 提示。
   - 第二个真实 GitHub 账号的多账号隔离。
   - 组织仓库创建与只读仓库拒绝。
3. 将本次发现的 `validate_sync_remote_url` 修复纳入 M5.2-B 报告与 CHANGELOG。
4. M5.2-C 前先补齐 Provider Trait/Registry，再实现 Gitee OAuth Broker。
5. 测试仓库保留：
   - `zhang-junxiong/quicknote-m5-2b1-1795246628713`
   - `zhang-junxiong/quicknote-m5-2b1-app-1795246790361`
   如用户要求清理，需另行确认后手动删除。

## 11. 真实环境截图

- `.screenshots/m5_2b1-real-account.png`：真实 GitHub 账号已连接。
- `.screenshots/m5_2b1-real-repositories.png`：真实仓库列表（含私有测试仓库）。
- `.screenshots/m5_2b1-real-preview.png`：真实 GitHub 绑定的同步预览。
- `.screenshots/m5_2b1-real-sync.png`：真实 GitHub 首次同步结果。

## 12. 最终结论

| 项目 | 结论 |
|---|---|
| GitHub Device Flow | **PASS（真实）** |
| 真实用户资料 | **PASS** |
| App 安装检测 | **PASS** |
| 私有仓库访问 | **PASS** |
| 私有仓库创建（个人） | **PASS** |
| Git HTTPS Clone/Fetch/Push | **PASS（User Access Token）** |
| Token 刷新轮换 | **PASS（立即轮换验证）** |
| 刷新后 Git 操作 | **PASS** |
| App 内真实同步 | **PASS** |
| Installation Token / Private Key | **不需要** |
| 真实多账号隔离 | **NOT_TESTED**（Mock 已验证） |
| 自然过期 / 撤销授权 | **NOT_TESTED** |

M5.2-B.1 真实 GitHub 核心验收通过；未开始 Gitee OAuth，未修改 M5 同步算法。
