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

- 「工具 → AI 助手 → 多笔记汇总」可以先在本机查看 2–12 篇授权笔记的摘录。生成模型候选需显式确认发送，复核后另存新稿；未启用 AI 也可使用本机摘录。每篇只取开头最多 80 行、3 KiB，详细依据请查看来源。
- 在 AI 设置查看索引范围，按批确认新增或变化的片段。AI 助手中有未保存的设置时暂停模型请求，可以保存或恢复已保存设置。问答会说明本次检索范围和实际向量覆盖。点击证据定位原段，点「返回问答」回到这次查询。

**同步与数据安全**

- 左侧「密码保险库」可保存账号、密码、API Key 和备注。通过整库或 Gitee 团队目录手动同步密文，在另一台电脑用同一主密码解锁。选择性同步不包含根目录的保险库。请单独保管主密码，忘记后无法找回。[使用与恢复说明](docs/PASSWORD_VAULT.md)
- Gitee / GitHub 私有仓库手动双向同步，同步前先预览，冲突时保留双方、由你决定，绝不自动覆盖
- 每个工作区可独立绑定仓库，也可单独绑定一个 Gitee 远端子目录。[团队子目录同步指南](docs/TEAM_DIRECTORY_SYNC.md)
- 在「设置 → 工作区管理与备份 → 备份与恢复」核对整库 ZIP 清单。备份会带上已落盘的笔记、Wiki、附件和其他允许备份的普通文件，包括没有被引用的文件。可另选 Git 历史。本机待恢复草稿不随包恢复。还原时核对清单并写入新目录。
- 要分享资料，在「笔记列表 → 列表操作 → 打包多篇笔记」勾选 2 至 48 篇已保存的笔记。检查随包附件、同名文件、未选笔记以及失效或外部链接，然后另存到库外的新 ZIP。包中保留文件名、相对目录和完整原文，分享前请检查敏感内容。
- 状态栏区分本机保存和工作区同步。鼠标悬停可看上次成功时间、最近失败或取消记录和本篇的目录范围。状态只读本机记录，远端版本仍需手动预览。
- 在侧栏「更多 → 回收站」恢复误删的笔记，或点击「清空回收站」，核对当前工作区和数量后永久清理。
- 本地文件为正文权威来源：原子写入、草稿保护、同步失败绝不删除本地内容
- Token 不写入源码、配置、日志或仓库；正式发行包的应用内更新带签名与版本校验，篡改包会被拒绝

## 快速开始

普通用户直接去 [Releases 仓库](https://github.com/zhang-junxiong/QuickNote-Releases/releases/latest) 下载最新版安装包即可。安装后在应用内选择你的笔记文件夹就能开始写；需要同步时，在「云同步」里绑定 Gitee 或 GitHub 私有仓库。

### 常用操作

- **打开和浏览文件夹**。左侧「文件夹」旁的「打开」选择本地笔记文件夹，下拉框可切换以前打开的文件夹，并显示当前路径。展开树中的子目录，点击 `.md` / `.markdown` 文件直接编辑；标题旁的「＋」新建文件夹，目录旁的「＋」新建子文件夹。侧栏收起时点击文件夹图标或按 `Ctrl+Shift+3` 展开。每个已打开的根文件夹仍使用独立的工作区身份、保存路径与同步配置。
- **整理笔记**。文件树和笔记列表都可右键操作笔记，按 F2 重命名。右键文件夹可在其中新建笔记或子目录。拖到其他文件夹时先核对移动和链接预览，拖入可编辑正文可插入相对链接。回收文件夹使用 Windows 系统回收站，单篇笔记仍进应用回收站。点击底部同步状态可手动检查云端。
- **留出更多写作空间**。点击顶栏「笔记列表」可单独收起或展开中间栏，重启后沿用本机选择。收起时仍可在左侧文件夹树直接打开文件。按 `Ctrl+Shift+2` 查看列表、按 `Ctrl+Shift+F` 搜索，或点左侧「更多 → 回收站」等入口，列表会临时展开。回到文件夹树选择目录或打开笔记，列表恢复收起。窄窗口仍用「导航 / 笔记 / 正文」切换。
- **阅读与布局**。第一次使用默认显示文件树和正文。拖动列间分隔线调节宽度，双击还原。点击「阅读」可只读浏览，单击链接跳转，选「行内」或「源码」继续编辑。独立打开工作区外的文档时默认只读。在「视图 → 正文宽度」选择铺满、960、800 或自定义宽度。按 F7 进入沉浸模式，按 Esc 或将鼠标移至顶部中央退出。宽屏大纲与文件树可同时显示。
- **处理恢复草稿**。选择「恢复草稿」或「更多 → 恢复中心」查看完整草稿。若磁盘版本不同，先对照或另存为副本。原文件移走后仍可导出草稿正文。删除需要再次确认。普通快记等待输入和保存完成后才关闭或进入下一条。
- **整理收件箱**。从「更多 → 收件箱待整理」浏览 Inbox 及其子目录，在列表操作中选择要移动的笔记，检查预览后再确认。「最近打开」包含仅浏览过的笔记。正文搜索与列表搜索达到一页后可加载更多。
- **项目视图**。从「工具 → 项目视图」记住当前工作区的目录和标签。搜索条件默认不保存，可主动勾选，请勿包含敏感信息。视图保存在本机，不保存正文和撤销历史。重开时保留已有标签并跳过缺失文件。
- **快速定位**。Ctrl+P 支持文件名、正文、截图文字与当前标题，可输入 `@关键词`、`>命令`、`:行号:列号`。Ctrl+Shift+P 打开命令面板。拖动标签调整顺序，中键关闭。右键可以固定、批量关闭未固定标签或与当前笔记对照。固定标签与置顶笔记互相独立。
- **启动恢复**。在「设置 → 外观 → 启动时打开」选择上一次笔记或标签，默认关闭。按工作区保存在本机，最多 48 个标签，仅记录相对路径、顺序、编辑或阅读模式与位置，不记录正文。外部文件打开请求优先。切回窗口或停留在主窗口时，文件树会检查磁盘变化。
- **检查附件**。打开文件夹标题旁的「… → 附件管理」，或用 Ctrl+Shift+P 搜索附件管理。可按名称和引用笔记筛选，再跳回使用它的笔记。疑似未引用只代表在扫描过的已保存普通笔记中没有匹配，仍需自行检查历史版本、外部文档和其他应用。
- **查找设置**。在设置页按 Ctrl+F 搜索并跳转到具体选项。设置按外观、编辑器、快速记录与托盘、Windows 文件关联、更新与关于分类，点击分类查看对应选项。目录重新定位、解除注册、备份与恢复在「设置 → 工作区管理与备份」中操作。
- **在第二台电脑接入**。打开「云同步 → 在这台电脑打开已有笔记库」（首次使用选「从另一台电脑获取已有笔记」），选择本地存放目录、已登录账号下的仓库和分支，再选整库或子目录。首次下载整库请使用空目录。核对预览中的获取、上传和删除清单后，再确认同步。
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

0.1.33 的界面与操作改进见[使用体验与验证记录](docs/development/UX_BATCHES.md)。上一轮[稳定性打磨](docs/POLISH_PLAN.md)已完成。CI、按需加载、复杂模块拆分、OCR 缓存与仓库整理的实现和验证边界见[打磨报告](docs/POLISH_REPORT.md)。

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
