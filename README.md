# QuickNote

本地优先的 Windows Markdown 笔记应用：Typora 式所见即所得编辑，笔记就是普通的 `.md` 文件，存在你自己选的文件夹里；需要多设备时，用 Gitee / GitHub 私有仓库手动双向同步。

> **QuickNote** is a local-first Markdown notes app for Windows. WYSIWYG editing in the style of Typora, notes stored as plain `.md` files in a folder you choose, and optional manual two-way sync through a private Gitee / GitHub repository. Your files are the source of truth — sync never deletes local content on failure.

📥 **下载 Windows 版**：[QuickNote-Releases](https://github.com/zhang-junxiong/QuickNote-Releases/releases/latest)（安装包与应用内更新）

![主界面](.screenshots/m2-main.png)

## 截图

| 所见即所得编辑 | 表格编辑 |
|---|---|
| ![行内编辑](.screenshots/m3-inline.png) | ![表格](.screenshots/m3-table.png) |

| 快速记录小窗 | 同步前预览 |
|---|---|
| ![快速记录](.screenshots/m4-quick-capture.png) | ![同步预览](.screenshots/m5-sync-preview.png) |

## 功能

**编辑体验**

- Typora 式所见即所得（CodeMirror 6 行内渲染），随时可切换 Markdown 源码模式，源码是唯一权威
- 深度表格编辑：多格选取、按行列粘贴、拖动重排、跨页选区，全部支持单步撤销
- 离线公式（KaTeX）与 Mermaid 图表、脚注、GitHub 提示块、YAML 文档头
- 跨笔记章节链接与跳转、文档大纲、专注模式与打字机模式、写作统计
- 导出自包含 HTML 或原生 A4 PDF（离线可用，保留目录、表格与公式）

**快速记录**

- 全局快捷键 `Ctrl + Shift + N`（可修改）唤出独立小窗，想到就记
- 系统托盘常驻，主窗口标签页管理，独立 Markdown 文档窗口

**Wiki 与可选 AI**

- 点击主窗口顶部的「Wiki → 新建 Wiki」，选择笔记目录并保存范围。基础模式可离线生成 Markdown 文档候选，审阅后可逐篇或批量发布。
- 在「AI → 设置」保存 OpenAI API Key，按工作区启用 AI，并设置允许的任务、目录和预算。问答会引用笔记或 Wiki 的来源，AI 整理的修改可先查看差异，确认后才写回笔记。

**同步与数据安全**

- Gitee / GitHub 私有仓库手动双向同步，同步前先预览，冲突时保留双方、由你决定，绝不自动覆盖
- 每个工作区可独立绑定仓库，也可单独绑定一个 Gitee 远端子目录。[团队子目录同步指南](docs/TEAM_DIRECTORY_SYNC.md)
- 在「设置 → 备份与恢复」把工作区的笔记、Wiki 和附件备份为 ZIP，可选包含 Git 历史。恢复时先核对清单，再将文件还原到新目录。
- 本地文件为正文权威来源：原子写入、草稿保护、同步失败绝不删除本地内容
- Token 不写入源码、配置、日志或仓库；应用内更新带签名与版本校验，篡改包会被拒绝

## 快速开始

普通用户直接去 [Releases 仓库](https://github.com/zhang-junxiong/QuickNote-Releases/releases/latest) 下载最新版安装包即可。安装后在应用内选择你的笔记文件夹就能开始写；需要同步时，在「云同步」里绑定 Gitee 或 GitHub 私有仓库。

### 常用操作（开发版）

- **在第二台电脑接入**。打开「云同步 → 在这台电脑打开已有笔记库」，选择本地存放目录、已登录账号下的仓库和分支，再选整库或子目录。首次下载整库请使用空目录。核对预览中的获取、上传和删除清单后，再确认同步。
- **切换段落样式**。在笔记或独立文档的编辑栏查看当前段落类型和列表层级。展开「段落样式」可切换正文、一级至六级标题、有序列表或无序列表。在列表中选择「正文」即可退出编号。
- **找回已保存的文字**。打开工作区笔记的「历史版本」，选取保存时间，与当前内容比较。可复制旧版中的一段，也可以点「恢复为副本」，将旧版另存到同一目录。历史从使用此版本后的首次修改开始，存于本机，离线可用。
- **分辨同名笔记**。按 `Ctrl+P` 搜索，用方向键预览所在文件夹、修改时间和正文摘要，再按回车打开。正在编辑的内容会标明「含未保存编辑」。

## 开发

在 Windows 10/11 x64 上开发，请准备以下工具。

- Node.js 推荐 24.x（含 npm），可运行项目锁定的 Vite、ESLint 和 Vitest。
- Rust 稳定版，使用 Windows x64 MSVC 工具链（`x86_64-pc-windows-msvc`）。
- Visual Studio 2022 Build Tools，在安装器中选择「使用 C++ 的桌面开发」，包含 MSVC x64/x86 编译工具及 Windows 10 或 11 SDK。
- Microsoft Edge WebView2 Runtime 和 Git for Windows。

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

## 文档

- [产品需求（PRD）](docs/PRD.md) · [技术架构](docs/ARCHITECTURE.md) · [数据模型](docs/DATA_MODEL.md)
- [Git 同步协议](docs/GIT_SYNC_SPEC.md) · [Gitee 使用指南](docs/GITEE_USER_GUIDE.md) · [GitHub 使用指南](docs/GITHUB_APP_USER_GUIDE.md)
- [安全与隐私](docs/SECURITY.md) · [快捷键一览](docs/SHORTCUTS.md) · [更新与发行](docs/UPDATES.md)
- [更新日志](CHANGELOG.md)

## 参与贡献

欢迎提 Issue 和 Pull Request。提交代码前请先跑通 `npm run check` 与 `cargo test`，并遵守仓库的 [开发约束](AGENTS.md)——尤其是数据安全部分：不自动覆盖冲突、不把凭据写进仓库、删除必须可恢复。

## 许可证

[MIT](LICENSE) © 2026 张俊雄（zhang-junxiong）
