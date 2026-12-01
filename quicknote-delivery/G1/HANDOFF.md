# QuickNote G1 第七轮返工交接

**G1 最终独立验收 PASS。** C3-01 和 C3-02 的安装级缺项已在第七轮候选上实测通过。候选已卸载，默认应用与基线一致。 [最终独立验收报告](FINAL_ACCEPTANCE.md)

验收基线为 `c36693c448546ec601ce0b756cfd28806d36e8bd`，上一受审产品提交为 `d338b8a37f6b412ce0105c59ce35a4fb71c75d67`。本轮受审快照和验收证据归档到本地提交 `64d506d3256ec539f4240d7595f5fb7235948864`。提交中的 13 个文件与 `quicknote-delivery/G1/EVIDENCE/r7-source.sha256` 逐项一致，清单 SHA-256 为 `35B4B31AEF8562C2ABB68A7E84F8F06561B837396691961B89B5864E8BA68ED1`。现有截图改动与未跟踪规划目录单独保留在工作树。

## 修复与回归

| 项目 | 修复与回归 |
|---|---|
| F01 | 按登记时间自动认领旧草稿时，同时核对文件时间和草稿内的 `savedAt`。从备份重写的 A 草稿即使文件时间变新，也留在旧分区并列为待处理。启动回归验证两次迁移后 B 查不到草稿、旧源字节完整且无自动认领。保留旧版单根迁移与显式认领。 |
| F06 | 全局退出锁覆盖整个窗口文档、挂载到 `body` 的对话框和应用快捷键。Windows 调试版回归用真实鼠标、Enter、Escape 验证待退出时零写入、对话框不关闭，验证取消后仍保留标题并能正常创建。保留单编辑器和各标签缓冲。 |
| F07 | 导入令牌绑定实际父目录及 Windows 卷和文件 ID。同创建时间的替换 Inbox 使旧令牌失效，原目录和替换目录都保持不变，重新预览后才能写入。保留百分号编码和根目录、显式 Inbox、子目录行为。 |
| F09 | 创建与恢复共用清单身份和条目校验。既有 `资料库` lineage 在生成文件前拒绝，`K.md` 与 `K.md` 的折叠冲突拒绝且保留原文件和现有 ZIP 字节。保留 4 MiB 清单上限、中文路径和 Git v1 ZIP 兼容。 |
| F05 | 钩子未改，新安装脚本静态验证继续在安装／卸载文件操作后才更新 QuickNote 自有文件关联。Windows 取消卸载实测为上一候选证据。 |

## 验证与候选包

Rust **238/238**，Vitest **94/94**，G1 Core **34/34**，G1 返工 **123/123**，旧版升级 **9/9**，多窗口退出 **5/5**。fmt、Clippy、类型检查、lint 和 NSIS 构建通过。G1 E2E 使用隔离 AppData 和临时笔记库。恢复确认用调试版受控对话框。后续开发侧复核在同一快照上复跑了上述检查与回归，M1–M5 全量 E2E **123/123**、M5.2-B Mock **13/13**。 [开发侧验收复核](EVIDENCE/r7-dev-acceptance-recheck.md)

- 仓库候选 `src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe`
- 实际安装使用仓库产物的同哈希副本 `QuickNote_0.1.0_x64_G1-r7-setup.exe`
- 大小 **5,815,104 字节**
- SHA-256 `A0269EFED6C02ECAE814102D9759B311396A5A2EB8245880FBB01B7FB27C884A`
- 测试日志、新 NSIS 生成脚本检查和源码清单位于 `quicknote-delivery/G1/EVIDENCE/r7-*`。

## Windows 安装版补验

两项均为 **PASS**。在 Windows 11 25H2 安装第七轮候选，使用独立 AppData 和合成工作区。通过 Explorer 单次打开方式测试，未更改系统默认应用。 [安装级取证](EVIDENCE/r7-c3-install-acceptance.md)

| 矩阵 | 已补的安装级证据 |
|---|---|
| C3-01 | 干净安装、首次点击「不再提示」保留原默认应用、从设置重进 Windows 默认应用页及卸载均已核对。 |
| C3-02 | Explorer 唤醒托盘中的同一进程，按实际 UUID 路由到所属工作区。重开未保存的文件复用原窗口和缓冲，磁盘无改写。缺失 `.md` 与存在的 `.txt` 由 Explorer 启动测试快捷方式分别传参，安装版受控拒绝。 |

显式默认选择、同版本重装及取消、取消卸载、Explorer 冷启动、`.markdown` 与多选复用沿用第六轮 Windows 证据。最终 Reviewer 已核对相关路径的差异。跨版本升级留待 G4。 [上一候选 Windows 记录](EVIDENCE/r6-c3-install-acceptance.txt)

## 独立复审记录

第八轮独立复审已核对 F01、F06、F07、F09 回归和 F05 生成脚本。最终验收复核本轮新证据、候选包哈希、源码清单和卸载结果，门禁结论为 PASS。未推送，未进入 G2。

多窗口回归入口为 `node tests/e2e/g1-quit-flow.mjs`。脚本会退出所连接的调试进程，只可连接使用隔离 AppData 启动的 QuickNote，连接 URL 由 `QUICKNOTE_CDP_URL` 提供。

---

## 第六轮交接归档

# QuickNote G1 第六轮返工交接

**READY_FOR_REVIEW** · 2026-11-22 · 停在 G1 独立 Reviewer 复审。

仓库 `D:\Code\QuickNote`。基线 `2d63d190a486b81db897871a8bd2b7a870445056`，上轮产品提交 `63f3082862a5c7708b0df9b473da6143a683aef8`。本轮产品代码快照 `d338b8a37f6b412ce0105c59ce35a4fb71c75d67`（未推送）。源码清单 `quicknote-delivery/G1/EVIDENCE/r6-source.sha256` 包含 19 个文件，其 SHA-256 为 `702130DE479DF8EA9E37B50BF8A4B136521534347BEBD03F6E01A7158BDED782`，已逐文件复核一致。原有 `.screenshots` 改动与未跟踪规划目录保留。

## 修复与回归

| 项目 | 修复与回归 |
|---|---|
| F01 | 旧数据按独立草稿、完整回收站记录及独立同步备份逐记录认领。`mixed_owners_within_legacy_collections_are_never_migrated_together` 在同一旧集合内混存 A 较早草稿、同秒不明项、B 较新草稿与回收站/备份组；两轮迁移只移动证据充分记录，旧项保留源位置，显式认领后补齐。真实旧版升级 E2E 9/9。 |
| F05 | 注册与清理分别移入 `POSTINSTALL` / `POSTUNINSTALL`。Windows 实测：应用运行时取消卸载显示 `Uninstallation Aborted`，安装目录、Uninstall 键、Capabilities、ProgID、RegisteredApplications、UserChoiceLatest 全部保留；应用运行时取消升级同样保留；成功卸载只清理 QuickNote 自有项。 |
| F06 | 主窗口、快记和外部窗口按退出轮次参与保存。窗口完成本地保存后持续锁定，只有主进程取消同一轮次才恢复；过期回报忽略。真实窗口 E2E 覆盖设置页主窗口、未响应外部窗口、超时取消后同时恢复及全部完成后退出。保留单编辑器、多标签与独立缓冲。 |
| F07 | 导入令牌从实际写入路径推导父目录；默认 Inbox、显式 Inbox、根目录和子目录使用同一目录身份。`default_inbox_preview_binds_the_actual_parent_directory` 验证默认 Inbox 被替换后令牌失效；保留根/子目录、百分号编码、`%23`、取消零写入、目标占用重预览与附件失败清理。 |
| F09 | 创建与读取共同使用 4 MiB 的 UTF-8 清单上限；创建端在写入 ZIP 前按实际序列化大小拒绝，`oversized_serialized_manifest_is_rejected_before_creating_zip` 覆盖 12,000 条合规中文路径。中文长路径、上一版 Git v1 载荷与普通同名文件继续可恢复。 |

## 验证与候选包

Rust **234/234**，Vitest **94/94**，G1 Core **34/34**，G1 返工 **123/123**，旧版升级 **9/9**，多窗口退出 **3/3**，M1–M5 **123/123**，M5.2-B Mock **13/13**。fmt、Clippy、类型检查、lint 和 NSIS 构建通过。E2E 使用隔离 AppData、临时笔记库与本地 Mock；F09 恢复确认使用调试版受控对话框环境变量。

- 候选文件 `src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe`
- 字节数 **5,806,090**
- SHA-256 `97473C7396D212CC4E796B01EF02C9DA7EBA897358A2C6F2423FCE5A40EC2104`
- 构建日志 `EVIDENCE/r6-nsis-build.log`，生成脚本检查 `EVIDENCE/r6-nsis-file-association-inspection.txt`

## 安装级验收（Windows）

- **C3-01 PASS**：干净安装、覆盖升级、成功卸载、取消卸载与取消升级均已实测；两种扩展名映射到 QuickNote.Markdown.1；Capabilities/RegisteredApplications 正确；安装器未写扩展名默认值或 UserChoice。
- **C3-02 PASS**：应用未运行时打开中文空格 `.md` 冷启动成功；应用运行时打开 `.markdown`、第二个 `.md` 和资源管理器多选 3 个文件均复用同一进程与既有会话，无多余进程。
- 用户默认应用由 Windows 设置显式选择；测试后已删除测试生成的 UserChoiceLatest，恢复 `.md=workbuddyai.md`、`.markdown` 无 UserChoice。
- 详细步骤与注册表/窗口结果见 `EVIDENCE/r6-c3-install-acceptance.txt`；测试完成后 QuickNote 已卸载。

## 独立复审

按 `G1_REVIEW_ROUND_6.md` 逐项复核 F01、F05、F06、F07、F09，并核对源码清单和候选包哈希。分别记录源码／本地测试结论与 Windows 安装级证据。若复现阻断，记录复现步骤、实际结果、影响和证据。开发交接停在 G1，未推送，未进入 G2。

本地复跑入口为 `cargo test --locked --lib`（`src-tauri`）、`npm run test` 和 `npm run test:e2e:g1`（仓库根）。多窗口回归 `node tests/e2e/g1-quit-flow.mjs` 会正常退出被测进程，仅连接使用隔离 AppData 启动的开发实例，连接地址由 `QUICKNOTE_CDP_URL` 指定。

---

## 第五轮归档

# QuickNote G1 · Core 2.0 第五轮返工交接包

- 门禁：**G1（Core 2.0）· 第五轮独立复审返工**
- 状态：**READY_FOR_REVIEW**（停在 G1 独立 Reviewer 复审；本轮不安装候选包、不修改系统默认应用、不推送、不进入 G2）
- 日期：2026-11-22
- 仓库：`D:\Code\QuickNote`（分支 `main`）
- 上次受审交付：`753bd8e6029bb029d9da3657f2b01d560f744a82`
- 上轮产品代码：`16dafe5c5d77e8084ad02322a005f51abc1d25c5`
- 本轮产品代码快照：`63f3082862a5c7708b0df9b473da6143a683aef8`（`fix(g1): close fifth-round F01/F02/F06/F07/F09 review blockers`），**未推送**
- 复审依据：`C:\Users\aazjx\Documents\Codex\2026-11-21\referenced-chatgpt-conversation-this-is-an\outputs\G1_REVIEW_ROUND_5.md`

## 1. 本轮范围

只处理第五轮复审报告列出的 **F01、F02、F06、F07、F09** 剩余阻断。
F03、F05、F08 保留已核对修复，随 Rust 全量测试与生成脚本检查一起复跑；保留全部既有测试断言、用户 `.screenshots` 改动与未跟踪的 `QuickNote_Planning_Package/`。
`C3-01`、`C3-02` 的安装级证据继续标 `BLOCKED`。

## 2. 第五轮阻断关闭情况

| 缺陷 | 修复位置 | 对应矩阵 | 新增反例 / 回归断言 | 实际结果 | 证据级别 | 剩余限制 |
|---|---|---|---|---|---|---|
| **F01** 旧绑定迁移串库 | `services/storage.rs`（`legacy_entry_owned`、`legacy_auto_evidence`、`migrate_legacy_partitions_evidenced`、claim 增加 `created_at`、`claim_legacy_partitions` 失败保留 pending）；`state.rs::migrate_legacy_workspace_data` | C1-01、C1-02、C1-03 | Rust：`mixed_age_partition_only_migrates_entries_with_own_evidence`（A 的旧草稿/云绑定 + B 的较新普通元数据；只迁移 B 元数据，A 数据保留在源位置，claim=pending，重试仍不迁移）；`explicit_claim_conflict_keeps_pending_and_retries_after_resolution`（冲突报错后 pending 仍可见、源数据完整，解决冲突后重试成功）；`mixed_age_legacy_partition_stays_pending_through_normal_entry`（通过启动迁移入口验证待处理列表含 recovery/cloud-binding，二次启动仍不串库） | 自动归属改为**逐条目时间证据**：只有条目自身最近修改时间不早于注册记录（1 秒容差）才迁移；混合分区保留未证实条目与源数据并登记 pending；claim 保存首次比较时间，重试不能放宽范围；显式认领冲突不再提前删除 pending，解决冲突后可重试 | 源码 + Rust 单测（含正常启动入口） | 旧 claim 若缺少比较时间保持 pending，需要用户显式认领；真实多机路径别名仍以 Windows 取证为准 |
| **F02** 克隆来源与绑定一致 | `commands/git.rs::sync_clone_repository(workspaceId, expectedRemoteUrl)`；`state.rs::effective_config_for`；`features/sync/clone-binding.ts::runFrozenClone`；`SyncCenter.vue::cloneRepository/saveConfig`；`git.service.ts` | C1-01、C5-01 | Vitest：保存配置 Promise 未返回时切换到 B，`clone` 仍收到 `workspaceId=ws-a` + `expectedRemoteUrl=R1`；R1→R2 表单变更后仍按 R1 绑定新 UUID；保存失败不发出克隆命令；E2E：两个本地远端（release/main）在**当前工作区为 B** 时克隆，实际内容来自 A/R1，新库绑定为 R1，B/A 配置未被改动；`expectedRemoteUrl` 不一致时返回“克隆来源已变化”且目标目录未创建 | 前端点击时冻结来源 Workspace、远端、分支、用户名/Token/设备名；保存与克隆命令都携带来源 UUID；Rust 只读取来源工作区配置与认证，并校验实际远端与发起时一致；完成后按实际登记的新 UUID 写绑定 | 源码 + Rust 单测 + Vitest + E2E（真实应用/本地 bare remote） | 真实 Gitee HTTPS/PAT 仍属 G4；克隆目标被外部并发占用时按既有错误路径处理 |
| **F06** 退出等待期间的输入 | `stores/note-session.ts`（`exitLocked`、`prepareExit` 包裹、`updateContent` 拒绝输入）；`editor-adapter.ts::setReadOnly`；`MarkdownEditor.vue` 监听；`EditorPane.vue`/`QuickCaptureView.vue` 绑定 `read-only` | C2-01、C3-02 | Vitest：后台 A 脏、当前 B 干净，延迟 A 保存，`prepareExit()` 等待期间 `exitLocked=true`，对 B 的输入被拒绝且 B 未被错误保存；释放 A 后 `ok=true`，锁释放，编辑恢复；退出被阻止时锁也释放且当前内容保留 | 保留单编辑器与每标签独立工作区/缓冲区；退出协调开始即锁定编辑，覆盖当前文档保存与所有后台标签保存/草稿的完整等待区间；CodeMirror 通过 Compartment 动态切换 `EditorState.readOnly` + `EditorView.editable`，取消/失败后恢复可编辑 | 源码 + Vitest + 类型检查（UI 绑定） | 强杀进程仍由既有恢复中心兜底；真实键盘输入的系统级取证沿用 M4 |
| **F07** 导入写入前验证真实目录 | `filesystem/paths.rs::resolve_for_write/directory_identity`；`services/notes.rs::create_at/preview_create_target`；`commands/open_files.rs::import_preview_token/import_target_identity/copy_planned_attachments` | C3-03、C4-01 | Rust：`create_at_rejects_parent_resolved_outside_workspace`（目录链接指向库外时拒绝且库外无文件）；`preview_token_invalidates_when_parent_directory_is_replaced`（同路径目录替换令牌变化；解析到库外时预览拒绝，库外与工作区均无残留）；保留目标占用、取消零写入、`assets/imported` 普通文件失败清理与重试单篇 | 预览与提交共用“真实父目录身份”（规范化路径 + 创建时间）；`create_at` 使用 `resolve_for_write` 校验真实父目录；附件复制在 `create_dir_all` 前校验最近已存在祖先在库内；百分号编码、`%23`、根目录选择、预览令牌、重名失效与失败清理全部保留 | 源码 + Rust 单测 + E2E（外部窗口导入） | 预览与确认之间源文件持续改名仍需重新预览（令牌会拒绝） |
| **F09** 中文嵌套路径 ZIP 往返 | `services/backup.rs`（`MAX_RELATIVE_PATH_UNITS`、`validate_entry_path` 使用 UTF-16 计数、`collect_files` 创建前校验） | C4-01、C4-02、C4-03 | Rust：`chinese_nested_path_with_long_utf8_round_trips`（相对路径 UTF-8 >240 字节、UTF-16 ≤240，实际备份→恢复原路径与原字节）；`rejects_relative_paths_beyond_supported_units_before_backup`（超过 240 个路径字符时创建前报“产品支持范围”错误且不发布 ZIP）；保留 `restores_previous_version_git_payload_location`（`861ad06` Git v1 载荷位置 `payload/git/history.bundle`）、`round_trip_preserves_user_payload_prefix_directory`、`plain_file_named_git_history_bundle_round_trips`、`new_git_backup_keeps_user_git_history_bundle_file` | 路径上限改为 UTF-16 码元（Windows 语义），中文不再按 UTF-8 字节误拒；创建与恢复共用同一校验函数，避免“备份成功但无法恢复”；旧 Git v1 载荷位置与两种同名用户文件回归保留 | 源码 + Rust 单测（真实备份/恢复函数） | 产品明确支持范围为工作区相对路径 ≤240 个 UTF-16 字符；超限在创建前拒绝 |

## 3. F03 / F05 / F08 保留项复核

| 缺陷 | 本轮动作 | 结果 |
|---|---|---|
| **F03** 删除预览范围 | 保留目录身份、删除范围与子链接保护；Rust 全量测试复跑 | 通过；`delete_preview_rejects_directory_with_symlink` 实际执行并通过（未跳过）；删除测试仅使用 `%TEMP%` 临时目录 |
| **F05** NSIS 应用级注册 | 重建候选包后检查生成脚本：专用 `QuickNote.Markdown.1`、`.md`/`.markdown` 的 OpenWithProgids/OpenWithList、`Applications\quicknote.exe\Capabilities` 两扩展名映射、`RegisteredApplications\QuickNote`；无默认值与 UserChoice 写入；卸载仅清自有项 | 静态复核通过；6 项 `installer_hooks` 单测通过；本机只读 `.md\UserChoice=workbuddyai.md`、`.markdown` 无 UserChoice。详见 `EVIDENCE/r5-nsis-file-association-inspection.txt` |
| **F08** 备份扫描与恢复限制 | 保留截断即停止、清单/归档条目上限、lineage 校验与 Git 载荷完整性；Rust 全量测试复跑 | 通过；未回退 |

## 4. 验证结果（最终代码实际运行）

| 检查 | 结果 | 证据 |
|---|---|---|
| `cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check` | 通过 | `EVIDENCE/r5-rust-checks.log` |
| `cargo clippy --all-targets --locked -- -D warnings` | 通过（0 warning） | `EVIDENCE/r5-rust-checks.log` |
| `cargo test --locked --lib` | 通过：**228/228** | `EVIDENCE/r5-rust-checks.log` |
| `npm run typecheck` | 通过 | `EVIDENCE/r5-frontend-checks.log` |
| `npm run lint` | 通过（0 warning） | `EVIDENCE/r5-frontend-checks.log` |
| `npm run test`（Vitest） | 通过：**92/92**（11 个文件） | `EVIDENCE/r5-frontend-checks.log` |
| `npm run test:e2e:g1` | 通过：**34/34** | `EVIDENCE/r5-g1-core-e2e.log` |
| `npm run test:e2e:g1-rework` | 通过：**123/123** | `EVIDENCE/r5-g1-rework-e2e.log` |
| `node tests/e2e/g1-legacy-upgrade.mjs` | 通过：**9/9** | `EVIDENCE/r5-legacy-upgrade-e2e.log` |
| `npm run test:e2e`（M1–M5） | 通过：**123/123**（M1 10、M2 19、M3 48、M5 22、M4 24） | `EVIDENCE/r5-m1-m5-e2e.log` |
| `npm run test:e2e:m5.2b`（本地 Mock GitHub） | 通过：**13/13** | `EVIDENCE/r5-m5-2b-mock-e2e.log` |
| `npm run tauri build` | 通过；NSIS 候选包见第 5 节 | `EVIDENCE/r5-nsis-build.log` |

E2E 使用隔离 AppData（`%TEMP%\quicknote-r5-*`）、临时笔记库与本地 Mock（127.0.0.1:18921），未接触真实账号或真实远端。
F09 恢复确认使用调试版环境变量 `QUICKNOTE_TEST_PICK_ARCHIVE` / `QUICKNOTE_TEST_PICK_TARGET`，发布版始终忽略。
M5.2-B 使用 `GITHUB_APP_CLIENT_ID=mock-client` 与 `QUICKNOTE_GITHUB_API_BASE/WEB_BASE=http://127.0.0.1:18921`，仅调试版接受回环地址。

## 5. 候选安装包

- 路径：`src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe`
- 版本：`0.1.0`（FileVersion / ProductVersion）
- 大小：**5,799,783 字节**（5.53 MiB）
- SHA-256：`88F06BBD8313C1288FCE1A59DA71E6E560593414F739CE319B7B726C1150F0DB`
- 构建命令：`npm run tauri build`
- 构建时间：2026-11-22 14:33（含第五轮最终 Rust 与前端）
- 生成脚本检查：见 `EVIDENCE/r5-nsis-file-association-inspection.txt`

## 6. 需要 Reviewer 复核的重点

1. **C3-01 / C3-02 仍是 BLOCKED**：候选包已重建，但本轮未安装、未修改系统默认应用，未做 Explorer 系统级激活。
2. F01 的自动归属现在是逐条目时间证据；请复核“较新元数据可迁移、旧绑定/草稿进入 pending”的边界与认领冲突重试。
3. F02 的克隆来源现在贯穿 `workspaceId + expectedRemoteUrl`；请复核保存配置尚未返回时切库、两个本地远端与来源不一致拒绝。
4. F06 退出等待期间编辑锁定使用 Store 标志 + CodeMirror 动态只读；请复核锁覆盖区间与失败后恢复编辑。
5. F07 的目录身份由“规范化路径 + 创建时间”组成；请复核同路径替换、链接到库外与合法子目录导入。
6. F09 的相对路径上限改为 UTF-16 计数；请复核中文嵌套往返与创建前超限拒绝。

## 7. 已知问题与限制

- 真实安装、默认应用选择、Explorer 激活与卸载取证未执行（矩阵 BLOCKED）。
- 外部文档窗口仍使用源码编辑器（textarea）。
- 主窗口文档标签为内存态，重启后不恢复；外部文档仍为独立窗口。
- Git 历史只传输 refs，不传输 stash reflog、hooks 与仓库级配置。
- 真实 Gitee / GitHub 发布级验收仍属 G4。
- 旧版数据归属不明时仍需用户在设置页显式认领或忽略。

## 8. 交接清单

| 材料 | 路径 |
|---|---|
| 交接说明 | `quicknote-delivery/G1/HANDOFF.md` |
| 进度记录 | `quicknote-delivery/G1/PROGRESS.md` |
| 矩阵结果 | `quicknote-delivery/G1/MATRIX_RESULTS.md` |
| 本轮证据 | `quicknote-delivery/G1/EVIDENCE/r5-*` |
| 历史证据 | `quicknote-delivery/G1/EVIDENCE/` 既有文件（保留） |
| 变更与回退 | 见 `PROGRESS.md`「变更与回退」小节 |
