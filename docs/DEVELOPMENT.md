# QuickNote 开发与文档

[返回首页](../README.md) · [使用手册](USER_GUIDE.md)

## 开发

在 Windows 10/11 x64 上开发，请准备以下工具。

- Node.js 推荐 24.x（含 npm），可运行项目锁定的 Vite、ESLint 和 Vitest。
- Rust 稳定版，使用 Windows x64 MSVC 工具链（`x86_64-pc-windows-msvc`）。
- Visual Studio 2022 Build Tools，在安装器中选择「使用 C++ 的桌面开发」，包含 MSVC x64/x86 编译工具及 Windows 10 或 11 SDK。
- Microsoft Edge WebView2 Runtime 和 Git for Windows。
- 制作 Windows 安装包还需要 Python 3，用于离线校验随源码提供的 OCR 引擎、语言模型和许可文件。安装 QuickNote 的用户无需安装 Python。第三方许可在安装目录的 `ocr/licenses/` 中。

```powershell
npm.cmd ci
npm.cmd run tauri dev        # 开发运行
npm.cmd run check        # 类型检查 + Lint + 单元测试
npm.cmd run tauri build  # 构建安装包（输出到 src-tauri/target/release/bundle/nsis/）
```

Rust 侧检查：

```powershell
cd src-tauri
cargo fmt --check
cargo clippy -- -D warnings
cargo test
```

技术栈：Tauri 2 + Vue 3 + TypeScript（strict）+ Vite，Rust 后端，Pinia 状态管理，Vitest 测试。

普通本地构建不内置更新公钥和频道，显示「未配置更新渠道」。正式包通过 `scripts/build-update.ps1` 注入发行配置并签名，详见[更新与发行](UPDATES.md)。CI 只运行质量检查，不需要签名密钥，也不生成正式发布。

[Windows CI](../.github/workflows/windows-ci.yml) 在 push、Pull Request 和手动触发时运行前端类型检查、Lint、单元测试及 Rust 检查。首页徽章展示 GitHub 实际运行状态；本地通过不代表远端工作流已经通过。

单元测试默认使用两个 worker，与 Windows CI 一致，避免大量 jsdom 实例争用资源影响焦点和定时器用例。需要临时调整时，用 `npm.cmd run test -- --maxWorkers=3` 将参数直接传给 Vitest。

0.1.33 的界面与操作改进见[使用体验与验证记录](development/UX_BATCHES.md)。上一轮[稳定性打磨](POLISH_PLAN.md)已完成。CI、按需加载、复杂模块拆分、OCR 缓存与仓库整理的实现和验证边界见[打磨报告](POLISH_REPORT.md)。

## 分发

- [免安装版](PORTABLE.md)使用独立的构建标识、配置目录与凭据名称。用 PowerShell 7 执行 `pwsh -File scripts/build-portable.ps1 -Version 0.1.37-preview.1` 即可在 `src-tauri/target/portable/` 生成 ZIP 和 SHA-256 校验文件。不要复用已发布的版本号。发布前在新目录解压核对 OCR 引擎、主程序和 CLI。
- [WinGet 清单准备与验证](../packaging/winget/README.md)只处理已正式发布的 NSIS 安装包。请分别记录本地验证和社区审核状态。

## 桌面端与命令行

命令行是单独的控制台目标。开发时先运行 `cargo build --manifest-path src-tauri/Cargo.toml --locked --bin quicknote-cli`，再启动同目录的桌面程序。发行验收时核对两份可执行文件和 `skills/quicknote` 资源。命令和授权边界见 [CLI](CLI.md)。

## 文档

[本轮五批验收](development/ONBOARDING_BATCHES.md) · [Windows 性能实测与复现](PERFORMANCE.md) · [Obsidian 副本导入](OBSIDIAN.md) · [0.1.36 五批验收](development/RELIABILITY_BATCHES.md)

- [产品需求（PRD）](PRD.md) · [技术架构](ARCHITECTURE.md) · [数据模型](DATA_MODEL.md)
- [Git 同步协议](GIT_SYNC_SPEC.md) · [Gitee 使用指南](GITEE_USER_GUIDE.md) · [GitHub 使用指南](GITHUB_APP_USER_GUIDE.md)
- [安全与隐私](SECURITY.md) · [快捷键一览](SHORTCUTS.md) · [更新与发行](UPDATES.md)
- [更新日志](../CHANGELOG.md)
- [稳定性打磨与验收](POLISH_REPORT.md) · [历史验证与阶段交接](archive/README.md)

## 参与贡献

欢迎提 Issue 和 Pull Request，请先阅读 [贡献指南](../CONTRIBUTING.md)、[安全报告说明](../SECURITY.md) 和[开发约束](../AGENTS.md)。提交前运行 `npm run check` 与 `cargo test`，保留冲突确认、凭据保护和数据恢复边界。

## 许可证

[MIT](../LICENSE) © 2026 张俊雄（zhang-junxiong）
