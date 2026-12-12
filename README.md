# QuickNote

[![Windows CI](https://github.com/zhang-junxiong/QuickNote/actions/workflows/windows-ci.yml/badge.svg)](https://github.com/zhang-junxiong/QuickNote/actions/workflows/windows-ci.yml)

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

**整理与交付**

- 点击标签栏右侧「文档 → 反向链接」查看引用它的笔记。重命名文件夹、移动笔记或批量移动前，可预览会改写哪些正文链接和章节引用。
- 把 PDF、Excel 等附件拖入编辑区，核对复制位置后插入相对链接。需要跨机器使用时，在同步预览中一起确认正文和附件。
- 侧栏的「更多 → 待办事项」汇总工作区未完成的任务。可以按文件夹或关键词筛选、保存筛选，点击结果回到原文，勾选后写回对应的 Markdown 行。
- 点击「今日笔记」打开当天的工作计划。在侧栏「更多 → 每日笔记设置」中可选择保存目录，也可让快记按时间追加到当天的笔记。
- 在「文档 → 导出」中选择「预览 Markdown 便携包（ZIP）」可查看本篇用到的本地附件和缺失链接。需要同事在 Word 中继续编辑时，选择「导出 Word (.docx)」。
- 在笔记列表标题旁点击「… → 搜索截图文字」，可在本机查找笔记引用的 PNG/JPEG，点击结果会定位到原笔记中的图片。Windows 安装包内置 Tesseract OCR 和简体中文、英文模型，可断网使用。内置引擎的识别结果按工作区缓存在 AppData，重启后可复用；图片、引擎或模型变化后重新识别，不写入笔记目录或 Git。系统后备引擎无法完整核验 DLL 时只在当前搜索分页内复用结果。

**快速记录**

- 在桌面或文件夹空白处右键选择「新建 → Markdown 文档」，输入名称后按 Enter，即可在当前位置创建空白 `.md` 文件。
- 全局快捷键 `Ctrl + Shift + N`（可修改）唤出独立小窗，想到就记
- 系统托盘常驻，主窗口标签页管理，独立 Markdown 文档窗口

**Wiki 与可选 AI**

- 点击主窗口顶部的「工具 → Wiki 知识库 → 新建 Wiki」，选择笔记目录并保存范围。基础模式可离线生成 Markdown 文档候选，审阅后可逐篇或批量发布。
- 在「工具 → AI 助手 → 设置」保存 OpenAI API Key，按工作区启用 AI，并设置允许的任务、目录和预算。问答会引用笔记或 Wiki 的来源，AI 整理的修改可先查看差异，确认后才写回笔记。

**同步与数据安全**

- 左侧「密码保险库」可保存账号、密码、API Key 和备注。通过整库或 Gitee 团队目录手动同步密文，在另一台电脑用同一主密码解锁。选择性同步不包含根目录的保险库。请单独保管主密码，忘记后无法找回。[使用与恢复说明](docs/PASSWORD_VAULT.md)
- Gitee / GitHub 私有仓库手动双向同步，同步前先预览，冲突时保留双方、由你决定，绝不自动覆盖
- 每个工作区可独立绑定仓库，也可单独绑定一个 Gitee 远端子目录。[团队子目录同步指南](docs/TEAM_DIRECTORY_SYNC.md)
- 在「设置 → 工作区管理与备份 → 备份与恢复」把工作区的笔记、Wiki 和附件备份为 ZIP，可选包含 Git 历史。恢复时先核对清单，再将文件还原到新目录。
- 在侧栏「更多 → 回收站」恢复误删的笔记，或点击「清空回收站」，核对当前工作区和数量后永久清理。
- 本地文件为正文权威来源：原子写入、草稿保护、同步失败绝不删除本地内容
- Token 不写入源码、配置、日志或仓库；正式发行包的应用内更新带签名与版本校验，篡改包会被拒绝

## 快速开始

普通用户直接去 [Releases 仓库](https://github.com/zhang-junxiong/QuickNote-Releases/releases/latest) 下载最新版安装包即可。安装后在应用内选择你的笔记文件夹就能开始写；需要同步时，在「云同步」里绑定 Gitee 或 GitHub 私有仓库。

### 常用操作

- **打开和浏览文件夹**。左侧「文件夹」旁的「打开」选择本地笔记文件夹，下拉框可切换以前打开的文件夹，并显示当前路径。展开树中的子目录，点击 `.md` / `.markdown` 文件直接编辑；标题旁的「＋」新建文件夹，目录旁的「＋」新建子文件夹。侧栏收起时点击文件夹图标或按 `Ctrl+Shift+3` 展开。每个已打开的根文件夹仍使用独立的工作区身份、保存路径与同步配置。
- **留出更多写作空间**。点击顶栏「笔记列表」可单独收起或展开中间栏，重启后沿用本机选择。收起时仍可在左侧文件夹树直接打开文件。按 `Ctrl+Shift+2` 查看列表、按 `Ctrl+Shift+F` 搜索，或点左侧「更多 → 回收站」等入口，列表会临时展开。回到文件夹树选择目录或打开笔记，列表恢复收起。窄窗口仍用「导航 / 笔记 / 正文」切换。
- **查找设置**。设置按外观、编辑器、快速记录与托盘、Windows 文件关联、更新与关于分类，点击分类查看对应选项。目录重新定位、解除注册、备份与恢复在「设置 → 工作区管理与备份」中操作。
- **在第二台电脑接入**。打开「云同步 → 在这台电脑打开已有笔记库」，选择本地存放目录、已登录账号下的仓库和分支，再选整库或子目录。首次下载整库请使用空目录。核对预览中的获取、上传和删除清单后，再确认同步。
- **编辑当前笔记**。点「插入」添加链接、表格或图片。点「视图」打开大纲、对照阅读、专注或打字机模式。编辑栏的「…」里有编辑命令和帮助。标签栏右侧可以直接保存，点「文档」可查看路径、另存为、置顶、导出或打印。
- **打开外部文档**。独立窗口的「…」中提供导出和打印。「导入到工作区」会先让你选目标工作区和目录，预览并确认后才导入。
- **切换段落样式**。在笔记或独立文档的编辑栏查看当前段落类型和列表层级。展开「段落样式」可切换正文、一级至六级标题、有序列表或无序列表。在列表中选择「正文」即可退出编号。
- **找回已保存的文字**。点标签栏右侧「文档 → 历史版本」，选取保存时间，与当前内容比较。可复制旧版中的一段，也可以点「恢复为副本」，将旧版另存到同一目录。历史从使用此版本后的首次修改开始，存于本机，离线可用。
- **分辨同名笔记**。按 `Ctrl+P` 搜索，用方向键预览所在文件夹、修改时间和正文摘要，再按回车打开。正在编辑的内容会标明「含未保存编辑」。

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

普通本地构建不内置更新公钥和频道，显示「未配置更新渠道」。正式包通过 `scripts/build-update.ps1` 注入发行配置并签名，详见[更新与发行](docs/UPDATES.md)。CI 只运行质量检查，不需要签名密钥，也不生成正式发布。

[Windows CI](.github/workflows/windows-ci.yml) 在 push、Pull Request 和手动触发时运行前端类型检查、Lint、单元测试及 Rust 检查。顶部徽章展示 GitHub 实际运行状态；本地通过不代表远端工作流已经通过。

单元测试默认使用两个 worker，与 Windows CI 一致，避免大量 jsdom 实例争用资源影响焦点和定时器用例。需要临时调整时，用 `npm.cmd run test -- --maxWorkers=3` 将参数直接传给 Vitest。

当前迭代为[稳定性打磨版](docs/POLISH_PLAN.md)，冻结新功能。CI、按需加载、复杂模块拆分、OCR 缓存与仓库整理的实现和验证边界见[打磨报告](docs/POLISH_REPORT.md)。

## 文档

- [产品需求（PRD）](docs/PRD.md) · [技术架构](docs/ARCHITECTURE.md) · [数据模型](docs/DATA_MODEL.md)
- [Git 同步协议](docs/GIT_SYNC_SPEC.md) · [Gitee 使用指南](docs/GITEE_USER_GUIDE.md) · [GitHub 使用指南](docs/GITHUB_APP_USER_GUIDE.md)
- [安全与隐私](docs/SECURITY.md) · [快捷键一览](docs/SHORTCUTS.md) · [更新与发行](docs/UPDATES.md)
- [更新日志](CHANGELOG.md)
- [稳定性打磨与验收](docs/POLISH_REPORT.md) · [历史验证与阶段交接](docs/archive/README.md)

## 参与贡献

欢迎提 Issue 和 Pull Request，请先阅读 [贡献指南](CONTRIBUTING.md)、[安全报告说明](SECURITY.md) 和[开发约束](AGENTS.md)。提交前运行 `npm run check` 与 `cargo test`，保留冲突确认、凭据保护和数据恢复边界。

## 许可证

[MIT](LICENSE) © 2026 张俊雄（zhang-junxiong）
