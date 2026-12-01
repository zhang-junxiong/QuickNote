# G4 S3-02 返工交接

2026-11-23。基线为补充验收提交 `94a9356`，原受审产品为 `d63af59`。修复源码冻结在 `e025abbb44097f723e77c5426ddd197efa06b25a`。 [补充独立验收](SUPPLEMENTAL_INDEPENDENT_REVIEW.md) · [冻结版本](EVIDENCE/s3-02-rework/source.json) · [五项源码摘要](EVIDENCE/s3-02-rework/source.sha256)

## 修复

Git 有时会把删除原文并写入「远端副本」识别为重命名，原路径因此已经消失。对于仍在未合并索引中的删除与修改冲突，Git 也无法从没有该文件的本地父提交恢复这个路径。修复分别处理三种状态。

- 本地父提交仍含原路径时，从已核对的父提交按原路径恢复内容。
- 删除已由 Git 合并结果体现时，确认工作树也没有意外文件后继续。
- 删除路径仍在索引时，Windows 上用同一文件句柄验证路径身份、字节和并发占用，再删除已确认的工作树内容。Git 只清理索引中的原路径。并发替换、写入占用或内容不符会保留文件和合并现场。

原有合并树复核、双父提交和分支更新校验继续执行。Windows 基线使用原调试程序与新增回归，在「保留双方」后的正式同步步骤复现 `INTERNAL_ERROR`。 [修复前 Windows 复现](EVIDENCE/s3-02-rework/windows-before.log)

## 回归

- Windows Rust 322/322，通过两类删除路径的三冲突组合。回归逐件核对文本、删除中的远端副本、二进制原件和副本，确认双父提交、无 `MERGE_HEAD` 及下一次正常同步。文件已变化或正被写入时的保留行为也有单独测试。 [Rust](EVIDENCE/s3-02-rework/rust.log) · [并发写入保护](EVIDENCE/s3-02-rework/locked-deletion.log)
- Windows 桌面 G4 6/6。通过应用逐项确认三个「保留双方」决定，复算两个父提交及每份文件的实际 Git 对象。合并成功后远端副本继续推送，原库再次拉取并对齐 HEAD。 [桌面回归](EVIDENCE/s3-02-rework/windows-after.log) · [测试程序摘要](EVIDENCE/s3-02-rework/windows-run.json) · [提交与文件证据](EVIDENCE/s3-02-rework/windows-merge-objects.json)
- Rust fmt、Clippy 和前端 typecheck／lint／Vitest 通过，Vitest 101/101。 [Clippy](EVIDENCE/s3-02-rework/clippy.log) · [前端](EVIDENCE/s3-02-rework/frontend.log)
- 独立 Reviewer 复跑 Rust 专项 3/3、Windows G4 6/6 和旧同步 M5 22/22，复算合并的两个父提交、双方文件及下一次同步的 Git 对象。 [独立 Rust](EVIDENCE/s3-02-rework/reviewer-rust-targeted.log) · [独立 G4](EVIDENCE/s3-02-rework/reviewer-windows-g4.log) · [独立 M5](EVIDENCE/s3-02-rework/reviewer-windows-m5.log) · [独立对象核对](EVIDENCE/s3-02-rework/reviewer-merge-objects.json)

## 候选

运行 `npm.cmd run tauri -- build --ci -- --locked`，退出码 0。Windows x64 NSIS `QuickNote_0.1.0_x64_G4-S3-02-setup.exe` 为 6,726,924 字节，构建原件和交付副本 SHA-256 均为 `7ACC0B8C5D971E8C36354CEC51AD696AC9FDD27343DE47A9D9F45705F438743F`。 [构建输出](EVIDENCE/s3-02-rework/release-build.log) · [候选记录](EVIDENCE/s3-02-rework/candidate.json) · [SHA-256](EVIDENCE/s3-02-rework/candidate.sha256)

S3-02 修复的独立本机回归已通过。发布级验证仍需在新候选上复验真实 GitHub／Gitee。S2-01、S2-02、S3-01、R1-01 沿用原 `BLOCKED` 判定。本轮验证使用隔离 Windows AppData、合成笔记和本机 Git，前次实仓取证仍绑定旧候选。原失败现场保留。 [独立复审](S3_02_REWORK_REVIEW.md)

后续同一候选的实仓复验已完成。 [真实平台独立结论](S3_02_LIVE_RETEST_REVIEW.md)
