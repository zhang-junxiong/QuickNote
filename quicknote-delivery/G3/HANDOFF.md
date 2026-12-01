# QuickNote G3 · AI 门禁交接

| 项目 | 记录 |
| --- | --- |
| 基线 | `8713d8fe30ada63310c9fa5b5551da937ac43aaa` |
| 工作区 | `D:\Code\QuickNote`，Windows x64 |
| 上一门禁 | [G2 Wiki 1.0 独立验收 PASS](../G2/STAGE_ACCEPTANCE_REPORT.md) |
| 受审快照 | `21ad830c896cf05917928d3a6b7f9b6fffbd2062`。基线至受审快照完整补丁 SHA-256 `bd32e4c53f06a76abd0b54dfca87f5c9490c3326c52d03125c4808d94c526599`。 |
| 原 Windows 候选 | NSIS x64 `0.1.0`，`QuickNote_0.1.0_x64_G3-setup.exe`，6,524,029 字节，SHA-256 `3D4C78DA65575F13C1D02B3477FE91973F78420E09927ABA27414CD8FBC3B947`。 [初审候选记录](STAGE_ACCEPTANCE_REPORT.md) |
| 原快照验收 | 独立 Reviewer 初审 9 项 PASS，A0-01、A6-01 待真实服务证据。 [原独立验收](STAGE_ACCEPTANCE_REPORT.md) |
| 真实服务补审 | Windows 隔离调试快照的 A0-01、A6-01 独立复审 PASS，合成库已停用 AI。补审使用当前 AI 设置界面增量，NSIS 候选仍对应原冻结快照。 [独立补审](REAL_SERVICE_REVIEW.md) · [真实证据](EVIDENCE/real-service/README.md) |
| 最终冻结快照 | `dba0c1a4f533d72158cd76e036e36cb6b691e6f4`，包含预算滑杆、精确金额、原生目录选择和 A1 的回归验收。 [最终取证](EVIDENCE/final/README.md) · [最终候选信息](EVIDENCE/final/candidate.json) · [独立最终验收](FINAL_ACCEPTANCE_REPORT.md) |
| 最终 Windows 候选 | `QuickNote_0.1.0_x64_G3-final-setup.exe`，6,537,096 字节，SHA-256 `B2BB1BEDED3E87A800637F2E841595BEA71FBDDDBDA6014AAA4F2516C7219E5C`。 [候选包](<C:/Users/aazjx/Documents/Codex/2026-11-21/referenced-chatgpt-conversation-this-is-an/outputs/QuickNote_0.1.0_x64_G3-final-setup.exe>) |
| 最终门禁 | 独立 Reviewer 判定 11/11 PASS。验证范围包含冻结调试程序的 Windows 界面及 Mock 复跑、已有真实服务证据、发布候选构建及摘要。阶段停在 G3。 [独立最终验收](FINAL_ACCEPTANCE_REPORT.md) |

[进度](PROGRESS.md) · [本地验收矩阵](MATRIX_RESULTS.md) · [证据索引](EVIDENCE/README.md) · [接口与计价合同](A0_OPENAI.md) · [真实接口取证](REAL_SERVICE_CHECK.md) · [恢复与回退](ROLLBACK.md) · [独立验收规程](../../QuickNote_Planning_Package/REVIEWER_AGENT_GUIDE.md)

## 已实现的路径

- 全局 Key 存 Windows Credential Manager。各库分别控制任务、真实目录范围、排除和本机预算。只有主窗口可调用 AI，外部文档和快记继续走原有功能。
- 整理先生成候选，用户确认差异后重新核对路径、授权、文件版本。已应用的单篇整理可预览并确认撤回。
- 增强 Wiki 从已发布的基础 Wiki 发起，复用三方差异、人工原文保留和 G2 确认发布。局部增强保留上次完整发布的来源版本。
- 本地语义索引按工作区 UUID 隔离，重建前可查看来源。问答优先使用 Wiki，证据不足回查原始笔记；没有 Wiki 时可生成 Wiki 或去查原始笔记。历史回答重验包括未被引用的所有发送片段。

## 开发侧验收

Windows Rust 全量 290/290，格式和 Clippy 通过；类型检查、ESLint、Vitest 101/101。Windows OpenAI Mock 11/11，真实界面 5/5，G2 基础 Wiki 13/13，G1 Core 34/34、退出 5/5、旧版升级 9/9。为保留现用 Gitee 凭据，独立 Windows 用户可用前暂停历史 G1 返工脚本。

## 独立复测

1. 在仓库执行 `npm run check`。从 `src-tauri` 执行 `cargo fmt --all -- --check`、`cargo clippy --all-targets --locked -- -D warnings`、`cargo test --locked --lib`。
2. 用新的隔离目录设置相同值的 `QUICKNOTE_APP_DATA_DIR` 与 `QUICKNOTE_CONFIG_DIR`，独立设置 `WEBVIEW2_USER_DATA_FOLDER`。设 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9283 --remote-debugging-address=127.0.0.1` 和 `QUICKNOTE_TEST_OPENAI_BASE=http://127.0.0.1:18923/v1/` 后运行 `npm.cmd run tauri dev`。调试环回测试使用合成 Key 和独立凭据命名空间。
3. 将 `QUICKNOTE_CDP_URL` 指向对应端口，并将 `QUICKNOTE_G3_PICKER_PID` 设为隔离调试实例的进程 ID。保持原生窗口可用，逐个执行 `npm.cmd run test:e2e:g3` 和 `node tests/e2e/g3-ai-ui.mjs`。两脚本各自在本机临时启动测试服务，并清理合成 Key。
4. 继续运行 G2 基础 Wiki 与 G1 专项回归。优化候选以 `npm run tauri build` 构建。
5. A0-01、A6-01 的授权真实运行已完成。新一轮真实运行依照 [取证步骤](REAL_SERVICE_CHECK.md) 单独执行。
