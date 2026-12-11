# QuickNote G3 最终独立验收

**G3 独立结论为 `PASS`，11 项必验全部通过。** 结论绑定冻结源码、Windows 调试构建和下列 NSIS 候选。OpenAI 项目级数据留存设置尚未核验。 [验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)

## 受审快照和候选

- 独立 Reviewer · 2026-11-23 · `D:\Code\QuickNote`。Windows 11 25H2 x64（Build 26200.9168），Git 2.56.1.windows.1，Rust 1.100.0，Node 24.14.0。测试使用独立 AppData、WebView、合成工作区与 Mock 凭据命名空间。Windows 替身端点为 IPv4 环回，Git 回归使用本地样本。
- G2 独立 `PASS` 的归档提交和 G3 基线为 `8713d8fe30ada63310c9fa5b5551da937ac43aaa`。本轮冻结提交为 `dba0c1a4f533d72158cd76e036e36cb6b691e6f4`，Git tree 为 `d060aedf625197099a794745c5e4977803467aa7`。清单包含 29 个变更路径及 3 个锁定的依赖和打包配置，独立逐件核验 **32/32**。产品和测试完整索引补丁 SHA-256 为 `52a832ddcd22d13293df83a995cfbd3a22830b1c76f0b829a1317aa73703e996`，`git diff --check` 通过。 [G2 报告](../G2/STAGE_ACCEPTANCE_REPORT.md) · [源码清单](EVIDENCE/final/source.sha256) · [独立校验](EVIDENCE/final/reviewer/manifest-verification.json)
- Windows 独立 Mock 复测程序 SHA-256 为 `6CDD332D24D95DB564DC62320719ED11BC0DEAB63B7271613583448F95EF5545`，与 2026-11-23 真实 OpenAI 烟测程序逐字节一致。独立核对烟测时记录的 5 个产品和接口文件摘要与冻结源码一致，差异集中在测试驱动。真实烟测脚本摘要一致。此证据将真实请求及停用后的离线结果绑定到本轮产品代码。 [真实测试快照](EVIDENCE/real-service/windows-snapshot.json) · [独立真实服务复审](REAL_SERVICE_REVIEW.md) · [独立校验](EVIDENCE/final/reviewer/manifest-verification.json)
- 最终候选 `QuickNote_0.1.0_x64_G3-final-setup.exe` 为 Windows x64 NSIS `0.1.0`，大小 **6,537,096 字节**。构建退出 0，构建后的产品文件与冻结提交一致。独立重算构建原件和交付副本的 SHA-256 均为 `B2BB1BEDED3E87A800637F2E841595BEA71FBDDDBDA6014AAA4F2516C7219E5C`，与交付清单一致。 [最终候选](<C:/Users/aazjx/Documents/Codex/2026-11-21/referenced-chatgpt-conversation-this-is-an/outputs/QuickNote_0.1.0_x64_G3-final-setup.exe>) · [构建记录](EVIDENCE/final/nsis-build.log) · [候选清单](EVIDENCE/final/candidate.sha256) · [独立校验](EVIDENCE/final/reviewer/candidate-verification.json)

## 独立验证

- 从冻结提交解包执行 `npm run check`。类型检查、ESLint 和 Vitest **101/101** 通过。独立执行 `cargo test --locked --offline --lib`，**293/293** 通过，`cargo fmt --all -- --check` 退出 0。 [前端](EVIDENCE/final/reviewer/frontend.log) · [Rust](EVIDENCE/final/reviewer/rust.log)
- 冻结版 Windows 原生界面 **9/9**，环回 Mock 流程 **11/11**。上一轮独立 Wiki 反例 **7/7**、G2 Wiki **12/12**、G1 Core **34/34** 的受影响代码经差异复核可承接，开发侧另在冻结版复跑 G2 Wiki **12/12** 与 G1 Core **34/34**。 [原生界面](EVIDENCE/final/reviewer/windows-ui.log) · [环回 Mock](EVIDENCE/final/reviewer/windows-mock.log) · [独立 Wiki 反例](EVIDENCE/reviewer/wiki-cases.log) · [冻结版 G2 回归](EVIDENCE/final/g2-offline.log) · [冻结版 G1 回归](EVIDENCE/final/g1-core.log)
- 首次宽测启动未等到调试端口就绪。换独占环回端口并补齐等待后进入测试。Rust 初轮和宽测随后在深层 TEMP 触及 Git for Windows 的 `Filename too long`，保留失败日志并改用短隔离临时目录重新执行，两套测试均完整通过。深路径下的 Git 暂存与历史备份恢复仍受 Git for Windows 路径兼容性影响。 [宽测首轮启动](EVIDENCE/final/reviewer/windows-mock-first-run.txt) · [宽测深路径记录](EVIDENCE/final/reviewer/windows-mock-deep-temp.log) · [Rust 深路径记录](EVIDENCE/final/reviewer/rust-deep-temp.log)

## G3 验收矩阵

| 用例 | 独立证据 | 关键结果 | 结论 |
| --- | --- | --- | --- |
| A0-01 | 真实服务、源码且 Mock | 固定 HTTPS 端点的 Embeddings 与 Responses 各一次成功。向量 1 片段，整理预览有效。实际 token 为 Embeddings 输入 46、Responses 输入 237／输出 82，本机结算 **US$0.000548**，无待结算费用。源码与 Mock 核对 Responses `store: false` 及错误分类。 [真实服务独立复审](REAL_SERVICE_REVIEW.md) · [账本](EVIDENCE/real-service/settled-usage.json) · [冻结版 Mock](EVIDENCE/final/reviewer/windows-mock.log) | `PASS` |
| A1-01 | 源码且 Windows | 两个启用库共用一个隔离 Windows 凭据槽，第三库关闭。复跑缺失、无效、替换、撤权和清除后保留原设置。新版 Windows 目录选择覆盖根目录、中文及空格子目录、去重、移除、取消和保存。状态 DTO、本机日志、Git 与 ZIP 未发现合成 Key。 [原生界面](EVIDENCE/final/reviewer/windows-ui.log) · [Mock](EVIDENCE/final/reviewer/windows-mock.log) · [Rust](EVIDENCE/final/reviewer/rust.log) | `PASS` |
| A1-02 | Mock 且本地，另有 Windows 界面 | 三档滑杆及鼠标操作通过，精确金额以美元微单位保存，重开后无舍入，非法金额和预算顺序被拒。单次、日、月门限、并发预留、实际返回计量结算、取消和未知费用、重启重账及不同库预算互不影响均有复跑。 [原生界面](EVIDENCE/final/reviewer/windows-ui.log) · [Mock](EVIDENCE/final/reviewer/windows-mock.log) · [Rust](EVIDENCE/final/reviewer/rust.log) | `PASS` |
| A1-03 | Mock 且 Windows | 同前缀库外目录、库外联接、排除项与禁用操作均遭拒，保存目录草稿前无授权变更。外部 Markdown WebView 无法调用目录选择、换 Key 或问答。收窄范围或在途撤权后，旧结果无法绕过当前权限和版本校验。 [原生界面](EVIDENCE/final/reviewer/windows-ui.log) · [Mock](EVIDENCE/final/reviewer/windows-mock.log) | `PASS` |
| A2-01 | Windows 且 Mock | Diff 预览和放弃前后目标字节一致，明确确认才写入。撤回恢复原文并可追溯，目标更新后旧候选被拒。 [界面](EVIDENCE/final/reviewer/windows-ui.log) · [Mock](EVIDENCE/final/reviewer/windows-mock.log) | `PASS` |
| A2-02 | 源码且 Mock | 含不可信指令的笔记与已发布 Wiki 使用受限结构和不透明 ID。附件哨兵、任意操作或目标、虚构引用、新危险资源及回显测试 Key 被排除或拒绝，无额外网络请求或未经批准的写入。 [冻结版 Mock](EVIDENCE/final/reviewer/windows-mock.log) · [独立 Wiki 反例](EVIDENCE/reviewer/wiki-cases.log) · [Rust](EVIDENCE/final/reviewer/rust.log) | `PASS` |
| A3-01 | 本地且 Mock | 独立反例验证同页多处非重叠修改合并、重叠须明确处理、拒绝保留人工内容。冻结版复测逐篇批准只写获批页。确认前版本保护及历史中的人工文本可恢复。 [冻结版 Mock](EVIDENCE/final/reviewer/windows-mock.log) · [独立 Wiki 反例](EVIDENCE/reviewer/wiki-cases.log) · [Rust](EVIDENCE/final/reviewer/rust.log) | `PASS` |
| A3-02 | 本地 | 共享基线在本地 Git 副本可读。缺基线、来源过期、外部改写和 Git 未解冲突均会阻止旧审批自动覆盖。局部增强不推进上次全量发布的来源版本，未更新页保持陈旧。 [Rust](EVIDENCE/final/reviewer/rust.log) · [独立 Wiki 反例](EVIDENCE/reviewer/wiki-cases.log) | `PASS` |
| A4-01 | 源码、Mock 且本地 | AppData 按本机 UUID 隔离，索引受模型和语料版本约束。同 lineage 的副本仍隔离。授权收窄后旧向量和依赖被撤权片段的旧回答失效，包括未被模型引用的已发送片段。实际 Git 跟踪和 ZIP 条目排除 AI 本机状态。 [Mock](EVIDENCE/final/reviewer/windows-mock.log) · [Rust](EVIDENCE/final/reviewer/rust.log) | `PASS` |
| A5-01 | Mock 且 Windows | Wiki 足够、证据不足、无 Wiki、过期、完全无证据均覆盖。无 Wiki 有生成和原稿两个入口，引用能打开授权原文，伪造或过期引用被拒。 [Windows 界面](EVIDENCE/final/reviewer/windows-ui.log) · [Mock](EVIDENCE/final/reviewer/windows-mock.log) | `PASS` |
| A6-01 | Windows 且真实服务 | Windows 真实烟测生成预览而原文 SHA-256 不变。停用同一合成库的 AI 后，索引重建遭拒、账本无新增，笔记读取、基础 Wiki 发布、已发布 Wiki 编辑、ZIP 恢复和无账户同步本地入口仍可用。冻结版 Mock 另复跑缺 Key 与停用路径。 [真实服务独立复审](REAL_SERVICE_REVIEW.md) · [停用证据](EVIDENCE/real-service/offline-after-disable.json) · [Mock](EVIDENCE/final/reviewer/windows-mock.log) | `PASS` |

## 剩余验证边界

- A0-01 的通过覆盖应用可控的端点保留参数。OpenAI 项目级留存和滥用监控设置为 `NOT_RUN`，用量金额来自 QuickNote 本机按真实返回 token 结算的账本。 [真实服务独立复审](REAL_SERVICE_REVIEW.md)
- 候选完成包装、字节摘要及源码绑定复核。Windows 行为证据来自同源码调试程序。默认文件关联、干净安装、升级／卸载及真实同步远端归后续发布验收。旧 Gitee 凭据涉及的 G1 返工全套保留历史证据。
- 本报告更新 G3 冻结版的门禁结论。先前报告保留首轮证据和当时的结论。 [首轮独立验收](STAGE_ACCEPTANCE_REPORT.md)
