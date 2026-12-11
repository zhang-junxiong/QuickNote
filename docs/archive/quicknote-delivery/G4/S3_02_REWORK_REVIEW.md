# QuickNote G4 S3-02 返工独立复审

**本地修复 `PASS`，G4 门禁 `BLOCKED`。** 冻结版通过同批文本、删除对修改与二进制冲突的 Windows 隔离回归。S3-02 整行仍要求修复后候选在真实 GitHub／Gitee 复验。其余待补项目沿用各自证据边界。 [原失败记录](SUPPLEMENTAL_INDEPENDENT_REVIEW.md) · [验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)

## 受审快照

- 独立 Reviewer Agent 于 2026-11-23 执行。冻结源码 `e025abbb44097f723e77c5426ddd197efa06b25a`，Git tree `0802469d871dc81751d201688c799dc3730c6160`，交接基线 `94a9356de50ccd64def0bab472f203d303d5a376`。原产品提交 `d63af59d7383156948d875d1a744e8367b9c0219` 是其祖先。独立按 Git blob 逐件核验五个变更路径，`git diff --check` 退出 0。 [源码独立校验](EVIDENCE/s3-02-rework/reviewer-manifest-verification.json)
- 候选 `QuickNote_0.1.0_x64_G4-S3-02-setup.exe`，Windows x64 NSIS，6,726,924 字节。独立重算构建原件及交付副本的 SHA-256 均为 `7ACC0B8C5D971E8C36354CEC51AD696AC9FDD27343DE47A9D9F45705F438743F`。本次仅核对候选构建与字节，Windows 运行复验使用冻结调试程序. [候选元数据](EVIDENCE/s3-02-rework/candidate.json) · [候选独立校验](EVIDENCE/s3-02-rework/reviewer-candidate-verification.json)
- Windows 11 x64 build 26200，Git for Windows `2.56.1.windows.1`。隔离 AppData、临时合成数据、本地 Git 和环回服务。复审没有启动真实账号或调用真实平台，也没有覆盖原失败夹具。 [独立运行记录](EVIDENCE/s3-02-rework/reviewer-windows-run.json)

## 缺陷复核

原受审两平台的失败现场都带有已确认的三个远端副本，原稿仍挂在待处理合并状态，完整的 Windows 端到端反例在旧调试版本再次返回 `INTERNAL_ERROR`。有两种删除状态需要区分。Git 识别为重命名时，原路径已被移除。未识别为重命名时，删除对修改的原路径仍挂在未合并索引里，本地父提交没有能恢复的文件。 [原平台现场](SUPPLEMENTAL_INDEPENDENT_REVIEW.md) · [旧版 Windows 反例](EVIDENCE/s3-02-rework/windows-before.log)

修复从固定本地父提交恢复仍存在的路径。对于已删除的路径，核对工作树后继续。仍需删除的原路径在 Windows 由同一个拒绝并发写入和替换的句柄校验文件身份与字节后标记删除，Git 只清理索引。内容不符或写入占用时保留文件与合并现场。最终仍校验预计合并树、两父提交和分支更新前置条件。 [合并入口](../../../../src-tauri/src/git/sync.rs#L1499) · [Windows 验证删除](../../../../src-tauri/src/git/payload.rs#L306)

## 核验结果

| 项目 | 结论与证据 |
| --- | --- |
| 独立 Rust 复跑 | 组合冲突两种删除分支均通过，单独的内容不符／写入占用用例通过，共 **3/3**。两类组合都检查远端副本字节、删除结果、两父提交、无遗留 `MERGE_HEAD`、干净工作树及后续同步。 [独立 Rust](EVIDENCE/s3-02-rework/reviewer-rust-targeted.log) |
| Windows 端到端 | 开发红／绿用相同场景，旧版执行报错（退出 1），冻结版 **6/6** 通过。独立隔离程序复跑 G4 **6/6**、旧 M5／PAT **22/22**，均退出 0。核对对应合并提交的双父提交、三个远端副本与原件、清理后的索引，以及下一次同步的提交与内容摘要。 [独立 G4](EVIDENCE/s3-02-rework/reviewer-windows-g4.log) · [独立 M5](EVIDENCE/s3-02-rework/reviewer-windows-m5.log) · [独立 Git 对象复核](EVIDENCE/s3-02-rework/reviewer-merge-objects.json) · [开发 Windows](EVIDENCE/s3-02-rework/windows-run.json) |
| 开发全量验证 | Rust **322/322**，Vitest **101/101**，fmt、Clippy、类型检查和 lint 通过。 [Rust](EVIDENCE/s3-02-rework/rust.log) · [Clippy](EVIDENCE/s3-02-rework/clippy.log) · [前端](EVIDENCE/s3-02-rework/frontend.log) |

原 S3-02 的已观察阻断在本地固定版验明修复，真实服务用例继续 `BLOCKED`。旧候选的真实平台运行、错误及样本证据仍绑定原快照。S2-01、S2-02、S3-01 及 R1-01 仍为 `BLOCKED`，原因分别包括真实限权／到期／撤权、双身份、第二主机及旧 Gitee PAT HTTPS、完整 Windows 10／11 安装矩阵。 [前次补充结论](SUPPLEMENTAL_INDEPENDENT_REVIEW.md)

获授权后需用新候选在两个隔离私仓重做三冲突确认、比较远端与本地字节、核对两个父提交及确认后再次推拉。新候选留作本地复验。
