# QuickNote G2 · Wiki 1.0 门禁交接

| 项目 | 记录 |
| --- | --- |
| 开发方状态 | `READY_FOR_REVIEW`，W1–W4 均已完成自测并移交独立 Reviewer |
| G2 门禁 | 独立 Reviewer 签发 `PASS`。 [阶段验收报告](STAGE_ACCEPTANCE_REPORT.md) |
| 仓库 | `D:\Code\QuickNote`，Windows x64 |
| 基线 | `2003cc08f0178248fe66281b7729a198e50734d1` |
| G1 | 已经独立验收 PASS。G2 沿用工作区、本机 UUID、文件打开队列、手动同步、快速记录、ZIP 和 Windows 集成。 |
| 受审提交 | `f5770c89a799ad65b7021a68761132ffb9e5ce2a`。基线至受审提交的 Git 补丁 SHA-256 为 `b7b62823161cb2f26669fcdfc3e651ad9b32de47f6738fa8fc2aebfb8596e175`。 |
| Windows 候选 | NSIS x64 `0.1.0`，6,120,312 字节。发布给 Reviewer 的本地文件名为 `QuickNote_0.1.0_x64_G2-setup.exe`，原件与副本 SHA-256 均为 `3100C49A7B255BBE30CDA043FB751473A9066C9022EED6C8EBDAD650982663C0`。 [构建产物](../../src-tauri/target/release/bundle/nsis/QuickNote_0.1.0_x64-setup.exe) |

[G1 独立验收](../G1/FINAL_ACCEPTANCE.md) · [本阶段进度](PROGRESS.md) · [验收矩阵](MATRIX_RESULTS.md) · [恢复与回退](ROLLBACK.md) · [取证索引](EVIDENCE/README.md) · [G2 独立验收规程](../../QuickNote_Planning_Package/REVIEWER_AGENT_GUIDE.md)

## 功能和数据边界

- W1 实现离线目录 Wiki、默认递归与排除。父范围遇到子 Wiki 即停止向下扫描，只接受发布记录与摘要内容一致的子 Wiki 概览。
- W2 增加 Windows Wiki 入口、中文检索、源笔记导航、Markdown 编辑、陈旧与缺失状态。Wiki 来源读取校验工作区、路径和文件身份。编辑、系统打开和工作区切换沿用原有隔离规则。
- W3 增加逐篇和整批确认、拒绝、候选失效检测、人工编辑保护和历史恢复。遭遇 Git 冲突或索引无法核实时阻止 Wiki 写入。中断发布按本机事务续做，历史恢复前受影响的人工正文可找回。
- W4 覆盖 Windows 离线联测、本地 Git 副本、含 Wiki 的 ZIP 往返及工作区恢复后重启。Wiki 正文、来源清单和共享历史由 Git 或 ZIP 携带，候选、索引、草稿和中断记录留在 AppData。

## 复测入口

1. 在仓库运行 `npm run check`。在 `src-tauri` 运行 `cargo fmt --all -- --check`、`cargo clippy --all-targets --locked -- -D warnings` 和 `cargo test --locked --lib`。
2. 用完全隔离的本机配置和 WebView 目录运行 `npm run tauri dev -- --no-watch`。启动前设置 `QUICKNOTE_APP_DATA_DIR`、`QUICKNOTE_CONFIG_DIR`、`WEBVIEW2_USER_DATA_FOLDER` 和 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9263`。从另一个终端将 `QUICKNOTE_CDP_URL` 指向该 loopback 端口；`QUICKNOTE_G2_CHECKPOINT` 指向同一隔离目录中的新 JSON 文件。可将 `QUICKNOTE_G2_TEXT_EDITOR` 指向独立的 Vim 可执行文件。
3. 运行 `npm run test:e2e:g2`，再运行 `node tests/e2e/g2-wiki-restart.mjs quit`。用同一隔离环境重启应用，核对新的进程 ID，运行同一脚本的 `verify`。
4. G1 仍用临时目录和合成样本。运行 `npm run test:e2e:g1`、`npm run test:e2e:g1-rework` 和 `node tests/e2e/g1-quit-flow.mjs`。返工测试的应用和命令行使用相同的调试文件对话框路径 `QUICKNOTE_TEST_PICK_ARCHIVE`、`QUICKNOTE_TEST_PICK_TARGET`。旧版升级脚本 `node tests/e2e/g1-legacy-upgrade.mjs` 自行启动隔离实例，使用独立运行的 Vite。
5. Windows 候选以 `npm run tauri build` 生成。审阅前核对候选的 SHA-256 和构建记录。G2 Windows 行为验证使用调试桌面构建，G1 安装级证据见前序门禁。

## 开发方验证

- Rust 格式和 Clippy 通过，全量 259/259。前端类型检查、ESLint 和 Vitest 101/101 通过。
- Windows Wiki 端到端 13 组断言通过，补有独立 Vim 读取和两个进程的 ZIP 恢复后重启记录。
- G1 Core 34/34、G1 返工 123/123、多窗口退出 5/5、旧数据升级 9/9。历史 M1 10/10、M2 19/19、M5 本地 22/22。M5 曾在复用测试配置时出现 UI 等待超时，最终在全新隔离配置下完整通过，并核对合成凭据清理。
- 所有受审变更都在源码提交。先前的截图修改及工作区内未跟踪规划包保留。

## 门禁范围

独立 Reviewer 对固定源码和候选签发 G2 矩阵八项通过。本阶段的 Wiki 功能与样本验证全程离线。停在 G2 门禁，等待用户开启下一阶段。
