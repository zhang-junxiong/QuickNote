# G4 最终发布候选 · 独立复签报告（Second-Party Review）

- 复核日期：2026-11-23（Asia/Shanghai）
- 复核对象：QuickNote 0.1.0 Windows x64 NSIS 发布候选 `QuickNote_0.1.0_x64_G4-UX3-setup.exe`
- 复核方式：本复核人独立执行命令与静态审阅，不采信既有文档结论；未修改任何产品代码、测试或交付文档
- 唯一新增文件：本报告

> 适用范围说明（2026-11-23 后续）：本报告仅对 UX3 候选有效。UX3 之后完成了设置页滚动与全局字号/字重修复，发布候选已更新为 `QuickNote_0.1.0_x64_G4-UX4-setup.exe`（6,724,363 字节，SHA-256 `24E271BD…`）。UX4 已复跑标准 E2E 136/136 并完成安装/卸载复验，但尚未由本复核人重新独立复签。 [UX4 证据](EVIDENCE/ux4-cn/candidate-nsis.json)

## 一、结论

**PASS**

未发现阻断问题。**同意签发为本地发布候选（未签名，SmartScreen 由用户接受）。** 正式对外发布仍需用户另行授权，并建议在发布说明中保留 SHA-256 校验说明。

## 二、源码与候选绑定（独立复算）

| 项 | 声明值 | 复核结果 |
| --- | --- | --- |
| 产品提交 | `dd32806f274faef321117d89886a3a360f5e3209` | 存在；`git cat-file -p` 显示 `tree f6b1c3221a74d1215e5aa0b94eb1441a2e7a0dc4`，parent `76aeb43`，提交信息 `feat(ui): simplify help copy and add Chinese installers`，一致 |
| 源码 tree | `f6b1c3221a74d1215e5aa0b94eb1441a2e7a0dc4` | 与提交对象实际 tree 一致 |
| 16 文件清单 | `source.sha256`，聚合 SHA-256 `cd736d700538319b84ea4dcbc18bde6fe91384b5c5b33ff50802df215f8bf981` | 逐文件复算 16/16 全部匹配；`source.sha256` 文件自身 SHA-256 = `cd736d70…f8bf981`，与声明一致 |
| HEAD 关系 | HEAD 仅含文档/证据提交 | HEAD=`dd6da3911ba864c38465909ebb5586d0825fbb27`，位于产品提交之后 2 个提交：`3c546e9 docs(g4): record final cn installers and full e2e`、`dd6da39 docs(g4): designate nsis as sole release candidate`。`git diff --name-status dd32806..HEAD` 仅涉及 `.ai/`、`README.md`、`quicknote-delivery/`，**未改动任何 `src/`、`src-tauri/`、`tests/` 文件** |
| 工作树 | 仅既有 `.screenshots` 修改 + 未跟踪 `QuickNote_Planning_Package/` | 一致；`git diff -- src src-tauri tests` 为空 |

候选文件：

| 项 | 构建原件 | 交付副本 |
| --- | --- | --- |
| 路径 | `D:\Code\QuickNote\src-tauri\target\release\bundle\nsis\QuickNote_0.1.0_x64-setup.exe` | `C:\Users\aazjx\Documents\Codex\2026-11-21\referenced-chatgpt-conversation-this-is-an\outputs\QuickNote_0.1.0_x64_G4-UX3-setup.exe` |
| 字节数 | 6,725,442 | 6,725,442 |
| SHA-256 | `5CDFE47F41A9F84ABD18AEBE233476DE2F24C24486F39C5D0DC1C03CCE127E37` | 同左（一致） |
| 签名状态 | `NotSigned` | `NotSigned`（SignerCertificate 为空） |

## 三、实际执行的命令与结果

### 1. Git 与源码绑定

```
git log --oneline -12
git status --porcelain=v1
git cat-file -p dd32806...
git rev-parse HEAD ; git rev-parse HEAD^{tree}
git diff --stat/--name-status dd32806..HEAD
```

- 结果：产品提交存在，tree 一致；HEAD 仅新增文档/证据；工作树与预期一致（26 个 `.screenshots` 修改 + 未跟踪 `QuickNote_Planning_Package/`）。

```
# 读取 source.sha256，逐条 Get-FileHash -Algorithm SHA256 比对
```

- 结果：`total=16 failures=0`，16 个文件全部 OK；`manifest_sha256=cd736d700538319b84ea4dcbc18bde6fe91384b5c5b33ff50802df215f8bf981`。

### 2. 质量门禁（本机实跑）

| 命令 | 结果 |
| --- | --- |
| `npm.cmd run typecheck` | 通过，EXIT=0 |
| `npm.cmd run lint`（`eslint . --max-warnings 0`） | 通过，EXIT=0 |
| `npm.cmd run test`（vitest run） | 12 个测试文件、**101 个测试全部通过**，EXIT=0 |
| `cargo fmt --all -- --check`（`src-tauri`） | 通过，无差异，EXIT=0 |
| `cargo clippy --all-targets --locked -- -D warnings` | 通过（`Finished dev profile`），EXIT=0 |
| `cargo test --locked --lib` | **322 passed; 0 failed**, finished in 73.77s，EXIT=0 |

说明：`cargo clippy` 的 stderr 输出被 PowerShell 视为错误记录，但命令退出码为 0、无 warning 报错，属正常。

### 3. 候选完整性与安装器语言

```
Get-Item / Get-FileHash 两个安装包
Get-AuthenticodeSignature (两个安装包)
Select-String src-tauri\target\release\nsis\x64\installer.nsi -Pattern MUI_LANGUAGE|DISPLAYLANGUAGESELECTOR|MUI_LANGDLL_DISPLAY
```

- 字节数与 SHA-256：构建原件 = 交付副本 = 6,725,442 字节 / `5CDFE47F…127E37`。
- 签名：两者均 `NotSigned`。
- `installer.nsi`（32,833 字节）：
  - L56 `!define DISPLAYLANGUAGESELECTOR "false"`
  - L496 `!insertmacro MUI_LANGUAGE "SimpChinese"`，L499 引入 `SimpChinese.nsh`
  - L517–L518 语言选择页仅在 `DISPLAYLANGUAGESELECTOR == "true"` 时编译，实际为 false，**不含语言选择页**
- 安装后 `quicknote.exe` 大小 24,071,168 字节，与 `src-tauri\target\release\quicknote.exe`（同为 24,071,168，FileVersion 0.1.0，构建时间 2026-11-23T18:44:48）一致。

### 4. 证据审计（`quicknote-delivery/G4/EVIDENCE/ux3-cn/`）

- `source.json`：提交、tree、manifest 哈希与实算一致；`dirty:false` 与工作树中 16 文件均未变更吻合。
- `candidate-nsis.json` / `candidate-nsis.sha256`：字节数、SHA-256 与实算一致；`releaseCandidate:true`、`signature:NotSigned`、`smartScreen:accepted-by-user-2026-11-23`。
- `e2e-results.json`：标准 10+19+48+22+24=123，专项 34+123+12+11+6+13=199（G1 rework 123 为重复计数项），总计 322，算术自洽；与 `cargo test --lib` 的 322 数值相同属巧合，两者口径不同（前端 Tauri E2E vs Rust 单元/集成测试），报告未混用。
- 抽查证据与测试代码一致性：
  - 外部文档选择器：`g1-rework-flow.mjs` 使用 `.external-editor .cm-content`（L208 等），`g3-ai-flow.mjs` 使用 `.external-editor .cm-content`（L299）；组件 `ExternalDocumentView.vue` 提供 `.external-editor` 容器并使用 CodeMirror，已无 textarea —— 与“从 textarea 改为 CodeMirror”陈述一致。
  - 云同步单入口：`g4-cloud-flow.mjs` L201–L202 以 `getByRole("link", {name:"云同步"})` 进入、再点 `tab 账号与仓库` —— 与单一入口设计一致。
  - G4/M5.2B 隔离环境：`g4-cloud-flow.mjs`、`m5-flow.mjs`、`m5_2b-flow.mjs` 均强制 `QUICKNOTE_CONFIG_DIR` 且断言 `health.configDir` 等于该目录；`src-tauri/src/state.rs` L852–L854 支持该变量隔离配置 —— 与“独立 AppData”陈述一致。
- `installer-verification.json`：其 `settingsMutedParagraphs:["还没有注册任何工作区。"]`、`syncHeading:"云同步"`、`syncTabs:["同步","账号与仓库"]` 与静态代码一致（`SettingsView.vue` L377、`CloudSyncView.vue` L26/L38/L47）。
- 可选 Inno 构建：交付副本存在，10,055,216 字节，SHA-256 `7C6F87F6…8609`，`releaseCandidate:false` —— 与文档“可选、不纳入发布”一致。

**未执行项（如实声明）**：本次未复跑 Tauri E2E 322 项（需 debug 二进制、CDP 端口与合成云/AI 服务）；仅做静态抽查，不声称已复跑。

### 5. 安装 / 卸载复验（本机实做）

基线（安装前）：

```
mdUserChoice = workbuddyai.md
HKCU\Software\Classes\QuickNote.Markdown.1 = ABSENT
HKCU\RegisteredApplications.QuickNote = 空
HKCU\...\Uninstall\QuickNote = ABSENT
C:\qn-review-nsis = ABSENT
quicknote 进程 = 0
```

静默安装 `...setup.exe /S /D=C:\qn-review-nsis`：

| 步骤 | 结果 |
| --- | --- |
| 安装退出码 | 0 |
| 目录内容 | `quicknote.exe`（24,071,168 字节）、`uninstall.exe`（79,450 字节） |
| `HKCU\Software\Classes\QuickNote.Markdown.1` | EXISTS；`shell\open\command` = `"C:\qn-review-nsis\quicknote.exe" "%1"` |
| `HKCU\Software\RegisteredApplications\QuickNote` | `Software\Classes\Applications\quicknote.exe\Capabilities`（ApplicationName=QuickNote） |
| 卸载项 | EXISTS：DisplayName=QuickNote、DisplayVersion=0.1.0、UninstallString=`"C:\qn-review-nsis\uninstall.exe"`、NoModify/NoRepair=1 |
| `.md` 默认应用 | 仍为 `workbuddyai.md`（未被修改） |

静默卸载 `C:\qn-review-nsis\uninstall.exe /S`：

| 步骤 | 结果 |
| --- | --- |
| 安装目录 `C:\qn-review-nsis` | 已删除（ABSENT，无残留文件） |
| `QuickNote.Markdown.1` | 已删除 |
| `RegisteredApplications\QuickNote` | 已清空 |
| 卸载项 `Uninstall\QuickNote` | 已删除 |
| `.md` UserChoice | 仍为 `workbuddyai.md` |
| 开始菜单/桌面快捷方式、`Applications\quicknote.exe`、`App Paths` | 均无残留 |
| 运行中进程 | 0 |

残留与清理（本复核人处理，不影响产品判断）：

- 卸载后残留 `HKCU\Software\QuickNote\QuickNote`：`(default)=C:\qn-review-nsis`、`Installer Language=1033`。查 `installer.nsi` L864–L875 可知，`MANUPRODUCTKEY` 的清理位于 `If $DeleteAppDataCheckboxState = 1` 分支内，静默卸载未勾选“删除应用数据”故不清除。该键仅存安装路径与语言缓存，应用代码未读取（Rust 侧无 `Software\QuickNote` 引用）。
- 本复核人已删除该测试残留键（父键为空一并删除），复核结束时 `HKCU\Software\QuickNote = ABSENT`、安装目录 ABSENT、`.md` 默认应用仍为 `workbuddyai.md`。
- `%LOCALAPPDATA%\com.quicknote.desktop` 为 2026-11-20 既有的 WebView2 数据，非本次安装产生（本次未启动应用），未改动。

### 6. 文档一致性

| 文档 | 检查点 | 结果 |
| --- | --- | --- |
| `HANDOFF.md` | NSIS 为唯一发布候选（6,725,442 / `5CDFE47F…`）；Inno 标注可选；SmartScreen 已接受 | 一致 |
| `RELEASE_READINESS.md` | 当前候选 NSIS 唯一；Inno 可选；`7ACC0B8C…` 明确标注为“历史发布候选…已被取代” | 一致 |
| `MATRIX_RESULTS.md` | R2-01 记录 NSIS `5CDFE47F…`、Inno `7C6F87F6…` 可选、源码绑定 `dd32806`/`f6b1c322`/`cd736d70`、E2E 322/322 | 一致 |
| `FINAL_RELEASE_AUDIT.md` | 文件头声明为历史审计记录，指明 `33605D88…`/`d63af59` 与 `7ACC0B8C…`/`e025abb` 已被取代；新候选段落给出当前 NSIS/Inno/绑定/SmartScreen | 一致（见非阻断建议 7.5） |
| `USER_GUIDE.md` | 简体中文 NSIS、当前用户安装、只注册“打开方式”候选、Inno 可选、未签名与 SmartScreen 由用户接受并给出哈希校验步骤 | 一致 |

旧候选 `7ACC0B…`、`6D0937…`、`091ccba` 仅出现在历史/来源字段（如 `source.json.previousCandidate`）或明确的历史章节，未被写成当前候选。

### 7. UI 文案与入口抽查（静态）

- `SettingsView.vue`：无长说明性段落，仅有短标签与短提示（如“还没有注册任何工作区。”“恢复到新目录，不覆盖现有笔记库。”）；分区导航为 7 个短标签；字号选择器可用。
- `SidebarNav.vue`：底部仅 `云同步` 与 `设置` 两个入口；不存在独立的“同步中心/云端账户”入口。
- `CloudSyncView.vue`：单一“云同步”页面内以 `同步` / `账号与仓库` 两个 tab 承载原两入口；`/cloud` 仅做重定向到 `/sync?tab=accounts`，无独立导航。
- `CloudAccounts.vue` / `SyncCenter.vue`：仅短提示/空状态文案（如“选择要添加的账号。”“还没有同步记录。”），未见被要求删除的长说明性段落。
- 未发现属于“用户要求删除的长说明性文字”的遗留项，故不列为 finding。

## 四、逐项检查表

| # | 检查项 | 结论 |
| --- | --- | --- |
| 1 | 产品提交存在、tree 一致 | PASS |
| 2 | 16 文件哈希逐条匹配、清单聚合哈希一致 | PASS |
| 3 | HEAD 相对产品提交仅文档/证据变更 | PASS |
| 4 | 工作树仅既有截图修改与未跟踪规划包 | PASS |
| 5 | typecheck / lint / vitest(101) / cargo fmt | PASS |
| 6 | Clippy `-D warnings`、`cargo test --lib` 322 通过 | PASS |
| 7 | 构建原件与交付副本字节、SHA-256 一致 | PASS |
| 8 | 签名状态 NotSigned | PASS |
| 9 | NSIS 简体中文且无语言选择页 | PASS |
| 10 | 安装成功、文件/ProgId/RegisteredApplications/卸载项齐备 | PASS |
| 11 | 卸载彻底、`.md` 默认应用未变 | PASS（含一处模板级注册表残留，已清理，见 7.1） |
| 12 | 证据 JSON 与实际一致、E2E 与测试代码一致 | PASS（E2E 未复跑） |
| 13 | 五份交付文档 NSIS 唯一候选、Inno 可选、SmartScreen 已接受 | PASS |
| 14 | 设置页无长说明段落、云同步单入口 | PASS |

## 五、阻断问题

无。

## 六、非阻断建议 / Findings（不影响签发）

1. **卸载残留（NSIS 模板行为，低）**：正常/静默卸载（未勾选删除应用数据）后会残留 `HKCU\Software\QuickNote\QuickNote`（安装路径 + `Installer Language`）。建议在发布说明或已知问题中说明，或在 `installer-hooks.nsh` 的 `NSIS_HOOK_POSTUNINSTALL` 中无条件清理该键；近期不阻断。
2. **语言缓存值为 1033（低）**：`Installer Language=1033` 与简体中文界面不一致，属模板默认值，无用户可见影响，可作为后续清理项。
3. **卸载项 InstallLocation 含引号（极低）**：值形如 `"C:\qn-review-nsis"`，可能在“应用和功能”详情中显示引号；属模板引号处理，不影响卸载功能。
4. **`/editor-lab` 路由仍打进生产包（低）**：无任何 UI 入口，仅手工 hash URL 可达；若需要彻底移除开发态入口，可在后续版本条件化注册。
5. **`FINAL_RELEASE_AUDIT.md` 历史表格仍列出旧哈希（提示性）**：文件头已声明为历史记录并说明已被取代，但表格内 `33605D88…` 未在行内标注“历史”，建议后续在表头或行内加“历史候选”以免被误读。
6. **`CloudAccounts.vue` 存在开发向提示（低）**：`GITHUB_APP_CLIENT_ID` 未配置时会显示“请设置 GITHUB_APP_CLIENT_ID 后重启 QuickNote。”，属短错误提示；如面向最终用户，可改为更通用的失败文案。
7. **E2E 未由复签人复跑（流程性）**：E2E 322/322 依赖 debug 二进制、CDP 与合成服务；本次仅静态抽查一致，若需强证据建议保留可复现脚本或由第三方复跑。

## 七、残余风险

- 安装包未签名：首次运行可能出现 SmartScreen 提示；用户已明确接受，使用指南已给出哈希校验与“仍要运行”步骤。
- 复签人未复跑 GUI E2E；E2E 结论沿用既有证据，仅验证其与测试代码的静态一致性。
- Windows 10 真机验证、第二设备、第二账号等已由用户批准跳过（SKIPPED），不在本次候选范围。
- 可选 Inno 构建未做安装/卸载复验（本复核仅核对交付文件字节与哈希），因其不纳入发布。
- 本次安装复验仅核对安装后 `quicknote.exe` 大小与 release 产物一致，未在卸载前对其做哈希比对。

## 八、复核人声明

本复核独立执行：所有哈希、签名、Git 与构建/测试/安装命令均由本复核人当场运行；未采信既有文档结论；未修改任何产品代码、测试或交付文档（仅新增本报告）；未执行 git commit/push/reset 等写操作；未修改系统默认应用与用户笔记数据；安装复验产生的临时安装目录与注册表残留已清理完毕。

结论：**PASS —— 同意签发为本地发布候选（未签名，SmartScreen 由用户接受）。**
