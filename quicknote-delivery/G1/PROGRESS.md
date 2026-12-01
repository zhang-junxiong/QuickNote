# QuickNote G1 第七轮返工进度

基线 `c36693c448546ec601ce0b756cfd28806d36e8bd`。完成 F01、F06、F07、F09 五个反例的代码修复和回归，保留 F05。候选包 SHA-256 `A0269EFED6C02ECAE814102D9759B311396A5A2EB8245880FBB01B7FB27C884A`。独立复审确认修复，通过剩余安装级补验后，G1 最终独立验收 **PASS**。

Rust **238/238**，Vitest **94/94**，G1 Core **34/34**，G1 返工 **123/123**，旧版升级 **9/9**，多窗口退出 **5/5**。fmt、Clippy、类型检查、lint 和 NSIS 构建通过。

候选、Windows 取证和清理见 [本轮交接](HANDOFF.md)。候选已卸载，默认应用与安装前一致。未推送，未进入 G2。

---

## 第六轮交接归档

# QuickNote G1 第六轮返工进度

基线 `2d63d190a486b81db897871a8bd2b7a870445056`，本轮产品代码快照 `d338b8a37f6b412ce0105c59ce35a4fb71c75d67`（未推送）。完成 F01、F05、F06、F07、F09，已补回归、重建候选并完成 Windows 安装级验收。五项细节见 [本轮交接](HANDOFF.md)，验证日志见 `EVIDENCE/r6-*`。

- F01：旧草稿/回收站/同步备份按记录或完整逻辑对象认领；同集合混存只迁移证据充分记录，旧项与同秒不明项留在源位置，显式认领补齐。
- F05：注册/清理移至安装与卸载结束钩子；取消卸载和取消升级实测保留安装、注册与用户选择；成功卸载仅清自有项。
- F06：退出轮次锁覆盖主窗口、快记和外部窗口，直到全部确认或主进程取消；过期回报忽略。
- F07：默认 Inbox 令牌绑定实际写入父目录；目录替换后失效。
- F09：创建端按实际序列化清单大小执行 4 MiB 上限，避免生成无法读取的 ZIP。

Rust **234/234**，Vitest **94/94**，G1 Core **34/34**，G1 返工 **123/123**，旧版升级 **9/9**，多窗口退出 **3/3**，M1–M5 **123/123**，M5.2-B Mock **13/13**。fmt、Clippy、类型检查、lint 和 NSIS 构建通过。

- 候选包：`src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe`
- 大小：**5,806,090 字节**
- SHA-256：`97473C7396D212CC4E796B01EF02C9DA7EBA897358A2C6F2423FCE5A40EC2104`

C3-01、C3-02 已由 Windows 安装级证据解除 BLOCKED，详见 `EVIDENCE/r6-c3-install-acceptance.txt`。测试后已卸载 QuickNote，并恢复测试前的 `.md`/`.markdown` 默认选择。状态 **READY_FOR_REVIEW**，未推送，未进入 G2。

---

## 第五轮归档

# QuickNote G1 · 进度记录（第五轮返工）

## 1. 起点与范围

| 项目 | 结论 |
|---|---|
| 仓库 | `D:\Code\QuickNote`，分支 `main` |
| 起点 HEAD | `753bd8e6029bb029d9da3657f2b01d560f744a82`（第五轮复审受审交付） |
| 起点产品代码 | `16dafe5c5d77e8084ad02322a005f51abc1d25c5` |
| 起点工作树 | 仅 `.screenshots/*.png` 为 M、`QuickNote_Planning_Package/` 未跟踪；本轮未提交、未回退这些用户改动 |
| 工具链 | rustc 1.100.0、Node v24.14.0、Tauri 2.12.7、Vue 3.5、TypeScript 6.0 strict、NSIS 3.13 |
| 本轮范围 | `G1_REVIEW_ROUND_5.md` 列出的 F01、F02、F06、F07、F09；F03/F05/F08 只复跑；不进入 G2、不推送、不安装候选包 |
| 验收依据 | `G1_REVIEW_ROUND_5.md`、`QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md`（C0-01…C5-01） |
| 产品代码快照 | `63f3082862a5c7708b0df9b473da6143a683aef8`（未推送） |

## 2. 复现与关闭记录

| 缺陷 | 复现条件 | 根因 | 关闭方式 |
|---|---|---|---|
| F01 | 原路径由 A 换成 B；B 写入较新的普通元数据，同一旧分区仍有 A 的云绑定和草稿 | 自动归属取整个路径哈希分区的最新修改时间，混合分区被整批迁入 B | 改为逐条目时间证据：只有条目自身最近修改时间不早于注册记录（1 秒容差）才迁移；混合分区只迁移有证据条目，其余保留并登记 pending；claim 保存首次比较时间，重启重试不放宽；显式认领冲突时保留 pending 与源数据，解决冲突后可重试 |
| F02 | 前端保存配置/刷新状态尚未返回时从 A 切到 B，随后 Rust 克隆入口读取“当前工作区”配置 | 克隆命令只接受 target/branch，来源与认证由后端按当前工作区决定 | 前端点击时冻结来源 Workspace、远端、分支与认证；`sync_clone_repository` 新增 `workspaceId` 与 `expectedRemoteUrl`，只读取来源工作区配置并校验远端一致；完成后按新登记 UUID 写绑定；Vitest 覆盖保存未返回时切库，E2E 用两个本地远端覆盖实际克隆源、分支、绑定与不一致拒绝 |
| F06 | 后台 A 已脏、当前 B 干净；开始退出后暂停 A 保存，在等待期间编辑 B，`prepareExit()` 仍返回成功且 B 新内容未保存 | 活动文档在等待其他标签时仍接受输入，检查快照已过期 | 退出协调开始即设置 `exitLocked`，覆盖整个等待区间；`updateContent` 拒绝输入，CodeMirror 动态切换只读/不可编辑，取消或失败后释放锁；Vitest 用延迟保存复现并验证锁与恢复编辑 |
| F07 | 预览后父目录被替换为链接/库外目录，或同路径换成另一目录；首次创建笔记只做词法检查 | `create_at` 只 `join_checked` + `parent.is_dir()`，实际父目录可解析到库外；预览令牌不包含目录身份 | `create_at` 改用 `resolve_for_write` 校验真实父目录；预览与提交的令牌加入“规范化目录 + 创建时间”身份；附件复制在创建目录前校验最近已存在祖先在库内；保留百分号/`%23`/根目录/取消零写入/失败清理 |
| F09 | 合法中文嵌套相对路径 UTF-8 >240 字节但 Windows 路径未超限，备份可生成、恢复却报“路径过长” | 恢复按 UTF-8 字节数限制 240，创建端没有同一约束 | 上限改为 UTF-16 路径字符数；创建与恢复共用 `validate_entry_path`；创建前发现超限给出可操作错误且不发布 ZIP；保留旧 Git v1 载荷位置、用户 `payload` 目录与两种同名 Git 用户文件回归 |

## 3. 本轮额外修正

| 编号 | 现象 | 根因 | 修复 |
|---|---|---|---|
| Y1 | F01 新测试最初仍把旧草稿判给 B | 2 秒时间容差大于测试的 1.2 秒间隔 | 时间证据容差改为 1 秒；测试间隔改为 2.2 秒并分两段建立时间关系 |
| Y2 | 导入预览对 `assets/imported` 普通文件夹具提前失败 | 目录身份取了“最近已存在条目”而非目录 | 目录身份改用最近的已存在目录祖先，普通文件占用留给提交阶段返回“复制附件失败” |
| Y3 | E2E 克隆空远端时带 `branch` 失败 | 空 bare 远端没有该分支 | 保留原空远端用例不带分支；新增两个有提交的本地远端覆盖来源/分支冻结 |
| Y4 | E2E 断言克隆来源不一致时 `error.code` 为空 | 该异步命令的拒绝值是字符串消息 | 断言兼容消息文本，并额外核对目标目录未创建 |

## 4. 变更范围

### 主要修改文件

- `src-tauri/src/services/storage.rs`（F01：逐条目证据、claim 时间、部分迁移、认领冲突）
- `src-tauri/src/state.rs`（F01：启动迁移使用 claim 证据；F02：`effective_config_for`）
- `src-tauri/src/commands/git.rs`（F02：克隆来源工作区与远端校验）
- `src-tauri/src/services/sync.rs`（F02：远端等价比较供克隆入口复用）
- `src-tauri/src/filesystem/paths.rs`（F07：真实父目录写入校验、目录身份）
- `src-tauri/src/services/notes.rs`（F07：`create_at`/预览使用真实父目录）
- `src-tauri/src/commands/open_files.rs`（F07：预览令牌含目录身份、附件祖先校验）
- `src-tauri/src/services/backup.rs`（F09：UTF-16 路径上限、创建/恢复统一校验）
- `src/stores/note-session.ts`（F06：退出编辑锁）
- `src/features/editor/editor-adapter.ts`、`MarkdownEditor.vue`、`EditorPane.vue`、`QuickCaptureView.vue`（F06：动态只读）
- `src/features/sync/clone-binding.ts`、`SyncCenter.vue`、`src/services/git.service.ts`（F02：冻结来源与命令参数）
- `tests/unit/{workspace-isolation,clone-binding}.test.ts`
- `tests/e2e/g1-rework-flow.mjs`
- `quicknote-delivery/G1/EVIDENCE/r5-*`

## 5. 数据写入范围与迁移

| 数据 | 位置 | 本轮变化 |
|---|---|---|
| 旧路径哈希数据 | `index/`、`workspaces/`、`trash/`、`recovery/`、`sync/`、`cloud/bindings/` | 自动迁移改为逐条目证据；未证实条目保留源位置并登记 pending |
| 迁移归属 | `partition-claims.json`、`legacy-pending.json` | claim 记录首次比较时间；部分迁移保持 pending；认领冲突不删 pending |
| 克隆配置 | `config.json` 的 `giteeWorkspaceRemotes` | 来源 Workspace 与远端显式贯穿克隆入口；非当前库按 UUID 写绑定 |
| 笔记/附件写入 | 用户工作区 | 写入前校验真实父目录；目录链接到库外时拒绝且无残留 |
| 备份/恢复 | 用户选择的位置 | 相对路径按 UTF-16 计数；创建与恢复同一约束；超限创建前拒绝 |

## 6. 变更与回退

- 回退方式：回退产品代码提交 `63f3082` 即可；未改变 Markdown 文件格式、笔记目录结构或远端仓库。
- 迁移可重复：每个条目先复制并核对，写入 completed 前删源；部分迁移保持 pending，可用同一时间证据重试。
- 失败恢复：退出失败释放编辑锁并保留会话/草稿；导入失败清理本次附件与空目录；备份/恢复失败不发布目标。
- 前端回退：克隆冻结与退出只读为增量行为；旧草稿/旧备份格式仍兼容。

## 7. 验证命令与结果

```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
npm run typecheck
npm run lint
npm run test
npm run test:e2e:g1
npm run test:e2e:g1-rework
node tests/e2e/g1-legacy-upgrade.mjs
npm run test:e2e
npm run test:e2e:m5.2b
npm run tauri build
```

结果：Rust **228/228**、Vitest **92/92**、G1 Core **34/34**、G1 返工 **123/123**、旧版升级 **9/9**、M1–M5 **123/123**、M5.2-B **13/13**；fmt/clippy/typecheck/lint 全部通过；NSIS 构建成功。
删除测试仅使用临时目录；`delete_preview_rejects_directory_with_symlink` 实际执行并通过。

## 8. 快照与候选包

- 起点快照：`753bd8e6029bb029d9da3657f2b01d560f744a82`
- 本轮产品代码快照：`63f3082862a5c7708b0df9b473da6143a683aef8`（未推送）
- 候选安装包：`src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe`
  - 版本：`0.1.0`
  - 大小：**5,799,783 字节**（5.53 MiB）
  - SHA-256：`88F06BBD8313C1288FCE1A59DA71E6E560593414F739CE319B7B726C1150F0DB`
  - 构建命令：`npm run tauri build`
  - 构建时间：2026-11-22 14:33

## 9. 待补（环境受限，BLOCKED）

1. 干净安装候选包，复核 Capabilities/RegisteredApplications、默认值与 UserChoice 未被改写；在 Windows「默认应用」中手动选择 QuickNote。
2. 升级安装后复测；卸载后确认只清理 QuickNote 自有注册。
3. Explorer 双击/右键「打开方式」冷/热启动 `.md`、`.markdown`（中文、空格、多文件）。
4. 真实 Gitee 仓库与真实 GitHub 账号验收（属 G4）。
5. 物理中文输入法与真实 OS 拖拽的既有回归项（沿用 M4 结论）。
