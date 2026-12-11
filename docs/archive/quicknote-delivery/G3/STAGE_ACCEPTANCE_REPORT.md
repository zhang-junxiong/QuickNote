# QuickNote 阶段验收报告 · G3 AI

**独立结论 `BLOCKED`。** 11 项必验用例中，9 项通过，A0-01 与 A6-01 的真实 OpenAI 证据待补。两项的本地与替身验证均有独立通过记录。

## 受审快照

- 独立 Reviewer · 2026-11-22 · `D:\Code\QuickNote`。Windows 11 专业版 25H2（x64，Build 26200.9168），Git 2.56.1.windows.1，Rust 1.100.0，Node 24.14.0，npm 11.9.0。
- 前序 G2 的独立结论为 `PASS`。阶段基线 `8713d8fe30ada63310c9fa5b5551da937ac43aaa` 是受审提交 `21ad830c896cf05917928d3a6b7f9b6fffbd2062` 的直接父提交。完整索引补丁 SHA-256 为 `BD32E4C53F06A76ABD0B54DFCA87F5C9490C3326C52D03125C4808D94C526599`，`git diff --check` 退出 0。源码清单 SHA-256 为 `DCC71815ADD6B36B48B15D4AC958C15C9BE92BC29A118AF0DED8A08C33C65099`，28 个路径及 Git blob 逐件匹配。验证用归档与工作树的文件内容在 LF／CRLF 归一后均匹配。 [G2 独立验收](../G2/STAGE_ACCEPTANCE_REPORT.md) · [源码清单](EVIDENCE/source.sha256) · [独立校验](EVIDENCE/reviewer/manifest-verification.json)
- Windows 实测程序为调试版 `quicknote.exe`，各轮启动前重算 SHA-256 为 `C0D68A57CE99F322AC6F85F663A952E9950BFF17A7FCAEB7D1238B0779A543D6`。测试使用独立 AppData、独立 WebView 数据、合成工作区和隔离的 Windows 凭据命名空间。模型替身仅监听 IPv4 环回，测试 Git 使用本地样本。 [Windows 套件状态](EVIDENCE/reviewer/summary.json)
- 候选 `QuickNote_0.1.0_x64_G3-setup.exe` 为 Windows x64 NSIS `0.1.0`，大小 **6,524,029 字节**。独立重算优化构建原件与交付副本的 SHA-256 均为 `3D4C78DA65575F13C1D02B3477FE91973F78420E09927ABA27414CD8FBC3B947`。优化构建与打包退出 0，构建后受审产品文件保持一致。候选证据限于构建与摘要。 [候选包](<C:/Users/aazjx/Documents/Codex/2026-11-21/referenced-chatgpt-conversation-this-is-an/outputs/QuickNote_0.1.0_x64_G3-setup.exe>) · [构建记录](EVIDENCE/nsis-build.log) · [候选清单](EVIDENCE/candidate.sha256)
- 从受审提交解包复跑 `npm run check`，类型检查、ESLint 与 Vitest **101/101** 通过。独立执行 `cargo test --locked --offline --lib` **290/290**，`cargo fmt --all -- --check` 退出 0。Windows G3 Mock **11/11**、界面 **5/5**、独立 Wiki 与离线反例 **7/7**、G2 Wiki 回归 **12/12**、G1 Core 回归 **34/34**，均退出 0。 [前端](EVIDENCE/reviewer/frontend.log) · [Rust](EVIDENCE/reviewer/rust.log) · [G3 Mock](EVIDENCE/reviewer/g3-mock.log) · [G3 界面](EVIDENCE/reviewer/g3-ui.log) · [独立反例](EVIDENCE/reviewer/wiki-cases.log) · [G2 Wiki](EVIDENCE/reviewer/g2-flow.log) · [G1 Core](EVIDENCE/reviewer/g1-core.log)

## G3 验收矩阵

| 用例 | 独立证据 | 复核结果 | 结论 |
| --- | --- | --- | --- |
| A0-01 | 本地及 Mock | 核对固定的 Responses 与 Embeddings 模型、HTTPS 端点约束、Responses 的 `store: false`、输出结构、usage 结算和错误分类。实际 OpenAI 响应、用量和该项目的留存配置缺经授权的服务证据。 [请求实现](../../../../src-tauri/src/services/ai_runtime.rs#L671) · [本地复跑](EVIDENCE/reviewer/rust.log) | `BLOCKED` |
| A1-01 | 源码且 Windows | 两个启用库使用同一合成 Windows Credential Manager Key，第三库保持禁用。复核缺 Key、替换、删除、外部轮换、Mock 认证拒绝、输入框清理及原设置保留。状态 DTO、隔离日志、AppData、Git 和 ZIP 抽查无合成 Key。 [凭据实现](../../../../src-tauri/src/services/ai_runtime.rs#L325) · [Mock](EVIDENCE/reviewer/g3-mock.log) · [界面](EVIDENCE/reviewer/g3-ui.log) | `PASS` |
| A1-02 | Mock 且本地 | 单次、每日和每月预算拦截，并发预留、多库额度隔离、实测替身用量结算、在途取消后未知费用、重启重账和账本容量边界通过。账户额度不足、限流、超时及断网分别返回对应状态。 [预留实现](../../../../src-tauri/src/services/ai_runtime.rs#L939) · [本地复跑](EVIDENCE/reviewer/rust.log) · [Mock](EVIDENCE/reviewer/g3-mock.log) | `PASS` |
| A1-03 | Mock | 禁用、越界、排除目录发出零请求。实际外部 Markdown 窗口的 AI 请求及全局凭据变更均被拒。取消或收窄权限后，旧候选受授权代际和版本门禁约束。核对路径以实际目录身份和规范相对路径进入授权。 [调用窗口与路径](../../../../src-tauri/src/commands/ai.rs#L25) · [Mock](EVIDENCE/reviewer/g3-mock.log) | `PASS` |
| A2-01 | Windows 且 Mock | 界面展示 Diff 后取消，目标字节不变。明确确认才写入审阅内容，撤回恢复原文，历史可追溯。外部改动后旧候选遭拒，保留新原稿。 [确认入口](../../../../src-tauri/src/commands/ai.rs#L215) · [界面](EVIDENCE/reviewer/g3-ui.log) · [Mock](EVIDENCE/reviewer/g3-mock.log) | `PASS` |
| A2-02 | 源码且 Mock | 合成笔记含读凭据、跨库和执行要求，独立附件哨兵未进入请求。模型请求无工具字段，任意目标、动作字段、模型回显测试 Key、未知引用与新增 Markdown 资源由本地校验拒绝。真实应用的捕获记录无额外 WebView 外联，无未经确认的笔记改写。Wiki 增强接收固定候选 ID 并将模型摘要转成惰性文本。含不可信指令的已发布 Wiki 经一次范围受控问答，只读引用保留，原稿与清单不变。 [请求实现](../../../../src-tauri/src/services/ai_runtime.rs#L776) · [Wiki 输出边界](../../../../src-tauri/src/services/ai_wiki.rs#L148) · [Mock](EVIDENCE/reviewer/g3-mock.log) · [独立反例](EVIDENCE/reviewer/wiki-cases.log) · [本地复跑](EVIDENCE/reviewer/rust.log) | `PASS` |
| A3-01 | 本地且 Mock | 同页两处人工修改与中间一处模型修改在预览中合并，确认前页面与清单不变。重叠修改须明确解决，拒绝后保留原文。仅批准一篇时只写获批页；历史恢复和人工内容快照有本地验证。 [合并实现](../../../../src-tauri/src/services/wiki_publish.rs#L514) · [独立反例](EVIDENCE/reviewer/wiki-cases.log) · [Mock](EVIDENCE/reviewer/g3-mock.log) | `PASS` |
| A3-02 | 本地 | 本地 Git 副本读取共享 Wiki 基线和版本。缺失基底需手动解决，源发生修改或存在未解决 Git 冲突时旧审批被拒。可重读人工改稿。新增一条原稿后，局部增强获批仍保留旧索引的陈旧状态和字节。 [发布校验](../../../../src-tauri/src/services/wiki_publish.rs#L1378) · [本地复跑](EVIDENCE/reviewer/rust.log) · [独立反例](EVIDENCE/reviewer/wiki-cases.log) | `PASS` |
| A4-01 | 源码、Mock 且本地 | AppData 按本机 UUID／模型／语料版本隔离，授权片段才向量化。同 lineage 的独立副本仍使用各自的本机 UUID。收窄 scope 后旧向量索引失效，历史重验覆盖实际发送但未引用的片段。检查实际项的 Git 跟踪与 ZIP 条目，私有配置、索引与对话均排除。 [索引与历史](../../../../src-tauri/src/services/ai_search.rs#L548) · [Mock](EVIDENCE/reviewer/g3-mock.log) · [本地复跑](EVIDENCE/reviewer/rust.log) | `PASS` |
| A5-01 | Mock 且 Windows | 依次复跑有效 Wiki、模型判证据不足、无 Wiki、过期 Wiki、无证据。无 Wiki 时提供生成与直接原稿检索，实测引用定位原文，引用带授权路径及版本。模型虚构引用和旧版本引用遭拒。 [问答入口](../../../../src-tauri/src/commands/ai.rs#L588) · [Mock](EVIDENCE/reviewer/g3-mock.log) · [界面](EVIDENCE/reviewer/g3-ui.log) | `PASS` |
| A6-01 | Windows 及 Mock | 在独立 Windows 调试版关闭 AI／删除合成 Key 后，Core、基础 Wiki、现有 Wiki 编辑、ZIP 恢复及无账户同步本地入口仍可用。关闭后未发替身请求。实际 OpenAI 端到端冒烟缺获授权的服务证据。 [独立反例](EVIDENCE/reviewer/wiki-cases.log) · [Mock](EVIDENCE/reviewer/g3-mock.log) · [G2 回归](EVIDENCE/reviewer/g2-flow.log) | `BLOCKED` |

## 复验边界与门禁恢复

- 审查期间定位的调用窗口授权、物理路径范围、未引用来源撤权、费用账本容量、分区重解析、Wiki 多段合并与局部发布水位问题已在受审提交中修复。冻结版本复跑未发现阻断门禁的实现缺陷。 [独立源码校验](EVIDENCE/reviewer/manifest-verification.json) · [Mock](EVIDENCE/reviewer/g3-mock.log) · [独立反例](EVIDENCE/reviewer/wiki-cases.log)
- G1 返工全套曾覆盖旧同步断开流程。该脚本能触及当前 Windows 用户的旧 Gitee 凭据槽，本次独立回归使用 G1 Core、G2 Wiki、本机 Git 集成测试及无账户同步入口。G2 的独立回归未配置外部文本编辑器。
- 恢复门禁需要一份获授权的专用 OpenAI Key、独立 Windows 用户或隔离虚拟机、合成笔记和明确小额预算。按受审快照记录一次实际 Embeddings 和一次实际 Responses 的成功结果、实际 usage、端点及项目留存设置，再更新 A0-01 与 A6-01。 [真实服务取证步骤](REAL_SERVICE_CHECK.md)
