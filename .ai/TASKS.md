# QuickNote 任务清单

状态定义：`[ ]` 未开始；`[-]` 进行中；`[x]` 已完成；`[!]` 阻塞/需决策。

## M0 — 技术验证（已完成）

- [x] M0-01 检查本机开发环境与版本
- [x] M0-02 建立最小 Tauri 2 + Vue 3 + TypeScript 项目
- [x] M0-03 验证 WebView2 中编辑器渲染
- [x] M0-04 验证中文 IME 输入、光标、撤销/重做
- [x] M0-05 验证 Markdown 序列化与反序列化往返
- [x] M0-06 验证图片粘贴和相对路径资源保存
- [x] M0-07 验证源码模式切换
- [x] M0-08 验证全局快捷键注册、冲突和注销
- [x] M0-09 验证独立快速记录窗口与主窗口协调
- [x] M0-10 验证系统托盘、关闭窗口与退出行为
- [x] M0-11 验证 Git CLI 安全调用与错误分类
- [x] M0-12 验证 Windows 凭据存储方案
- [x] M0-13 输出技术验证报告和最终选型建议

## M0.5 — Markdown 编辑器专项验证（已完成）

- [x] M0.5-01 建立独立 Milkdown/ProseMirror PoC
- [x] M0.5-02 建立独立 CodeMirror 6 + 行内渲染 PoC
- [x] M0.5-03 使用同一 24 个 Markdown 样本逐项对比
- [x] M0.5-04 验证硬换行、缩进代码、引用式链接、表格对齐、空行、任务列表、嵌套引用
- [x] M0.5-05 真人中文 IME、光标、撤销/重做实测
- [x] M0.5-06 图片粘贴、相对路径、100KB/1MB 性能
- [x] M0.5-07 输出 Phase 0.5 报告与截图/日志
- [x] M0.5-08 用户审核并冻结 CodeMirror 6 作为正式编辑器内核

## M0.6 — CodeMirror 6 编辑体验深化验证（已完成）

- [x] M0.6-01 表格 Widget、单元格编辑、Tab/Shift+Tab、增删行列
- [x] M0.6-02 图片 Widget、粘贴、拖放、尺寸、安全资源协议
- [x] M0.6-03 代码块高亮、语言标识、复制、块内编辑
- [x] M0.6-04 行内渲染与光标/选区/IME/撤销交互
- [x] M0.6-05 24 样本、1MB、大量表格/图片、DPI 性能验证
- [x] M0.6-06 输出 Phase 0.6 报告与证据

## M1 — 工程初始化（已完成，等待用户验收）

- [x] M1-01 建立正式仓库骨架
- [x] M1-02 配置 TypeScript strict、ESLint、Prettier
- [x] M1-03 配置 Rust fmt、Clippy、测试
- [x] M1-04 建立前后端命令契约（`docs/IPC_CONTRACT.md`）
- [x] M1-05 建立统一错误类型和日志脱敏
- [x] M1-06 配置 CI 基础检查脚本（npm run check；CI 平台未接入）
- [x] M1-07 建立 Vue 3 前端骨架、路由、Pinia、UI 骨架
- [x] M1-08 引入 CodeMirror 6 正式依赖与 Editor Adapter（只读挂载）
- [x] M1-09 建立 Rust 模块结构、原子写入、路径校验、Git 运行器、凭据接口
- [x] M1-10 建立测试体系：Vitest、Rust tests、CDP 前后端通信测试
- [x] M1-11 执行 typecheck/lint/test/fmt/clippy/build 并生成 NSIS
- [x] M1-12 更新状态文档、接口契约与 M1 报告
- [x] M1-13 用户审核 M1 交付并确认进入 M2

## M2 — 本地笔记核心（已完成）

- [x] M2-01 首次启动选择笔记根目录
- [x] M2-02 读取目录与文件列表
- [x] M2-03 新建、打开、重命名、移动笔记
- [x] M2-04 安全删除与回收站
- [x] M2-05 自动保存和保存状态
- [x] M2-06 崩溃恢复草稿
- [x] M2-07 标题/正文搜索
- [x] M2-08 最近编辑、置顶
- [x] M2-09 文件夹管理（浏览、展开/收起、筛选；创建/删除文件夹不在 M2 范围）

## M2 补充任务

- [x] M2-10 工作区只读预览与确认后切换
- [x] M2-11 revision 校验、文件写锁、原子写入与串行保存队列
- [x] M2-12 外部修改轮询、冲突横幅、载入磁盘版本/另存副本
- [x] M2-13 中文搜索索引、增量刷新与损坏重建
- [x] M2-14 1MB 文档、中文路径、长路径、文件名冲突测试
- [x] M2-15 M2 报告、IPC 契约、状态与 CHANGELOG 更新

## M3 — 编辑器完善（已完成）

- [x] M3-01 所见即所得编辑（行内标题、强调、删除线、行内代码、引用）
- [x] M3-02 源码模式（Compartment 切换，保留撤销历史）
- [x] M3-03 标题、列表、引用、任务列表
- [x] M3-04 表格、代码块、链接
- [x] M3-05 图片粘贴与拖放
- [x] M3-06 编辑器快捷键（Tab/Shift+Tab、表格撤销重做、Ctrl+S）
- [x] M3-07 大文档与中文输入稳定性回归（1MB + CDP composition；物理 IME 待人工验收）

## M3 补充任务

- [x] M3-08 表格 block Widget 就地替换源码、单元格编辑、增删行列、对齐、分页
- [x] M3-09 图片 `qnasset` 安全协议、允许工作区内 `../assets`、403/404 校验
- [x] M3-10 代码块语言标识、语法高亮、复制、围栏隐藏与代码内编辑
- [x] M3-11 链接普通点击编辑、Ctrl+点击打开、右键菜单、危险协议拒绝
- [x] M3-12 恢复中心 UI（展示、恢复、删除草稿）
- [x] M3-13 性能：1MB、200 表格、500 图片、长表格分页、长代码块视口
- [x] M3-14 125% / 150% / 200% 缩放验证
- [x] M3-15 发布版 EXE 完整 E2E 48/48
- [x] M3-16 M3 报告、IPC 契约、状态与 CHANGELOG 更新

## M4 — 快速记录和系统集成（已完成）

- [x] M4-01 主窗口内快速新建（工具栏 + Ctrl+N）
- [x] M4-02 全局快捷键设置（默认 Ctrl+Shift+N，可修改、注销、冲突提示）
- [x] M4-03 独立快速记录窗口（复用 CodeMirror 6 与 note-session）
- [x] M4-04 快速记录自动保存至 Inbox（时间戳文件名、保存并继续/关闭）
- [x] M4-05 系统托盘（打开、快速记录、同步占位、退出；左键显示主窗口）
- [x] M4-06 主窗口/快速窗口重复实例协调（复用窗口、单实例、workspace-changed 刷新）
- [x] M4-07 快捷键冲突提示和恢复（SHORTCUT_CONFLICT、恢复旧键、启动状态）
- [x] M4-08 主窗口关闭隐藏到托盘；设置页明确退出
- [x] M4-09 退出协调：所有窗口 flush 成功才退出，失败/8 秒超时阻止
- [x] M4-10 快速窗口关闭前 `flushActiveTableEdit()` + `session.flush()`，失败不关闭
- [x] M4-11 多窗口不同文件并行编辑；同文件旧 revision 写入拒绝
- [x] M4-12 M4 E2E 24 项与 M1–M3 全量回归（101/101）
- [x] M4-13 SVG CSP、200% 缩放、文档命名与图片相对路径规则统一
- [x] M4-14 发布版构建与 M4 E2E 复测
- [x] M4-15 M4 报告、IPC 契约、架构、数据模型、状态与 CHANGELOG 更新

## M5 — Gitee 同步（已完成）

- [x] M5-01 配置远端仓库 URL、用户名、默认分支、设备名称
- [x] M5-02 Token 安全存储（Windows Credential Manager，不进入配置/日志/argv）
- [x] M5-03 首次克隆到空目录（不覆盖已有文件）
- [x] M5-04 本地笔记库初始化 Git（仅经用户确认；空远端可推送初始提交）
- [x] M5-05 同步前保存：主窗口与快速窗口 flush，失败取消同步
- [x] M5-06 同步预览：本地/远端新增、修改、删除、重命名、二进制、冲突
- [x] M5-07 Fetch 与分叉检测（merge-base、ahead/behind、无共同历史阻止）
- [x] M5-08 无冲突合并与普通 Push（仅远端领先 ff；分叉普通 merge）
- [x] M5-09 冲突中心：本地/远端/基础版本、手动合并、保留一方、另存两个文件
- [x] M5-10 删除传播：本地删除与远端删除进入预览，不覆盖本地未提交修改
- [x] M5-11 同步历史与错误提示（最多 50 条，不含正文）
- [x] M5-12 临时 bare remote 自动化测试与真实 Tauri E2E
- [x] M5-13 仓库级互斥、重复点击拒绝、安全阶段取消
- [x] M5-14 同步中心 UI、托盘入口、设置页入口
- [x] M5-15 M5 报告、GIT_SYNC_SPEC、IPC、架构、数据模型、状态与 CHANGELOG 更新

## M5.1 — 真实 Gitee 验收准备与同步安全复核（已完成，等待用户验收）

- [x] M5.1-01 逐项复核 Token、环境变量、状态判断、Push、冲突备份、删除、未跟踪文件、并发、Flush、取消
- [x] M5.1-02 修复 `Authorization: Basic` 脱敏缺口并增加单元测试
- [x] M5.1-03 修复嵌套父仓库误识别（`--show-toplevel` 必须等于工作区根目录）并增加测试
- [x] M5.1-04 本地无提交且远端有内容时增加预览警告并禁止自动同步
- [x] M5.1-05 首次扫描超过 5000 个文件时增加明确提示
- [x] M5.1-06 编写 `docs/M5_1_ACCEPTANCE_PLAN.md`
- [x] M5.1-07 编写 `docs/M5_1_SECURITY_REVIEW.md`
- [x] M5.1-08 编写 `docs/GITEE_USER_GUIDE.md`
- [x] M5.1-09 开发版全量 E2E 123/123、`cargo test` 108 项通过
- [ ] M5.1-10 用户使用真实 Gitee 私有仓库完成人工验收
- [ ] M5.1-11 确认验收结果并决定是否进入 M6

## M5.2 — 云端账户（OAuth）

### M5.2-A 技术验证与架构设计（已完成，等待用户审核）

- [x] M5.2-A-01 Gitee OAuth 授权码、state、Token、Refresh、撤销与 PKCE 调研
- [x] M5.2-A-02 Gitee 仓库 API、个人/组织仓库、创建私有仓库与权限调研
- [x] M5.2-A-03 Gitee Git HTTPS 认证调研（PAT 已确认；OAuth Token 待实测）
- [x] M5.2-A-04 Gitee Client Secret 方案比较（Broker / 本地回调 / 自建应用）
- [x] M5.2-A-05 GitHub App Device Flow、PKCE、Token 刷新与撤销调研
- [x] M5.2-A-06 GitHub App 最小权限、仓库 API 与 Git HTTPS 调研
- [x] M5.2-A-07 统一 Provider 架构设计
- [x] M5.2-A-08 多账号数据模型与 PAT 兼容设计
- [x] M5.2-A-09 安全设计与威胁模型
- [x] M5.2-A-10 开发计划与 API 矩阵
- [x] M5.2-A-11 假凭据端点探测（Gitee 401 invalid_client；GitHub 404）
- [x] M5.2-A-12 更新 PROJECT_STATE 与 TASKS
- [ ] M5.2-A-13 用户审核六份文档并确认架构
- [ ] M5.2-A-14 用户创建独立测试 OAuth App/GitHub App 与测试仓库（不提供 Token）

### M5.2-B GitHub App 落地（已完成自动化/Mock，真实 GitHub 待验证）

- [x] M5.2-B-01 CredentialVault（Windows Credential Manager）
- [x] M5.2-B-02 GitHub Device Flow、账号模型、错误模型
- [x] M5.2-B-03 GitHub Device Flow 登录与轮询
- [x] M5.2-B-04 GitHub 账号资料、安装检测、仓库列表
- [x] M5.2-B-05 创建个人/组织私有仓库
- [x] M5.2-B-06 Git HTTPS 凭据（x-access-token）
- [x] M5.2-B-07 Token 刷新、轮换与单飞
- [x] M5.2-B-08 工作区绑定与同步命令接入
- [x] M5.2-B-09 云端账户、仓库选择、创建仓库、绑定 UI
- [x] M5.2-B-10 单元/Mock 测试（12 项云端 + Mock E2E 13/13）
- [x] M5.2-B-11 M1–M5 全量回归 123/123
- [x] M5.2-B-12 文档：M5_2_B_REPORT、GITHUB_APP_USER_GUIDE、CLOUD_ACCOUNT_UI
- [x] M5.2-B-13 用户设置 `GITHUB_APP_CLIENT_ID` 并完成真实 Device Flow 授权
- [x] M5.2-B-14 真实仓库列表、安装检测与个人私有仓库创建
- [x] M5.2-B-15 真实 GitHub Clone/Fetch/Push 与 Token 刷新
- [ ] M5.2-B-16 真实权限不足、撤销授权、自然过期、第二真实账号、组织仓库验证
- [x] M5.2-B-17 发布版构建与运行验证（含 Client ID 配置）

### M5.2-B.1 真实 GitHub 验收（已完成核心，等待用户审核）

- [x] M5.2-B1-01 真实 Device Flow（独立脚本 + 发布版 App）
- [x] M5.2-B1-02 真实用户资料、安装检测、仓库列表
- [x] M5.2-B1-03 真实个人私有仓库创建（脚本 + App）
- [x] M5.2-B1-04 真实 Git HTTPS Clone/Fetch/Push（User Access Token）
- [x] M5.2-B1-05 真实 Token 刷新轮换 + 刷新后 API/Git
- [x] M5.2-B1-06 App 内真实绑定与同步
- [x] M5.2-B1-07 安全检查：JSON/绑定/日志无 Token、Credential Manager 条目
- [x] M5.2-B1-08 修复 GitHub 远端 URL 校验并重建发布版
- [ ] M5.2-B1-09 自然 8 小时过期 / 撤销授权 / 第二真实账号 / 组织仓库 / 只读仓库验证
- [x] M5.2-B1-10 输出 `docs/M5_2_B1_REAL_GITHUB_ACCEPTANCE.md`

### M5.2-B.2 收尾、架构整理与多账号补测（已完成，等待审核）

- [x] M5.2-B2-01 统一 M5.2-B/B.1 文档，修正旧结论
- [x] M5.2-B2-02 真实/Mock 测试分栏，记录 126 项 Rust、13/13 Mock、123/123 E2E
- [x] M5.2-B2-03 Token 网络异常测试（保留旧 Refresh）
- [x] M5.2-B2-04 Token invalid_grant 测试（needs_reauth）
- [x] M5.2-B2-05 Vault 写入失败测试（needs_reauth）
- [x] M5.2-B2-06 并发刷新 single-flight 测试
- [x] M5.2-B2-07 修复 AccountStatus `needs_reauth` 序列化
- [x] M5.2-B2-08 Provider 迁移计划 `docs/M5_2_PROVIDER_MIGRATION_PLAN.md`
- [x] M5.2-B2-09 输出 `docs/M5_2_B2_REPORT.md`
- [ ] M5.2-B2-10 真实第二 GitHub 账号多账号补测（NOT_TESTED，缺第二账号）
- [ ] M5.2-B2-11 只读仓库/无写入权限/App 未安装/授权移除/撤销授权（NOT_TESTED）
- [ ] M5.2-B2-12 自然 8 小时过期与刷新崩溃恢复（NOT_TESTED）

### M5.2-C Gitee OAuth Broker（C1 已完成，Gitee OAuth 未开始）

#### M5.2-C1 统一 Provider 架构迁移（已完成，等待验收）

- [x] M5.2-C1-01 `AccountStatus` 兼容 `needsreauth` / `needs_reauth` / `active` / `revoked`，新写入 snake_case
- [x] M5.2-C1-02 `accounts.json` 逐条容错，单条坏记录不清空列表
- [x] M5.2-C1-03 旧状态原子迁移并保留 `.pre-m5.2-c1.bak` / `.bak`，不触碰 Credential Manager Token
- [x] M5.2-C1-04 新增 `ProviderId`、`ProviderCapabilities`、`CloudError`、`AuthChallenge`、`LoginOutcome`、`TokenSet`、`RepositoryPage`、`GitCredential`
- [x] M5.2-C1-05 新增 `AccountProvider` / `RepositoryProvider` / `GitCredentialProvider` Trait
- [x] M5.2-C1-06 新增 `ProviderRegistry`；注册 GitHub，Gitee 未注册并返回 `CLOUD_UNSUPPORTED`
- [x] M5.2-C1-07 `GitHubProvider` / `GitHubGitCredentialProvider` 包装现有 `GitHubClient`，不重写 Device Flow/刷新/仓库 API
- [x] M5.2-C1-08 拆分 `AccountService` / `CredentialService` / `RepositoryService`，`CloudService` 保留 Facade
- [x] M5.2-C1-09 Gitee PAT（`gitee:default`、`config.json`）与无绑定/`mode=pat` 路径保持
- [x] M5.2-C1-10 IPC 命令与 DTO 不变；更新 `IPC_CONTRACT.md` 兼容说明
- [x] M5.2-C1-11 迁移/序列化/Registry/未注册/Device Flow/刷新/多账号/PAT/绑定回归测试
- [x] M5.2-C1-12 `cargo fmt/clippy/test`、`typecheck`、`lint`、`vitest`、全量 E2E、Mock E2E、发布版构建
- [x] M5.2-C1-13 真实 GitHub 账号/仓库列表/Fetch/Push 重构后回归（9/9）
- [x] M5.2-C1-14 输出 `docs/M5_2_C1_REPORT.md`、`docs/M5_2_PROVIDER_MIGRATION_RESULT.md`
- [ ] M5.2-C1-15 用户验收并确认进入 Gitee OAuth

#### M5.2-C 后续（未开始）

- [ ] M5.2-C-01 Broker 协议与部署
- [ ] M5.2-C-02 Gitee OAuth 登录与刷新
- [ ] M5.2-C-03 Gitee 仓库列表与创建私有仓库
- [ ] M5.2-C-04 Git 凭据：OAuth Token（若实测可用）或 PAT
- [ ] M5.2-C-05 真实沙箱测试与撤销

### M5.2-D 多账号 UI（未开始）

- [ ] M5.2-D-01 账号列表、登录、切换、退出
- [ ] M5.2-D-02 仓库选择器与创建仓库对话框
- [ ] M5.2-D-03 绑定/解绑与凭据模式展示
- [ ] M5.2-D-04 多账号隔离与错误提示

### M5.2-E 兼容与审计（未开始）

- [ ] M5.2-E-01 PAT 迁移与回归
- [ ] M5.2-E-02 安全清单审计
- [ ] M5.2-E-03 E2E 与真实沙箱验收
- [ ] M5.2-E-04 文档、用户指南与发布开关

## M6 — 发布准备

- [ ] M6-01 完整回归测试
- [ ] M6-02 Windows 安装包
- [ ] M6-03 安装/升级/卸载数据保护测试
- [ ] M6-04 用户手册
- [ ] M6-05 发布说明
- [ ] M6-06 V1.0 验收
