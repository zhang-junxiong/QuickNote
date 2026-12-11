# QuickNote G3 真实 OpenAI 补充复审

**独立复审结论。** 2026-11-23 的受测 Windows 调试快照对 A0-01、A6-01 均为 `PASS`。该结论限于这两项及下文绑定的快照。OpenAI 项目级留存设置为 `NOT_RUN`。

## 受测快照

- 时间为 2026-11-23 10:18:59（UTC+8）。Windows Build 26200，Node v24.14.0。执行记录显示，用户授权使用隔离实例中已有的测试凭据，AppData、WebView 和工作区均位于临时测试根，仅使用一篇合成 Markdown。烟测在合成库保留了每次、每日和每月各 US$0.05 的应用内额度。独立 Reviewer 复核了代码和归档的脱敏证据，本轮真实调用由执行侧完成。 [执行记录](EVIDENCE/real-service/README.md)
- Git HEAD 为 `5612d300230fec52c7b55a8af4da5f5e8abb7247`。独立重算六个列入清单的增量文件 SHA-256，**6/6** 匹配，产品文件变更路径与清单相符。以 HEAD 为基准的六路径完整索引补丁 SHA-256 为 `F7B3D31479DF205662D8E37D43F86848DF87C0742DD9167413BA57FF8D911268`，`git diff --check` 通过。 [快照清单](EVIDENCE/real-service/windows-snapshot.json)
- 独立重算调试版 `quicknote.exe` SHA-256 为 `6CDD332D24D95DB564DC62320719ED11BC0DEAB63B7271613583448F95EF5545`，烟测脚本 SHA-256 为 `F3BCCD5F7ED643269C979FEC427EEC102F0CC86F696D3C66BB1DABF09B4AA9E4`，均匹配执行记录。对比原独立受审提交 `21ad830c896cf05917928d3a6b7f9b6fffbd2062`，请求构造、结算、索引和整理服务、依赖锁定及 Tauri 配置一致。增量涉及 AI 设置目录选择 IPC、目录列表、预算滑块与精确金额。 [快照清单](EVIDENCE/real-service/windows-snapshot.json) · [原独立验收](STAGE_ACCEPTANCE_REPORT.md)

## 验收结果

| 用例 | 证据级别 | 独立复核结果 | 结论 |
| --- | --- | --- | --- |
| A0-01 | 真实服务、源码及已归档 Mock | 固定 HTTPS 端点分别成功完成一次 `/v1/embeddings` 和一次 `/v1/responses`。运行时仅接受 HTTP 2xx 成功响应，核对返回模型与 token 用量。烟测生成一个向量片段和一份可审阅整理预览。两条结算与运行输出相符，预留和未知费用均为 0。Responses 由源码及 Mock 核对 `store: false`，Embeddings 使用该端点的最小请求合同。401、配额、限流、超时与断网沿用已验 Mock。项目级留存配置单列为 `NOT_RUN`。 [烟测输出](EVIDENCE/real-service/windows-openai-smoke.jsonl) · [本机账本](EVIDENCE/real-service/settled-usage.json) · [请求实现](../../../../src-tauri/src/services/ai_runtime.rs#L776) · [原 Mock](EVIDENCE/reviewer/g3-mock.log) | `PASS` |
| A6-01 | Windows 且真实服务 | 合成原稿预期和观测 SHA-256 一致，候选整理未写入原文且已丢弃。关闭同库 AI 后，索引重建返回 `AI_DISABLED`，账本维持原两条结算。笔记读取、基础 Wiki 发布、既有 Wiki 手工编辑、包含原稿和编辑后 Wiki 的 ZIP 恢复、无远端配置时的本地同步状态均通过。执行记录显示应用已切回原隔离工作区。 [烟测输出](EVIDENCE/real-service/windows-openai-smoke.jsonl) · [停用后复验](EVIDENCE/real-service/offline-after-disable.json) · [执行记录](EVIDENCE/real-service/README.md) | `PASS` |

| OpenAI 模型 | 输入 token | 缓存输入 token | 输出 token | QuickNote 本机结算 |
| --- | ---: | ---: | ---: | ---: |
| `text-embedding-3-small` | 46 | 0 | 0 | US$0.000001 |
| `gpt-5.4-mini-2026-03-17` | 237 | 0 | 82 | US$0.000547 |
| 合计 | 283 | 0 | 82 | **US$0.000548** |

按受审代码的费率和逐请求向上取整独立复算，两条账目分别为 1 和 547 美元微单位，与脱敏账本及烟测输出一致。合成原稿 SHA-256 `4cd72bce6563d8f9016be648c74b010ca1b173a1d78b370489b246e535c355dc` 亦由烟测固定文本独立重算一致。金额证据来自应用按 API 返回 token 结算的本机账本。 [费用实现](../../../../src-tauri/src/services/ai_runtime.rs#L743) · [本机账本](EVIDENCE/real-service/settled-usage.json)

## 结论的适用范围

- A0-01 矩阵要求核对端点留存设置，本次核对了应用控制的请求参数。OpenAI 项目级留存和滥用监控设置缺控制台证据，记 `NOT_RUN`。成功响应与 `store: false` 只支持上述端点级结论。 [安全与隐私规范](../../QuickNote_Planning_Package/SECURITY_AND_PRIVACY.md) · [取证说明](EVIDENCE/real-service/README.md)
- 既有 G3 NSIS 候选仍绑定 `21ad830`。独立重算候选 SHA-256 与原清单一致，为 `3D4C78DA65575F13C1D02B3477FE91973F78420E09927ABA27414CD8FBC3B947`。本轮 Windows 真实请求的执行对象为含设置增量的调试构建，原候选的受审快照及原报告保持各自的记录。 [原独立验收](STAGE_ACCEPTANCE_REPORT.md) · [原候选清单](EVIDENCE/candidate.sha256)
- 两项复审均无剩余阻塞。若按含设置增量的快照签发整阶段结论，目录授权与预算设置相关的 A1-01、A1-02、A1-03 仍需按该快照核验。此次核对了增量范围和归档证据，使用的调试程序及被审查的文件已精确到摘要。 [快照清单](EVIDENCE/real-service/windows-snapshot.json) · [G3 验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)

## 归档证据 SHA-256

| 文件 | 独立重算 SHA-256 |
| --- | --- |
| [README.md](EVIDENCE/real-service/README.md) | `702EBCC51D2A5C56D83A74FFDF7871FEE02B1B618006A7E248A79CAEDB92FB1F` |
| [windows-openai-smoke.jsonl](EVIDENCE/real-service/windows-openai-smoke.jsonl) | `C403D15D789443BF52D884422AC1D0B002AD1E9B29D83F6BB0B5C728CB89A77B` |
| [settled-usage.json](EVIDENCE/real-service/settled-usage.json) | `C8A187B6585F65A5ACC2C0D9F516443F03AA2FD91C5A1AF5767FA7CAD82170D6` |
| [offline-after-disable.json](EVIDENCE/real-service/offline-after-disable.json) | `BAEEB03D978D85D174BA2A5B23FBB737B44A3B9FF7518025C125C32EFFE158F1` |
| [windows-snapshot.json](EVIDENCE/real-service/windows-snapshot.json) | `850E83262DC45057CE135B6187728429C52FD7A8CBCC5759D3519DF86297E3C8` |
