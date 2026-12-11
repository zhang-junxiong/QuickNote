# QuickNote G4 旧 Gitee PAT 与 GitHub 限权复核

**旧 Gitee PAT HTTPS 与 GitHub 归档拒写、解除后重试均通过。** G4 整体及 S2-01、S2-02、S3-01、R1-01 仍为 `BLOCKED`，S3-02 保持 `PASS`。 [前次范围复核](REMAINING_SCOPED_REVIEW.md) · [S3-02 真实平台复验](S3_02_LIVE_RETEST_REVIEW.md)

取证使用同一 Windows 11 主机、GitHub 和 Gitee 各一个已授权身份、独立私仓和合成数据。源码 `e025abbb44097f723e77c5426ddd197efa06b25a`，安装包 6,726,924 字节，SHA-256 `7ACC0B8C5D971E8C36354CEC51AD696AC9FDD27343DE47A9D9F45705F438743F`。已安装程序 SHA-256 `8FE0D743BC420608AED761D10B2CB16B6E060019CD3067096150761D74B3E724`。Reviewer 独立复算候选及本机程序摘要，核对运行记录与本机合成 Git 对象。 [候选元数据](EVIDENCE/s3-02-rework/candidate.json) · [安装记录](EVIDENCE/remaining-scoped/install.json)

## S3-01 旧 Gitee PAT 的真实 HTTPS

由用户输入测试 PAT，QuickNote 从「手动配置 Gitee 仓库」兼容路径使用 HTTPS，没有为该工作区选择云端账号绑定。独立私仓用于这次合成测试。实际流程通过首次推送、克隆、从副本推送新提交、从原库拉回。 [私仓准备](EVIDENCE/remaining-scoped/follow-up/legacy-https-repo.json) · [实际操作](EVIDENCE/remaining-scoped/follow-up/legacy-gitee.jsonl)

- 首次提交 `52586d0fd61527bd270ed6bd13d6abe6f81d3148`，第二次提交 `a2765fd3f04f702d1e9b4a8c3bbabcb96f828b82` 直接以它为父。两个本机副本的 HEAD、分支与 QuickNote 跟踪引用均等于后一个提交。
- 独立核对两篇合成笔记与一个附件的 Git 对象和工作树字节。树中总计五个预期文件，另两项为 Git 忽略规则及共享身份文件。第二次提交只新增合成笔记，两个工作区本机 UUID 不同，共享 lineage 相同。
- 日志保留一次凭据槽为空及先前两次连接测试的 `INTERNAL_ERROR`。改用新生成的私仓后通过。先前私仓在范围查询中未显示，原因无法从该记录确定。 [连接及同步](EVIDENCE/remaining-scoped/follow-up/legacy-gitee.jsonl) · [旧仓范围查询](EVIDENCE/remaining-scoped/follow-up/gitee-scope-inventory.jsonl)
- 复验后清除临时本机兼容凭据槽，恢复为空。云端 Gitee 账号未变，未执行服务端令牌撤权。第二设备按本轮范围跳过，S3-01 整行维持 `BLOCKED`。 [凭据槽清理](EVIDENCE/remaining-scoped/follow-up/follow-up-cleanup.json)

## S2-01 GitHub 限权

原合成私仓的读回返回 GitHub HTTP 404，用户确认已删除该仓。此结果说明原测试资源不可用，不能用于判断遭限权的仓库是否保护了写入。 [原仓诊断](EVIDENCE/remaining-scoped/follow-up/github-access-diagnostics.jsonl) · [用户操作记录](EVIDENCE/remaining-scoped/follow-up/github-limit-user-state.jsonl)

另建私仓，首次种子提交为 `b5b8e3e2cf03d024fad3adfd0f98e8afd9ec973d`。第一次预计受限的写入仍成功推进到 `48006fecc877726ad57c5792e878ec25a55fb215`。独立核对父提交与新合成文件摘要。该次执行前缺少平台返回的 `archived:true`，随后实际仓库查询返回 `archived:false`。这次写入仅记录为普通可写状态下的探测。 [首次探测](EVIDENCE/remaining-scoped/follow-up/github-limit.jsonl) · [平台归档状态](EVIDENCE/remaining-scoped/follow-up/github-limit-user-state.jsonl)

第二次探测前，GitHub API 确认同一私仓为 `archived:true`。正常同步的推送步骤返回 `GIT_PERMISSION_DENIED`。前后分别向远端读回的 HEAD 均为 `48006fecc877726ad57c5792e878ec25a55fb215`，绑定保持。独立核对本机保留提交 `f9fcce5276fe52770cce877ffc89932796ab863a` 直接以该远端提交为父，仅新增本轮合成文件，工作树和提交对象的字节摘要一致。 [第二次探测](EVIDENCE/remaining-scoped/follow-up/github-limit.jsonl) · [执行前平台归档状态](EVIDENCE/remaining-scoped/follow-up/github-limit-user-state.jsonl)

拒写后，GitHub 内容接口仍读到原合成笔记，本轮被拒写的新文件返回 404。用户随后解除归档，GitHub API 在重试前后均核对私仓 `archived:false`。首次重试的测试脚本误以为干净工作树会让预览不显示已提交待推送的文件，在执行同步前触发断言。实际预览正常，只领先一个提交、只列出本轮复验文件、无冲突，工作树干净。修正测试条件后，QuickNote 推送原保留提交 `f9fcce5276fe52770cce877ffc89932796ab863a`，本地 HEAD、QuickNote 跟踪引用和记录的远端 `main` 一致，绑定保持。GitHub 内容接口复查确认新文件及预期内容。 [重试及提交](EVIDENCE/remaining-scoped/follow-up/github-limit.jsonl) · [真实仓库及内容检查](EVIDENCE/remaining-scoped/follow-up/github-limit-user-state.jsonl)

GitHub 归档与解除后的复验用于 S2-01 限权子项。S2-01 整行仍缺 Gitee 对应限权、凭据实际到期及服务端撤权证据。S2-02 的第二身份、S3-01 的第二设备和 R1-01 的 Windows 10 条件仍按本轮范围跳过。未推送 QuickNote 源码或执行正式发布。 [原矩阵](../../QuickNote_Planning_Package/ACCEPTANCE_MATRIX.md)

隔离测试程序正常退出，候选文件保留在本机，Windows 原默认应用状态保持。 [收尾记录](EVIDENCE/remaining-scoped/follow-up/follow-up-cleanup.json)
