# G4 认证与数据边界

## Provider 决策

GitHub 沿用 GitHub App Device Flow、安装仓库筛选和账号级轮换。Gitee 使用用户在平台生成的私人令牌。选择依据包括官方 CLI 的 Bearer API 实现、仓库列表和私有创建接口，以及官方对 HTTPS Git 令牌认证的说明。此路径允许每个 Gitee 账号独立授权，免除分发客户端密钥和部署 Broker。 [官方 CLI HTTP 客户端](https://gitee.com/oschina/gitee-cli/blob/855a511a2f652c0ccd4c99878ef60ebb8bf8756e/pkg/gitee/base_client.go) · [官方仓库 API 用法](https://gitee.com/oschina/gitee-cli/blob/855a511a2f652c0ccd4c99878ef60ebb8bf8756e/pkg/gitee/repos.go) · [Gitee HTTPS Git 认证](https://blog.gitee.com/2026/07/14/gitee-%E5%8F%8C%E5%9B%A0%E7%B4%A0%E8%AE%A4%E8%AF%81-%E4%B8%BA%E4%BB%A3%E7%A0%81%E8%B5%84%E4%BA%A7%E5%8A%A0%E4%B8%8A%E7%AC%AC%E4%BA%8C%E6%8A%8A%E9%94%81/)

Gitee 登录验证和仓库 API 各固定到 Gitee 端点；由用户身份和平台仓库 ID 校验资源，再派生 Git 地址。建仓当前支持个人私仓。Gitee 令牌需要轮换时使用新令牌重新授权同一账号。GitHub App 公开 Client ID 为部署配置项，默认候选由环境提供。替身能力仅在调试版接受本机环回服务，候选构建沿用固定生产端点。

## 权限、同步与本机状态

- 工作区按本机 UUID 派生分区。已确认的历史配置保持现有归属，新配置和新副本单独启用；暂停保留绑定和本地内容。账号登录是明确的全局操作，工作区仓库查找、建仓和 Git 传输受该工作区状态约束。
- Windows Credential Manager 负责保存分账号凭据，旧 Gitee PAT 保留在原槽。账号记录和绑定仅保存身份、仓库及凭据引用。JWT、Token 和临时 Git 认证头仅在 Rust 与对应 Git 子进程的临时认证通道内使用。
- Git 操作明确指定确认的仓库和分支，考虑变更后的预览有效性。冲突解决按单路径审阅。预览及执行护栏检查被允许的工作区共享标识、Wiki 正文和共享元数据，检查待提交内容和待推送历史。具体测试覆盖及尚缺证据见本阶段矩阵。

官方合同、环回验证和真实平台验收采用各自的证据级别。双平台真实身份、受限权限、撤销和远端写入需要另行授权。
