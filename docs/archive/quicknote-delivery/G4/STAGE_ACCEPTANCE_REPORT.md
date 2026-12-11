# QuickNote G4 独立验收报告

**G4 门禁结论 `BLOCKED`。** 固定快照的独立 Windows 本地复跑通过。矩阵要求的双平台真实账号与远端验证、完整 Windows 安装矩阵缺少对应证据。 [验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)

## 受审快照

- 独立 Reviewer Agent 于 2026-11-23 执行。受审仓库 `D:\Code\QuickNote`，Windows 11 Pro x64 build 26200，Git `2.56.1.windows.1`、Rust `1.100.0`、Node `v24.14.0`。使用隔离 AppData、WebView、凭据槽、本地 Git 样本和 Mock，真实服务与远端写入待授权。 [运行记录](EVIDENCE/reviewer/windows-rerun.json)
- 用户批准基线 `c1981ded168db5157ab8721bfeca60763c3751aa`。两段开发与修复提交依次为 `187b8a180e2191940c42e91085bf1f5b37dbd62b` 与 `d63af59d7383156948d875d1a744e8367b9c0219`，受审 Git tree `450e059b5fd00e1f4c8249423ca2ef800725fb09`。`git diff --check` 退出 0，按 Git blob 核验清单 **51/51**，覆盖 46 个变更路径。调试程序 SHA-256 `1612FD0C8DBC0AFBD6B960852E9200378843D9E60748D9D5DFB8350FEEA1003D`。用户截图与本地规划包位于受审树外。 [源码独立校验](EVIDENCE/reviewer/manifest-verification.json)
- 前序门禁沿 Git 提交链承接，三份结论沿用各自审核快照。 [G1 Core 2.0](../G1/FINAL_ACCEPTANCE.md) · [G2 Wiki 1.0](../G2/STAGE_ACCEPTANCE_REPORT.md) · [G3 AI](../G3/FINAL_ACCEPTANCE_REPORT.md)
- 候选包 `QuickNote_0.1.0_x64_G4-setup.exe`，Windows x64 NSIS，6,726,731 字节，SHA-256 `33605D888F221F9D1D4F697F5182CA719FD1C7B0C547DB9898CC8A3825543651`. [构建元数据](EVIDENCE/candidate.json) · [候选独立校验](EVIDENCE/reviewer/candidate-verification.json)

## 矩阵逐项

| 矩阵 | 证据级别 | 核查结果 | 结论 |
| --- | --- | --- | --- |
| S1-01 | 源码、本地 Git、旧版迁移 E2E | 工作区 UUID 分区、旧绑定认领及同步状态拦截在同一工作区解析链上。混合旧条目待认领，失败可重试。旧 Gitee 设置、Token 删除及本地 Git 22/22 独立复跑，旧版升级 9/9、既有 GitHub 设备流 Mock 13/13 有开发证据。 [迁移与分区](../../../../src-tauri/src/state.rs#L1093) · [M5 独立复跑](EVIDENCE/reviewer/windows-m5.log) · [旧版升级](EVIDENCE/dev/g1-legacy-final.log) · [GitHub Mock](EVIDENCE/dev/m5_2b-flow-combined.log) | `PASS` |
| S1-02 | Windows、Mock | 两库分别设置关闭、启用、暂停。关闭／暂停阶段仓库请求为零，启用先读本机状态，另一库保持启用。账号变化后绑定仍指原身份，另一账号保持可访问。最终 Rust 用例另验证注销只移除选中身份的凭据。 [模式入口](../../../../src-tauri/src/commands/sync.rs#L46) · [独立复跑](EVIDENCE/reviewer/windows-g4.log) · [最终 Rust](EVIDENCE/dev/rust-reviewed.log) | `PASS` |
| S2-01 | 源码、Windows、Mock | Gitee 个人 PAT 路径与 GitHub Device Flow 的开发证据已核查。Gitee 模拟两账号、列表、选择及单次创建私仓，GitHub 旧 Provider 流程使用 Mock。真实服务认证、限权、过期／撤销和创建私仓待验证。当前实现采用直接桌面授权，Broker 专项记录为 `N/A`。 [认证设计](CLOUD_AUTH.md) · [独立复跑](EVIDENCE/reviewer/windows-g4.log) · [GitHub Mock](EVIDENCE/dev/m5_2b-flow-combined.log) | `BLOCKED` |
| S2-02 | Windows、Mock | 合成 Gitee 账号列表隔离，绑定固定首次选择的账号。模拟撤权仅影响对应账号，其他库保持可用。缺少两个平台各两个获授权身份、实际仓库归属、只读和服务端撤权结果。 [凭据校验](../../../../src-tauri/src/cloud/credential_service.rs) · [独立复跑](EVIDENCE/reviewer/windows-g4.log) | `BLOCKED` |
| S3-01 | Windows、环回 Git 实际传输 | Gitee Mock 经真实 Git smart HTTP 推送与拉回，独立副本验证同 lineage、异 UUID，检查已发布 Wiki、远端附件路径和共享元数据，私有哨兵未进入 Git。M5 在本机 bare Git 验证旧 PAT 设置和使用入口。缺少双平台真实服务、旧 Gitee PAT 真实 HTTPS 和第二设备实际往返。 [克隆入口](../../../../src-tauri/src/git/sync.rs#L506) · [独立 G4](EVIDENCE/reviewer/windows-g4.log) · [独立 M5](EVIDENCE/reviewer/windows-m5.log) | `BLOCKED` |
| S3-02 | Windows、环回与本地 Git、Rust | 改动后旧预览拒绝，远端提交不变。独立复跑覆盖双分支合并、保留本地／远端内容和另存两个版本。最终 Rust 测试覆盖远端改动失效、删除对修改、二进制冲突、取消和网络失败；独立 G4 验证同步后 Wiki 标记陈旧。真实平台断网、权限拒绝、取消及重试场景待验证。 [独立 M5](EVIDENCE/reviewer/windows-m5.log) · [独立 G4](EVIDENCE/reviewer/windows-g4.log) · [最终 Rust](EVIDENCE/dev/rust-reviewed.log) | `BLOCKED` |
| S3-03 | 源码、Windows 本地 Git 与 Rust | 核对共享 lineage、Wiki 元数据、对象与历史秘密扫描，Git 执行限制和临时认证边界；独立 E2E 检查合成凭据未出现在数据／日志，私有哨兵不入 Git。审核发现的暂存变更窗口、合并提交及 Windows 同名路径风险已在冻结快照复核关闭，实际 NTFS 硬链接用例通过。 [待推送校验](../../../../src-tauri/src/git/payload.rs) · [索引与 blob 校验](../../../../src-tauri/src/git/review_index.rs) · [树路径检查](../../../../src-tauri/src/git/tree_paths.rs) · [最终 Rust](EVIDENCE/dev/rust-reviewed.log) | `PASS` |
| R1-01 | Windows 11、安装级部分证据 | Windows 11 x64 实际安装并注册两种扩展名，直接调用已登记的命令完成 `.md` 冷启动与同进程 `.markdown` 热激活。历史 G3 `0.1.0` 覆盖升级到 G4 `0.1.0` 后两库 UUID、笔记、附件、Wiki 和离线检索保留。正常退出、卸载及原默认选择保持通过。缺 Windows 10、系统默认应用实际选择与 Explorer 界面操作及故障回退。 [Windows 11 安装记录](EVIDENCE/windows-install.jsonl) | `BLOCKED` |
| R1-02 | Windows、隔离本地与 Mock | 独立 G4 5/5、M5 22/22，覆盖笔记／Wiki／附件、AI 关闭及仅本地检索、Sync 独立状态、ZIP 包含历史恢复。开发兼容性证据含 G1 Core 34/34、返工 123/123、退出 5/5、旧版升级 9/9，M1–M5 123/123、最终快照补跑 G2 Wiki 12/12、G3 Mock 11/11、G3 Windows 原生界面 9/9。M3 使用已有固定样本和阈值并验证恢复，记录 1,100,112 字节文档 511 ms、200 表格 636 ms、500 图片引用 680 ms。 [独立运行](EVIDENCE/reviewer/windows-rerun.json) · [兼容回归索引及快照边界](EVIDENCE/README.md) · [G2 最终复跑](EVIDENCE/dev/g2-reviewed.log) · [G3 最终 Mock](EVIDENCE/dev/g3-reviewed.log) · [G3 最终原生界面](EVIDENCE/dev/g3-ui-reviewed.log) | `PASS` |
| R2-01 | 源码、Windows 构建与独立校验 | 源码清单、NSIS 构建产物与交付副本已逐件核对。门禁和正式发布分别判定，公开客户端配置、安装与回退边界有记录。 [候选独立校验](EVIDENCE/reviewer/candidate-verification.json) · [构建记录](EVIDENCE/candidate.json) · [使用指南](USER_GUIDE.md) · [回退](ROLLBACK.md) · [最终发布审计](FINAL_RELEASE_AUDIT.md) | `PASS` |

## 本轮发现与复验条件

- 首个受审提交在重验预览后仍重读可变文件和实时 Git 暂存区，确认时的内容可能与待提交 blob 不一致。修复使用私有暂存区、原始字节摘要和固定的提交树。分歧合并固定预期树与父提交，异常保留本机合并现场。路径检查在检出前拒绝大小写冲突，读取时按文件句柄拒绝硬链接。用最终 Rust 定向反例和独立 M5/G4 补证。 [同步提交](../../../../src-tauri/src/git/sync.rs#L1394) · [合并](../../../../src-tauri/src/git/sync.rs#L1503) · [本地反例](EVIDENCE/dev/rust-reviewed.log)
- 常规非强制 Git 推送前重新读取远端分支。分支如果恰在最后一次查询与推送之间被删除，常规 Git 仍可能重建该分支。尚缺真实平台竞争验证；保留于 S3-02 的后续复验范围。分歧合并使用 `git merge-tree --write-tree`，当前验证覆盖 Git for Windows 2.56.1，较旧版本未实测。 [推送及远端校验](../../../../src-tauri/src/git/sync.rs#L1780)
- 续审需授权测试用 GitHub App 公开 Client ID、两平台各两个可区分身份及私有测试仓、只读／撤权权限和写入范围。再以候选包实测克隆、同步、冲突与恢复，并补有授权的 Windows 10/11 x64 系统默认应用选择及兼容性。 [最终发布审计](FINAL_RELEASE_AUDIT.md)
