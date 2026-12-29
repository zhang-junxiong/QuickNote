# 参与 QuickNote 开发

欢迎提交可复现的问题和小范围 Pull Request。可以从[当前清单](docs/development/TASKS.md)了解已确认的范围，较大功能请先讨论使用场景和数据边界。

## 报告问题

[报告问题或提出建议](https://github.com/zhang-junxiong/QuickNote/issues/new/choose)时，按场景选择使用问题、性能或改进建议。卡顿问题可参考[复测方法](docs/PERFORMANCE.md)，说明是第一次操作还是稳定复现。反馈导入和命令行问题时请只使用虚构的文件名与合成数据，勿提供原库、凭据或会话信息。

在 [Issues](https://github.com/zhang-junxiong/QuickNote/issues) 提供 QuickNote 版本、Windows 版本、最短复现步骤、预期和实际结果。尽量用虚构的 Markdown 与附件复现；截图请遮蔽个人路径和账号。

安全漏洞请先阅读 [SECURITY.md](SECURITY.md)，不要在公开 Issue 提交令牌、真实笔记或漏洞利用细节。

## 本地检查

环境要求和安装说明见 [开发与文档](docs/DEVELOPMENT.md#开发)。Windows 推荐 Node.js 24、Rust MSVC、Git for Windows、WebView2 和 Visual Studio C++ Build Tools。Python 3 只用于构建时离线校验随源码提供的 OCR 资源，无需另外安装 Tesseract。

在仓库根目录执行：

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd run build:desktop
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

`npm run check` 默认使用两个 Vitest worker，保持与 Windows CI 相同的资源约束。CI 对 push、PR 与手动运行执行检查，不需要真实账号、API Key、PAT 或发行签名私钥。独立桌面测试需使用隔离 AppData、临时笔记库和合成数据；浏览器 IPC 替身测试不能代替真实文件、安装器或远端验收。

## 提交变更

1. 先阅读 [开发约束](AGENTS.md)、[开发规范](docs/DEVELOPMENT_RULES.md) 与当前[任务清单](docs/development/TASKS.md)。
2. 一个 PR 处理一个清楚的问题。Bug 修复先保留反例，再补回归；重构保持行为、公开接口和既有断言。
3. 使用锁文件；避免不相关的格式化、依赖升级与文件搬迁。不要提交构建产物、个人测试数据或日志中的敏感信息。
4. 描述触发条件、修改后的行为、实际执行的检查及未验证边界。UI 修改提供脱敏截图；性能修改提供相同条件的前后测量。
5. 更新用户可见的 CHANGELOG 和相关文档。检查 GitHub CI 的实际结果，不能把本地通过写成远端已通过。

## 必须保留的边界

- Markdown 文件是正文权威，离线编辑可用；异步保存失败不能丢失缓冲区。
- 手动同步必须预览并确认，冲突不能自动覆盖；禁止强推、破坏性重置或清除用户未跟踪文件。
- 工作区身份、路径范围、符号链接与 Windows junction 校验不能因为重构而省略。
- 凭据只走安全存储；缓存、索引和 AI 会话不进入笔记仓库。AI 未经按工作区启用不得调用接口。
- 发布使用维护者保管的签名密钥。贡献者不需要密钥，也不应在 PR 中加入自动发布或真实账号测试。

历史验证工程与阶段交接保留在 [docs/archive](docs/archive/README.md)，不属于当前产品入口。许可证为 [MIT](LICENSE)；提交第三方代码或资源时保留其来源与许可。
