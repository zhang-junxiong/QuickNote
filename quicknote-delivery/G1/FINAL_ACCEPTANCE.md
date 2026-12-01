# QuickNote G1 · Core 2.0 最终独立验收

**结论：PASS。** 第八轮独立复审留下的 C3-01、C3-02 安装级缺项已在第七轮候选上补齐。前序修复的独立复审结论继续有效。此结论绑定下列候选和源码快照，G2 由用户另行放行。 [本轮验收矩阵结果](MATRIX_RESULTS.md)

## 受审候选

- 2026-11-22，Windows 11 25H2（26200.9168），x64 当前用户安装。合成笔记、工作区、AppData 和 WebView 数据均放在独立测试目录。
- `QuickNote_0.1.0_x64_G1-r7-setup.exe` 与仓库 NSIS 产物均为 **5,815,104 字节**，独立计算的 SHA-256 均为 `A0269EFED6C02ECAE814102D9759B311396A5A2EB8245880FBB01B7FB27C884A`，与实际安装记录一致。 [候选包信息](HANDOFF.md#验证与候选包) · [Windows 实测原始记录](EVIDENCE/r7-c3-install-evidence.json)
- `D:\Code\QuickNote` 的 `main` 基线为 `c36693c448546ec601ce0b756cfd28806d36e8bd`。验收对象为该基线上的工作树快照。独立重算并核对全部 **13/13** 项源码清单，清单覆盖 `docs`、`src`、`src-tauri`、`tests` 相对基线的全部跟踪差异。清单 SHA-256 为 `35B4B31AEF8562C2ABB68A7E84F8F06561B837396691961B89B5864E8BA68ED1`。 [源码清单](EVIDENCE/r7-source.sha256)

## Windows 安装版补验

| 矩阵 | 结论 | 独立核验的证据 |
| --- | --- | --- |
| **C3-01** 文件关联与设置 | **PASS** | 干净安装 `/S` 返回 0。`.md` 和 `.markdown` 均登记到 `QuickNote.Markdown.1`，注册命令指向实际安装的程序，并携带引号保护 `%1`。首次启动出现引导，点击「不再提示」后提示消失，隔离配置写入 `defaultAppsPromptDismissed=true`。从 QuickNote 设置点击「打开系统默认应用设置」，操作记录和实际截图显示 Windows「应用 > 默认应用」。逐项比较七个采样时点的 `UserChoice`、`UserChoiceLatest` 和已有哈希，均与基线一致。 [取证记录](EVIDENCE/r7-c3-install-acceptance.md) · [Windows 截图](EVIDENCE/r7-c3-default-apps.png) |
| **C3-02** Explorer 托盘唤醒与工作区路由 | **PASS** | 关闭主窗口后可见 QuickNote 窗口为 0，原进程 PID `36364` 仍在。通过真实 Explorer「打开方式 → QuickNote」打开 A 中含中文和空格的 `.md`，主窗口 `10687528` 恢复可见，进程仍为 `36364`。打开前登记的 B 为当前库，打开后按实际 UUID 切到 A，呈现该文件内容及 A 文档标签。窗口枚举只见主窗口。 [实测原始记录](EVIDENCE/r7-c3-install-evidence.json) |
| **C3-02** 重开脏文档 | **PASS** | 在真实 Explorer 通过「打开方式」重复打开同一外部 `.md`。原生焦点从 `false` 变为 `true`，复用窗口 `15209232` 及会话 `5bf99069-5e40-4ea0-b468-6ca21cd9f56b`，外部页面数为 1，「未保存」及编辑缓冲保持。日志确认聚焦原会话。独立重算隔离样本的 SHA-256，等于编辑前、重开后和退出前的 `653C6BF7409C3BBEF73D5AA4E164F974B557C38F3EFD42FBEDEE29EDBAD7E023`。 [实测原始记录](EVIDENCE/r7-c3-install-evidence.json) |
| **C3-02** 拒绝无效路径 | **PASS** | 核对两条从 Explorer 启动的测试快捷方式，目标均为已安装的 `quicknote.exe`，参数分别是不存在的 `.md` 和现存 `.txt`。两次请求分别于 `18:36:56.165` 和 `18:37:02.804` 产生一条第二实例日志和一条拒绝一个文件参数的警告。各自的已有窗口目标、标签、当前库、缓冲及三个样本的文件哈希与基线一致。独立核实缺失路径仍不存在、其他三个样本哈希吻合。正向 `.md` 用例使用 Explorer 的实际文件关联菜单，反例使用快捷方式传递文件参数。 [实测原始记录](EVIDENCE/r7-c3-install-evidence.json) |

清理时关闭合成外部会话，源文件哈希保持。应用日志记录保存协调完成并正常退出，卸载前进程列表已为空，注册的卸载器 `/S` 返回 0。逐项比较安装前后的选择、`Software\Classes` 扩展名注册和 QuickNote 自有项，记录一致。独立只读复查确认安装目录、进程、ProgID、Capabilities、RegisteredApplications 值及卸载项均已移除。`.md` 仍为 `workbuddyai.md`，`.markdown` 无用户选择，两项均无 `UserChoiceLatest`。Explorer 管理的 `FileExts\OpenWithList` 仍可见 `quicknote.exe` 使用记录，此键缺少安装前快照。安装关联与默认应用恢复结论以捕获的注册范围为准。 [实测原始记录](EVIDENCE/r7-c3-install-evidence.json)

## 前序证据的承接范围

- 两种扩展名的显式默认选择、同版本覆盖重装与取消、取消卸载、Explorer 冷启动、单独打开 `.markdown` 和多选复用的 Windows 实测来自第六轮候选。独立核对第六轮到第七轮的实际差异，NSIS 关联钩子、配置及 Shell 启动入口无差异。`App.vue` 改动影响退出协调期间的界面锁，`open_files.rs` 的改动影响导入目标校验。第七轮安装版覆盖新包的登记、卸载和正常激活，当前 Windows 调试版 E2E 另覆盖应用内批量打开及各会话切换。本轮报告保留各项实际受测版本。 [第六轮 Windows 实测](EVIDENCE/r6-c3-install-acceptance.txt) · [第七轮 NSIS 静态复核](EVIDENCE/r7-nsis-file-association-inspection.txt) · [第七轮返工回归](EVIDENCE/r7-g1-rework-e2e.log)
- 第八轮已独立复跑 Windows Rust **238/238**，复审 F01、F06、F07、F09 并静态复核 F05。已核对同一快照的开发日志，Vitest **94/94**、核心 E2E **34/34**、返工 E2E **123/123**、旧版数据升级 **9/9**、多窗口退出 **5/5**。M1–M5 全量 **123/123** 与 M5.2-B Mock **13/13** 来自第六轮，物理搜狗拼音的实测来自 M4。最终复核采用已有的运行证据，重新计算候选与样本哈希、校验两次日志增量并进行只读系统检查。 [开发交接](HANDOFF.md) · [M4 实测](../../docs/M4_REPORT.md)
- 跨版本安装包升级、Windows 10/11 的发布覆盖和真实 GitHub/Gitee 服务归 G4。G1 的恢复确认 E2E 使用调试版受控文件对话框，覆盖实际确认面板、取消和落盘。 [第七轮返工回归](EVIDENCE/r7-g1-rework-e2e.log)
