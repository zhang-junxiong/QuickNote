# QuickNote G1 第七轮验收矩阵更新

以下为开发自测，独立 Reviewer 复审以候选包 SHA-256 `A0269EFED6C02ECAE814102D9759B311396A5A2EB8245880FBB01B7FB27C884A` 和 `EVIDENCE/r7-source.sha256` 为准。

独立 Reviewer 已确认 F01、F06、F07、F09 通过，F05 新候选静态复核通过。C3-01、C3-02 的安装级缺项补齐并通过最终复核，G1 门禁为 **PASS**。 [本轮 Windows 取证](EVIDENCE/r7-c3-install-acceptance.md)

| 矩阵 | 本轮状态 | 证据 |
|---|---|---|
| C0-01、C0-02 | PASS（开发自测） | 基线、源码清单、回归日志、候选包。 |
| C1-01 / F01 | PASS（本地） | 旧草稿的文件时间与记录时间冲突，B 无法读取，旧源完整，待处理可见。旧版升级 9/9。 |
| C2-01 / F06 | PASS（Windows 调试版） | 真实窗口中对话框等待期间不能提交，取消后保留输入并正常提交。 |
| C3-01 / F05 | PASS（Windows 安装级） | 首次跳过、重进 Windows 设置与安装／卸载完成。保留关联操作顺序，默认应用与基线一致。 |
| C3-02 | PASS（Windows 安装级） | Explorer 托盘激活、工作区路由、重用脏文档、缺失路径和不支持扩展名受控拒绝均通过。 |
| C3-03 / F07 | PASS（本地 Windows） | 两个不同目录同创建时间时旧令牌拒绝、两个目录零写入，重预览成功。 |
| C4-01 / F09 | PASS（本地 Windows） | 两种不可恢复 ZIP 在创建时拒绝，旧 Git v1 与中文路径仍可恢复。 |

逐项取证步骤见 [本轮交接](HANDOFF.md)。

---

## 第六轮交接归档

# QuickNote G1 第六轮验收矩阵更新

以下为开发自测证据。独立 Reviewer 待复审。本轮产品代码 `d338b8a37f6b412ce0105c59ce35a4fb71c75d67`（未推送），候选包 SHA-256 `97473C7396D212CC4E796B01EF02C9DA7EBA897358A2C6F2423FCE5A40EC2104`。

| 矩阵行 | 本轮状态 | 证据 |
|---|---|---|
| C0-01、C0-02 | PASS | 基线、源码清单、构建与测试日志见 `EVIDENCE/r6-*`；Rust 234/234、Vitest 94/94、G1 Core 34/34、返工 123/123、旧版 9/9、退出 3/3、M1–M5 123/123、M5.2-B 13/13。 |
| C1-01、C1-02 / F01 | PASS（本地） | 同一旧集合内混存按记录迁移，旧版升级 9/9。 |
| C2-01 / F06 | PASS（本地 + Windows 应用级） | 退出轮次锁覆盖主窗口、外部窗口与设置页；超时取消后同时恢复；全部确认后正常退出。 |
| C3-01 / F05 | PASS（Windows 安装级） | 干净安装、覆盖升级、成功卸载、取消卸载与取消升级实测；注册、其他应用关联与 UserChoice 保留/清理范围符合预期，见 `EVIDENCE/r6-c3-install-acceptance.txt`。 |
| C3-02 / F06 | PASS（Windows Explorer 级） | 中文空格 `.md` 冷启动，`.markdown`、第二个 `.md` 与多选 3 文件热启动均正确路由并复用进程/会话。 |
| C3-03 / F07 | PASS（本地） | 默认、显式 Inbox 令牌一致，目录替换令牌失效，根和子目录导入、百分号编码保留。 |
| C4-01 / F09 | PASS（本地） | 超限清单创建前拒绝，中文长路径及 Git v1 往返覆盖。 |

C3-01、C3-02 安装级证据已补齐；测试后 QuickNote 已卸载，测试生成的 UserChoiceLatest 已清理，`.md` 恢复为 workbuddyai.md、`.markdown` 无 UserChoice。M1–M5 与 M5.2-B Mock 已在最终代码复跑。

---

## 第五轮归档

# QuickNote G1 · 验收矩阵结果（第五轮返工）

- 门禁：G1 · Core 2.0（第五轮独立复审返工）
- 上一受审交付：`753bd8e6029bb029d9da3657f2b01d560f744a82`（上轮产品代码 `16dafe5c5d77e8084ad02322a005f51abc1d25c5`）
- 本轮产品代码：`63f3082862a5c7708b0df9b473da6143a683aef8`（未推送）
- 候选包：`src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe`（5,799,783 字节 / 5.53 MiB，SHA-256 `88F06BBD8313C1288FCE1A59DA71E6E560593414F739CE319B7B726C1150F0DB`）
- 环境：Windows x64、Rust 1.100.0、Node v24.14.0、Tauri 2.12.7、NSIS 3.13；E2E 通过 CDP 连接真实 Tauri 应用，AppData 隔离在 `%TEMP%\quicknote-r5-*`，M5.2-B 使用本地 Mock GitHub（127.0.0.1:18921）

## 1. G1 矩阵行

| 用例 | 结果 | 证据级别 | 实际结果与证据 |
|---|---|---|---|
| C0-01 | PASS | 源码 | `PROGRESS.md` 记录起点/本轮 HEAD、分支、工作树、工具链、F01/F02/F06/F07/F09 复现/根因/关闭方式；产品快照 `63f3082`；候选包大小与 SHA-256 见 `HANDOFF.md` 第 5 节 |
| C0-02 | PASS | 本地 | `cargo test` **228/228**；Vitest **92/92**；G1 Core **34/34**；G1 返工 **123/123**；旧版升级 **9/9**；M1–M5 **123/123**；M5.2-B **13/13**；fmt/clippy/typecheck/lint 全部通过；证据见 `EVIDENCE/r5-*` |
| C1-01 | PASS | 本地 | **本轮**：自动归属改为逐条目时间证据。混合分区中 B 的较新普通元数据可迁移，A 的旧云绑定/草稿保留源位置并进入 pending（`mixed_age_partition_only_migrates_entries_with_own_evidence`、`mixed_age_legacy_partition_stays_pending_through_normal_entry`）；显式认领冲突报错后 pending 仍可见、源数据完整，解决冲突后重试成功（`explicit_claim_conflict_keeps_pending_and_retries_after_resolution`）；保留已有注册表可靠迁移与中断续跑、旧版升级 E2E **9/9** |
| C1-02 | PASS | 本地 + Windows（交互部分待补） | 保留默认/显式/Git/同步入口统一身份校验；**本轮**：克隆命令显式接收来源 Workspace 与确认远端，等待期间切到 B 仍从 A/R1 克隆并绑定新 UUID；`expectedRemoteUrl` 不一致时拒绝且不创建目标；B/A 配置均未被误改（Rust 单测 + Vitest 竞态 + E2E） |
| C1-03 | PASS | 本地 + Windows（交互部分待补） | 保留删除预览完整性、目录替换与等量重命名旧令牌失效；Rust 全量测试复跑；`delete_preview_rejects_directory_with_symlink` 实际执行并通过（未跳过）；删除测试仅使用 `%TEMP%` 临时目录 |
| C2-01 | PASS | Windows + 本地 | 两库同名笔记互不干扰、切换期间输入写回原库（沿用）；附件/正文写入携带并校验预期根（沿用）；**本轮**：退出等待期间锁定编辑，后台脏标签保存期间当前标签输入被拒绝，退出失败后锁释放并保留会话（Vitest 延迟保存复现） |
| C2-02 | PASS | 本地 | 同文件并发/重命名/删除 revision 拒绝沿用 M2；迟到恢复草稿隔离沿用；重定位排队写入与旧根拒绝沿用；**本轮**：退出协调成功断言覆盖所有脏标签，后台标签失败必须有草稿，当前文档失败阻止退出 |
| C3-01 | **BLOCKED**（脚本侧 PASS，Windows 取证待补） | 源码 + 本地（Windows 待补） | **本轮**：重建后生成脚本仍包含专用 `QuickNote.Markdown.1`、`.md`/`.markdown` 的 OpenWithProgids/OpenWithList、`Applications\quicknote.exe\Capabilities` 两扩展名映射与 `RegisteredApplications\QuickNote`；无 APP_ASSOCIATE、无扩展名默认值与 UserChoice 写入；卸载仅删自有项。6 项 `installer_hooks` 单测通过；本机只读 `.md\UserChoice=workbuddyai.md`、`.markdown` 无 UserChoice。详见 `EVIDENCE/r5-nsis-file-association-inspection.txt`。**未执行**：真实安装、默认应用选择、升级/卸载注册表取证 |
| C3-02 | **BLOCKED**（能力侧 PASS，Windows 取证待补） | 本地（Windows 待补） | 保留单编辑器与每标签独立工作区/缓冲区；**本轮**：退出等待期间 CodeMirror 动态只读 + Store 拒绝输入，覆盖整个退出等待区间，取消/失败后恢复编辑；Vitest 覆盖延迟保存、后台脏标签与阻止退出；E2E 批量打开 A/B 同名文件并通过界面标签切回。**未执行**：安装版 Explorer 冷/热启动与多文件、中文空格路径系统级取证 |
| C3-03 | PASS | 本地 + Windows（交互部分待补） | **本轮**：预览与提交校验真实父目录身份（规范化路径 + 创建时间）；父目录替换令牌失效、解析到库外时预览拒绝且库内外均无残留；`create_at` 写入前真实父目录校验；保留百分号编码、`%23`、尖括号空格、根目录选择、取消零写入、目标占用重预览、附件失败清理与重试单篇 |
| C4-01 | PASS | 本地 | **本轮**：合法中文嵌套路径（UTF-8 >240 字节、UTF-16 ≤240）实际备份→恢复原路径与原字节；创建前超限给出可操作错误且不发布 ZIP；保留 `861ad06` Git v1 载荷位置兼容、普通 `payload/` 目录、普通 `git/history.bundle`、`.quicknote-git-bundle`、Git 校验、声明 refs 与未提交工作树往返 |
| C4-02 | PASS | 本地 | 篡改/截断/重复/大小写冲突/非法路径拒绝沿用；历史扫描截断即停止、清单/归档条目上限、lineage 校验前移；恢复路径上限与创建端统一为 UTF-16 计数，超限在交付前拒绝 |
| C4-03 | PASS | 源码 + 本地 | `.quicknote-wiki` 与共享身份进入备份并完整恢复；私有目录只匹配明确前缀并包含 `.quicknote-internal`；普通文件与 Git 历史共用凭据边界；E2E 归档不含 `private.json`/`.env`，恢复目录不含凭据且普通 `git/history.bundle` 字节一致 |
| C5-01 | PASS | Windows + 本地 | `cargo fmt --check`、`cargo clippy --all-targets --locked -- -D warnings`、`npm run typecheck`、`npm run lint` 通过；Rust **228/228**、Vitest **92/92**、G1 Core **34/34**、G1 返工 **123/123**、旧版升级 **9/9**、M1–M5 **123/123**、M5.2-B **13/13**；断网/无 AI Key/无云账号路径下本地编辑、搜索、快记、备份可完成 |

## 2. 未执行与受限项

| 项目 | 状态 | 原因 | 恢复条件 |
|---|---|---|---|
| C3-01 Windows 默认应用选择与安装/升级/卸载取证 | BLOCKED | 本轮明确不安装候选包、不修改系统默认应用 | 在受控 Windows 环境安装候选包，按 `EVIDENCE/r5-nsis-file-association-inspection.txt` 第 6 节复核 |
| C3-02 Explorer 冷/热启动打开 | BLOCKED | 需要已安装版本与 Explorer 交互 | 安装后双击/多选 `.md`、`.markdown`，含中文与空格路径 |
| 真实 Gitee HTTPS/PAT 同步 | NOT_RUN（属 G4） | 需要真实账号与仓库授权 | G4 阶段提供受控账号 |
| 真实 GitHub 回归 | NOT_RUN（属 G4） | 本轮只跑本地 Mock | G4 复核 |
| 原生恢复确认对话框人工操作 | NOT_RUN（自动化使用调试替身） | 本轮只允许受控对话框替身 | 安装版人工走一遍 |

## 3. 证据清单

| 文件 | 内容 |
|---|---|
| `EVIDENCE/r5-g1-rework-e2e.log` | 第五轮专项 E2E **123/123**：F01 旧数据待处理、F02 来源 Workspace/远端/分支与竞态、F06 退出锁、F07 目录身份/导入失败清理、F09 旧布局兼容，以及保留项 |
| `EVIDENCE/r5-g1-core-e2e.log` | G1 核心 E2E **34/34** |
| `EVIDENCE/r5-legacy-upgrade-e2e.log` | 前版真实数据结构升级 E2E **9/9**（自动迁移、正常入口读取、同路径 pending、显式认领） |
| `EVIDENCE/r5-m1-m5-e2e.log` | M1–M5 全量 E2E **123/123**（M1 10、M2 19、M3 48、M5 22、M4 24） |
| `EVIDENCE/r5-m5-2b-mock-e2e.log` | 本地 Mock GitHub E2E **13/13** |
| `EVIDENCE/r5-rust-checks.log` | fmt / clippy / cargo test（**228/228**） |
| `EVIDENCE/r5-frontend-checks.log` | typecheck / lint / Vitest（**92/92**，11 个文件） |
| `EVIDENCE/r5-nsis-build.log` | `npm run tauri build` 输出（makensis 成功与候选包路径） |
| `EVIDENCE/r5-nsis-file-association-inspection.txt` | 生成脚本检查、Capabilities/RegisteredApplications、UserChoice 只读状态、待补安装级步骤 |
| `EVIDENCE/` 既有文件 | 第一至第四轮历史证据保留，用于回归与基线 |
