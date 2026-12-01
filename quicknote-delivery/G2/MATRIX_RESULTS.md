# QuickNote G2 · Wiki 1.0 验收矩阵

本表记录 Developer 自测。起点为 `2003cc08f0178248fe66281b7729a198e50734d1`，受审源码为 `f5770c89a799ad65b7021a68761132ffb9e5ce2a`。 [独立门禁结论](STAGE_ACCEPTANCE_REPORT.md)

范围和判定来自 [G2 验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)。环境为 Windows 11 x64（build `26200`）、Tauri 调试桌面应用、隔离 AppData 和 WebView、临时笔记库与本地 Git。Rust 全量 259/259，Vitest 101/101。Windows Wiki 联测包含 13 组断言，以本机环回连接驱动真实 WebView。

| 用例 | 原则 | 最低证据 | 开发自测 | 已验证内容 |
| --- | --- | --- | --- | --- |
| W1-01 | P05–P06 | Windows 且本地 | **PASS** | 无 API 配置与生成。确认前无共享文件，确认后存在源目录下的 `.quicknote-wiki`。默认递归、显式排除、目录 Wiki 去重和越界拒绝。 |
| W1-02 | P05–P06 | 本地 | **PASS** | 父、子、孙范围共存，排除子源和所有 Wiki 输出。父仅引用通过发布版本验证的最近子概览。损坏、未发布或手改待确认的子摘要不进入父候选，子源归属保持。 |
| W2-01 | P01、P05–P06 | Windows | **PASS** | QuickNote 与独立 Vim 都能读取发布 Markdown。中文全文搜索跳回原始来源。验证工作区内编码附件加载，边界外与远程附件未加载，原稿被硬链接替换后来源按钮和安全读取均拒绝。 |
| W2-02 | P06–P07、P11 | 本地 | **PASS** | 原稿新增、改动判过期，迁移／重命名和物理删除判缺失。范围和子边界变化参与摘要。旧发布与人工内容仍可读，库移动和 Git 副本使用相对路径。 |
| W3-01 | P06–P07 | Windows 且本地 | **PASS** | 首次逐篇、全部批准和取消。更新实际走取消与逐篇确认，显式拒绝保留现稿，确认前无发布差异，清单各页面都可读取。 |
| W3-02 | P06–P07 | 本地 | **PASS** | 三方差异保护、失效的来源／目标候选拒绝、事务中断安全重试。恢复历史形成新发布，被明确替换或删除的人工稿保留可恢复历史，Windows 逐字节找回。 |
| W3-03 | P06、P10–P11 | 本地 | **PASS** | 本地 Git 双副本验证发布、相对引用、历史快照、基线摘要和 CRLF。真正 manifest 合并冲突及损坏索引阻止发布，解冲突后重算陈旧。Git 清单排除普通笔记索引、草稿和本机标记文件。 |
| W4-01 | P01、P05–P06、P11–P12 | Windows 且本地 | **PASS** | 离线打开、编辑、搜索、发布、ZIP 恢复到新目录、进程退出与重启。前后原稿字节一致，重新注册后保留 Wiki 版本，可查原稿，普通搜索不混入 Wiki。快记保存到当前工作区并可搜索。 |

## 复现入口

| 证据 | 命令 | 专项结果及记录 |
| --- | --- | --- |
| W1 范围 | `cargo test --locked --lib wiki_scope`（`src-tauri`） | 9/9。[子摘要专项](EVIDENCE/child-summary.log) |
| W3 发布 | `cargo test --locked --lib wiki_publish`（`src-tauri`） | 6/6。[人工稿恢复专项](EVIDENCE/restore-preserves-edits.log) |
| 跨 Git／ZIP 和状态 | `cargo test --locked --lib wiki_integration_tests`（`src-tauri`） | 5/5。[最终 Rust 日志](EVIDENCE/rust.log) · [Git 冲突专项](EVIDENCE/git-conflict.log) |
| 前端 | `npm run check` | 类型检查、lint、Vitest 101/101。[日志](EVIDENCE/frontend.log) |
| Windows 应用 | `npm run test:e2e:g2`，正常退出、另起进程，再核对恢复库。 | 13 组 Windows 行为断言通过。[功能日志](EVIDENCE/windows-wiki.log) · [重启日志](EVIDENCE/windows-restart.log) |
| 最终回归与候选 | 复跑入口、可复现源码和构建摘要。 | [交接记录](HANDOFF.md) |
