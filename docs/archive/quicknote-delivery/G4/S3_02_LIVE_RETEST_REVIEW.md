# QuickNote G4 S3-02 真实平台复验报告

**S3-02 独立复验 `PASS`。G4 整体仍为 `BLOCKED`。** 同一已安装候选在 GitHub 和 Gitee 两个真实私仓完成三项「保留双方」及后续推拉。原 S3-02 阻断缺陷闭环，四项其余门禁条件沿用原结论。 [原失败报告](SUPPLEMENTAL_INDEPENDENT_REVIEW.md) · [本地返工复审](S3_02_REWORK_REVIEW.md) · [验收矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)

## 受审版本与范围

- 独立 Reviewer Agent 于 2026-11-23 复核。源提交为 `e025abbb44097f723e77c5426ddd197efa06b25a`。在 Windows 11 x64 隔离测试环境安装候选 `QuickNote_0.1.0_x64_G4-S3-02-setup.exe`，6,726,924 字节，SHA-256 `7ACC0B8C5D971E8C36354CEC51AD696AC9FDD27343DE47A9D9F45705F438743F`。独立复算已安装 EXE 的 SHA-256 为 `8FE0D743BC420608AED761D10B2CB16B6E060019CD3067096150761D74B3E724`。 [构建封存](EVIDENCE/s3-02-rework/candidate.json) · [安装记录](EVIDENCE/s3-02-live-retest/installed.json) · [运行记录](EVIDENCE/s3-02-live-retest/runtime.json)
- 经用户授权，GitHub、Gitee 各用一个现有身份和一个新生成的私有测试仓。每个平台使用同一 Windows 主机上的两份隔离工作区和合成数据。Reviewer 独立核对实际运行日志、四份本地 Git 对象库及工作树，核对过程仅执行本机只读操作。 [运行索引与摘要](EVIDENCE/s3-02-live-retest/run-summary.json) · [真实运行日志](EVIDENCE/s3-02-live-retest/live-cloud.jsonl)

## S3-02 核验

1. 两平台均在远端更新后拒绝旧预览，返回 `GIT_MERGE_CONFLICT`，原工作区 HEAD 和文件保持。重新预览后拉回远端提交，Wiki 标为陈旧。带文本、删除对修改和二进制冲突的下一次未解决同步返回 `EXTERNAL_MODIFICATION_CONFLICT`，两边内容可追溯。
2. 对三项分别确认「保留双方」后再次同步。独立核对两父提交和各自的共同基线，合并结果保留本地文本和二进制文件、保留原路径删除，并写入三个远端副本。报告中的副本长度及 SHA-256 与已审核远端对象、合并对象和两个工作树均吻合。两份工作区索引均无未解决条目，且无 `MERGE_HEAD`。
3. 合并删除了已发布 Wiki 引用的源文件，两个平台都正确记录 `source_missing`。Gitee 首次脚本校验只接受 `stale`，在同步成功后中止取证。修正断言后沿用同一合并提交继续核对并完成推拉。 [Wiki 状态实现](../../../../src-tauri/src/services/wiki_browse.rs#L151) · [Gitee 独立核对](EVIDENCE/s3-02-live-retest/reviewer-gitee.json)
4. 两个平台都完成后续真实写入及对端拉回。独立核对后续提交直接以合并提交为父，两个测试副本的 HEAD 及新增文件字节一致，SHA-256 为 `4797c9d9c787ad3a8a2d669614ddb6abc34d3426f71e140a708bd4370073d731`。 [提交、对象与真实推拉记录](EVIDENCE/s3-02-live-retest/run-summary.json)

| 平台 | 合并提交 | 本地父提交 | 已审核远端父提交 | 后续推拉提交 |
| --- | --- | --- | --- | --- |
| GitHub | `98fe550c1ccd37ca92c073f49544642558c97575` | `56711fe5ba419e2828f089724cfca795673657a8` | `a708f4c4c918be687e42ecfbe46eaad8fd0cdb43` | `966093083f932e96737e1d67bc307e65cdc45637` |
| Gitee | `5c15e687cb7caaca1b6ffa55dc3db3fae6143701` | `33348dcfdc224cdaf29032fbfaf60052e8aa2474` | `a25cef413a5e11fd43cf508974477b829d648fa5` | `4ef5bc81e94ddb8b9ec7a4d8ce37259a87ca5108` |

S3-02 的边缘故障采用同一冻结源码的本地证据。Rust 验证取消、不可达远端和并发写入时保留文件，Windows Mock 覆盖授权失效时拒绝访问，独立 Rust 还复跑 Git 识别重命名和仍需清除未合并索引的两条分支。真实平台证据覆盖上述同步和冲突场景。权限降级、自然过期及平台撤权仍依对应账号行的授权范围取证。 [完整 Rust 回归](EVIDENCE/s3-02-rework/rust.log) · [独立定向回归](EVIDENCE/s3-02-rework/reviewer-rust-targeted.log) · [冻结 Windows Mock](EVIDENCE/s3-02-rework/reviewer-windows-g4.log)

## 保留现场与其余门禁

- 独立比较两份旧失败夹具的 HEAD、`MERGE_HEAD`、索引 SHA-256 和三条未合并索引记录，与本轮测试前读数一致。归档的完整工作树摘要前后一致。 [复验前](EVIDENCE/s3-02-live-retest/old-fixture-before.json) · [复验后](EVIDENCE/s3-02-live-retest/old-fixture-after.json)
- 隔离程序已退出并卸载，安装器自有注册移除，原默认应用保持。仅在隔离实例退出本轮 GitHub 登录，用户保留 Gitee 凭据，合成私仓和夹具均保留。 [卸载与保留记录](EVIDENCE/s3-02-live-retest/cleanup.json) · [本机登录清理](EVIDENCE/s3-02-live-retest/qa-logout.json)

S2-01、S2-02、S3-01、R1-01 维持 `BLOCKED`，分别仍缺真实限权／到期／撤权、双身份、第二主机与历史 Gitee PAT HTTPS、完整 Windows 10／11 安装与默认关联矩阵。本次通过绑定上述冻结源码和候选，未推送 QuickNote 或正式发布。 [未关闭矩阵](SUPPLEMENTAL_INDEPENDENT_REVIEW.md)
