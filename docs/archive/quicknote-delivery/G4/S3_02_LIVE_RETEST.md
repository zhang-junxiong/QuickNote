# G4 S3-02 已安装候选实仓复验

2026-11-23。使用冻结源码 `e025abbb44097f723e77c5426ddd197efa06b25a` 生成的 Windows x64 NSIS 候选。SHA-256 为 `7ACC0B8C5D971E8C36354CEC51AD696AC9FDD27343DE47A9D9F45705F438743F`。安装到本机临时路径，单独使用 AppData、WebView2 目录与合成笔记。已安装程序与构建原件仅有打包标识 `UNK` → `NSS` 的三个字节差异。 [候选记录](EVIDENCE/s3-02-rework/candidate.json) · [安装验证](EVIDENCE/s3-02-live-retest/installed.json) · [运行环境](EVIDENCE/s3-02-live-retest/runtime.json)

两平台各用原授权身份。Gitee 在新隔离配置中复用上轮保留的 Windows 凭据引用，令牌未复制到测试目录或证据。GitHub 由用户在新实例完成设备授权。每个平台只创建并推拉本轮独立私仓 `quicknote-g4-live-ee13a52a82-a`，两个本地副本使用同一 Windows 主机。原 GitHub／Gitee 失败现场保持只读。 [Gitee 身份核对](EVIDENCE/s3-02-live-retest/gitee-identity.json) · [GitHub 身份核对](EVIDENCE/s3-02-live-retest/github-identity.json) · [旧现场基线](EVIDENCE/s3-02-live-retest/old-fixture-before.json)

## 验证方法

在合成私仓首次推送再克隆。一个副本修改文本、被另一端删除的笔记和二进制附件。原库先验证旧预览与未解决冲突均被拦截，再通过应用命令逐项确认三类冲突的「保留双方」。检查本地文本和二进制内容、被删除的原路径、三个远端副本的原始字节及合并提交的两个父提交。最后从另一个副本拉取合并结果、写入并推送一项新笔记，原库拉回核对两端 HEAD、字节和干净的合并状态。

Gitee 首次核验脚本只接受 Wiki `stale`。实际删除导致已发布 Wiki 正确显示 `source_missing`，此时合并已经成功。修正脚本断言后沿用同一合并提交继续核对后续推拉。 [Wiki 状态优先级](../../../../src-tauri/src/services/wiki_browse.rs#L157)

## 开发侧结果

| 平台 | 逐项保留双方 | 双父合并提交 | 下一轮推拉后的两端 HEAD | 结果 |
| --- | --- | --- | --- | --- |
| GitHub | 3/3 | `98fe550c1ccd37ca92c073f49544642558c97575` | `966093083f932e96737e1d67bc307e65cdc45637` | PASS |
| Gitee | 3/3 | `5c15e687cb7caaca1b6ffa55dc3db3fae6143701` | `4ef5bc81e94ddb8b9ec7a4d8ce37259a87ca5108` | PASS |

两平台均拒绝旧预览和未解决冲突。Git 将实际删除并另存远端副本归类为 `R059` 重命名，覆盖了原失败路径。两次合并的本地文本和二进制原件、远端修改及三个副本按字节核对。删除的原路径保持删除，合并和后续推拉均无 `MERGE_HEAD` 或未合并索引。两端最终 HEAD 与新笔记字节一致，Wiki 报告 `source_missing`。 [完整过程](EVIDENCE/s3-02-live-retest/live-cloud.jsonl) · [提交及文件摘要](EVIDENCE/s3-02-live-retest/run-summary.json)

原失败现场的 HEAD、`MERGE_HEAD`、Git 索引、工作树文件及原授权元数据的摘要在两平台完成后均与基线一致。 [复验后比对](EVIDENCE/s3-02-live-retest/old-fixture-after.json)

## 门禁与清理

独立 Reviewer 核对两个平台的提交链和对象字节，结合冻结源码已有的本地故障回归，S3-02 判为 `PASS`。G4 仍为 `BLOCKED`，S2-01、S2-02、S3-01 和 R1-01 沿用原判。 [独立复审](S3_02_LIVE_RETEST_REVIEW.md) · [冻结版本的本地复审](S3_02_REWORK_REVIEW.md)

测试实例正常退出并卸载，Windows 原默认应用保持。仅退出本轮隔离实例的 GitHub 本机授权，保留上轮 Gitee 令牌。两平台的合成私仓与前后测试夹具留存。 [卸载核对](EVIDENCE/s3-02-live-retest/cleanup.json) · [本机授权清理](EVIDENCE/s3-02-live-retest/qa-logout.json)
