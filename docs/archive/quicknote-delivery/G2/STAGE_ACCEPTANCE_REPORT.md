# QuickNote 阶段验收报告 · G2 Wiki 1.0

**独立结论 `PASS`。** G2 的八条必验项通过。本结论绑定下列源码快照与 Windows 候选。

## 受审快照

- Reviewer 为独立 G2 Reviewer。复验日期为 2026-11-22，仓库为 `D:\Code\QuickNote`。Windows 11 25H2 `26200.9168` x64，Git for Windows 2.56.1，Rust 1.100.0，Node 24.14.0。Windows 复验使用独立 AppData、WebView 和合成数据，Git 仅使用本地副本。
- 前序 G1 独立 `PASS` 随 `64d506d` 归档。阶段基线 `2003cc08f0178248fe66281b7729a198e50734d1` 是受审提交 `f5770c89a799ad65b7021a68761132ffb9e5ce2a` 的直接父提交。`git diff --check` 退出 0。基线至受审提交的完整二进制格式补丁独立重算 SHA-256 为 `B7B62823161CB2F26669FCDFC3E651AD9B32DE47F6738FA8FC2AEBFB8596E175`。 [G1 独立结论](../G1/FINAL_ACCEPTANCE.md) · [独立补丁校验](EVIDENCE/reviewer/git-patch-sha256.txt)
- 源码清单 SHA-256 为 `50B9E62A06B389A2CD6BB9DBD6091C215C712013D5F9879860656AD9E425C293`。清单包含该提交相对基线的 36 个文件。独立核对构建工作树原始字节 36/36 匹配，Git 归档和工作树的 36/36 差异仅为 LF／CRLF。前端复验使用从受审提交导出的 Git 归档。开发树的截图和交付文档继续由原工作流管理。 [交付清单](EVIDENCE/source.sha256) · [独立源码校验](EVIDENCE/reviewer/manifest-verification.json)
- Windows 调试版实测程序 SHA-256 为 `32F603FA0154564EBE3671DED42DDDD1461D78AE168B4907190398D52A645917`。NSIS x64 候选 `QuickNote_0.1.0_x64_G2-setup.exe` 为 `0.1.0`，大小 **6,120,312 字节**。独立计算交付副本与构建原件的 SHA-256 均为 `3100C49A7B255BBE30CDA043FB751473A9066C9022EED6C8EBDAD650982663C0`，与开发清单一致。优化构建和 NSIS 打包完成，构建后产品文件与受审提交一致。 [候选包](<C:/Users/aazjx/Documents/Codex/2026-11-21/referenced-chatgpt-conversation-this-is-an/outputs/QuickNote_0.1.0_x64_G2-setup.exe>) · [构建记录](EVIDENCE/nsis-build.log) · [候选清单](EVIDENCE/candidate.sha256) · [独立候选校验](EVIDENCE/reviewer/candidate-verification.json)
- 独立复跑 `npm run check` 通过类型检查、ESLint 和 Vitest **101/101**。独立执行冻结 Rust 测试程序副本并隔离临时目录，**259/259** 通过。Windows 业务脚本 **13/13**，独立新增反例 **4/4**，实进程重启复验通过。 [前端复跑](EVIDENCE/reviewer/frontend-f5770c89.log) · [Rust 复跑](EVIDENCE/reviewer/rust-f5770c89.log) · [Windows 联测](EVIDENCE/reviewer/wiki-flow.log) · [独立反例](EVIDENCE/reviewer/reviewer-cases.log)

## G2 验收矩阵

| 矩阵行 | 独立证据级别 | 核验过程和结果 | 结论 |
| --- | --- | --- | --- |
| W1-01 | Windows 且本地 | 在独立、无凭据的 Windows 应用中配置源目录并生成候选。默认递归收录 Markdown 和子目录，排除项跳过对应子树，同一实际源目录保持同一 Wiki ID。越界源拒绝，确认后才在规定路径建发布目录。本地 `scope_configuration_is_local_idempotent_and_rejects_private_directories` 通过。 [范围实现](../../../../src-tauri/src/services/wiki_scope.rs#L305) | `PASS` |
| W1-02 | 本地 | 独立父／子／孙夹具中，父级只引用最近子级的已验证 `OVERVIEW.md`，跳过子孙笔记、明确排除的目录及 Wiki 输出。重复预览无变更。子清单的发布 ID 损坏时，子 Wiki 显示冲突，父级排除坏摘要并继续剪枝。修复清单后父状态恢复 fresh。 [共享摘要校验](../../../../src-tauri/src/services/wiki_publish.rs#L635) | `PASS` |
| W2-01 | Windows | QuickNote 和独立 Vim 可读已发布文件。中文全文查询、结果到原稿、中文与空格编码图片均实测。原稿硬链接被禁止为来源，实际 Ctrl+点击普通 Markdown 链接也拒绝该别名。库外图片读取失败，远程图片没有加载。 [来源可用性](../../../../src-tauri/src/services/wiki_browse.rs#L124) · [受控正文读取](../../../../src-tauri/src/services/notes.rs#L61) | `PASS` |
| W2-02 | 本地 | 添加、编辑来源导致 stale，移动、删除导致 source_missing。已发布人工文本和旧引用保留并可重读。范围、添加未发布子 Wiki、有效子摘要边界和损坏清单均覆盖。不同路径的本地 Git 副本通过相对链接和发布源摘要校验。 [来源与编辑测试](../../../../src-tauri/src/services/wiki_integration_tests.rs#L200) | `PASS` |
| W3-01 | Windows 且本地 | 最初与更新均复验取消、单篇、拒绝和整批。独立更新反例核对取消后的清单与文件摘要，单篇后只有该篇发布记录进位，整批保留显式拒绝，最终全批批准后，磁盘文件的 SHA-256 与共享清单中的摘要一致，历次批准均有对应版本。 [审批入口](../../../../src/features/wiki/WikiReview.vue#L98) | `PASS` |
| W3-02 | 本地 | 人工编辑、历史预览与恢复、新版本创建和旧 Diff 失效通过。源或目标在确认前变化时，现稿和清单保持原样。独立恢复反例确认覆盖前的人工作为新历史条目可再次恢复，合成 UTF-8 LF 样本 SHA-256 恢复一致。本地故障注入覆盖发布中断续做，以及出现额外外部改动时保留文件并报错。 [人工历史快照](../../../../src-tauri/src/services/wiki_publish.rs#L887) · [中断测试](../../../../src-tauri/src/services/wiki_publish.rs#L1754) | `PASS` |
| W3-03 | 本地 Git | 独立运行两个真实本地 Git 副本的集成测试。不同路径和 Git 换行配置下重新发现 Wiki、发布历史、共享基线与来源。实际制造 manifest／Markdown 合并冲突，存在未合并索引或 Git 索引不可读时阻断写入，解决后重新判断 stale。跟踪清单无本机草稿、索引与私有标记。 [副本与基线](../../../../src-tauri/src/services/wiki_integration_tests.rs#L58) · [真实 Git 冲突测试](../../../../src-tauri/src/services/wiki_integration_tests.rs#L315) | `PASS` |
| W4-01 | Windows 且本地 | Windows 快速记录、Wiki 创建、编辑、搜索、ZIP 恢复和重启的组合通过。进程 `3212` 正常退出，`4184` 重开后仍识别恢复库、Wiki ID、正文版本及原稿搜索结果，再正常退出。独立校验 ZIP 38 个载荷文件均与清单、原库和恢复库 SHA-256 一致，其中 33 个为 Wiki 文件，包含父子两个 manifest。ZIP 未纳入 AppData、索引、草稿与候选。WebView 阻断外部请求的实测记录为零。 [重启记录](EVIDENCE/reviewer/restart.log) · [ZIP 哈希](EVIDENCE/reviewer/zip-hash-audit.json) | `PASS` |

## 前序回归与取证范围

- 受影响的笔记、附件、工作区、打开路由、版本竞争和备份路径由独立 Rust 与 Vitest 全量复跑覆盖。Windows 实测另通过 G1 快速记录及普通搜索。核对同一受审源码的开发回归，G1 Core 34/34、返工 123/123、退出 5/5、旧数据升级 9/9，M5 本地流程 22/22。 [G1 Core](EVIDENCE/g1-core.log) · [返工](EVIDENCE/g1-rework.log) · [退出](EVIDENCE/g1-quit.log) · [旧版数据](EVIDENCE/g1-legacy.log) · [M5 本地回归](EVIDENCE/regression-m5.log)
- 产品级 Windows 验证基于受审源码的调试桌面构建，采用本机 Vite 和受控 WebView。独立 Vim 读取使用 Windows 上的实际 Vim 进程。离线取证包括浏览器端阻断并记录外部请求，以及源码核对 Rust Wiki 读取、生成和手动发布路径。ZIP 样本为默认不含 Git 的备份，真实 Git 共享契约单独通过本地副本验证。Windows 安装、实际云服务与跨平台发布覆盖由 G4 验收矩阵处理。

## 缺陷及门禁

- 预审发现旧实现可能摄入损坏子清单的摘要、沿 Wiki 链接读取库外硬链接别名、在恢复旧版本时无法找回被替换的未发布人工编辑。三项均在冻结源码复验通过，当前快照无待修复门禁缺陷。
- `PASS` 仅适用于本报告绑定的受审提交和候选摘要。G3 开始由用户另行放行。
