# QuickNote Phase 0.6 · CodeMirror 6 编辑体验深化验证报告

- 日期：2026-11-20
- 验证目录：`spike/codemirror-poc06/`
- Tauri identifier：`com.quicknote.cmspike06`
- 测试工作区：`%TEMP%\QuickNotePhase06\run-*`（每次启动新建，测试文件不进入笔记仓库）
- 结论：**推荐正式冻结 CodeMirror 6 作为 QuickNote 编辑器内核；冻结前需先确定表格交互形态、图片相对路径策略与链接点击策略。**
- 本次未进入 M1，未修改 `docs/TECH_SPIKE_REPORT.md` 与 `docs/TECH_SPIKE_PHASE_05_REPORT.md`，未删除任何原有 PoC。

## 1. 结论摘要

| 验证项 | 结果 | 说明 |
|---|---|---|
| 24 个 Markdown 样本往返 | **24 / 24 完全一致（100%）** | `setDoc` 后直接 `state.doc.toString()`，无序列化 |
| Widget / Decoration 不改源码 | **通过** | 8 个代表性样本全选、选区变化、Widget 渲染后长度不变 |
| 表格单元格编辑 | **通过** | 只替换目标单元格 range，单行差异 |
| 表格 Tab / Shift+Tab | **通过** | 焦点按行列移动，源码不变 |
| 表格增删行列 | **通过** | 只替换表格块范围 |
| 图片本地显示 | **通过** | `qnasset` 协议返回 200 + `image/png`，显示 160×100 |
| 图片粘贴 | **通过** | 剪贴板 → PNG 落盘 → 插入相对路径 |
| 图片拖放 | **通过（事件链路）** | Tauri `file-drop` 事件 → 导入 → 插入引用 |
| 资源协议安全校验 | **通过** | `../` → 403；绝对路径 → 403；不存在 → 404 |
| 代码块高亮 / 语言标识 / 复制 | **通过** | ts / python / rust 三个代码块，23 个高亮 span，复制成功 |
| 代码块内编辑与围栏保留 | **通过** | 编辑后围栏数量不变，撤销可恢复 |
| 中文 IME 组合输入 | **通过（CDP 组合事件）** | composition start/update/end 全部触发，提交“中文”无丢字 |
| 撤销 / 重做 | **通过** | 删除 2 字 → 撤销 → 重做 → 再撤销，内容逐步精确恢复 |
| 光标跳动 / 内容丢失 | **未发现** | 左右移动每步 ±1，点击标记区不改变源码 |
| 1MB 文档 | **通过** | dispatch 124ms，首帧 140ms，读取 3ms |
| 1MB 文档输入（含装饰刷新） | 平均 12.1ms / 最大 56ms | 优化视口增量后数据 |
| 200 个表格 / 500 个图片引用 | 57ms / 65ms | 仅渲染视口内 7 / 13 个 Widget |
| 5000 次连续编辑 | 13.1s（2.63ms/次） | heap 49.9 → 56.5MB |
| 125% / 150% / 200% 缩放 | **通过** | 点击定位 + 输入均正确，200% 有系统级截图 |

**推荐冻结理由**：数据保真是硬指标，CodeMirror 6 在 0.5 与 0.6 两轮均为 24/24；本轮补齐的表格、图片、代码块 Widget 全部做到“显示层修改源码、编辑层最小范围修改”；光标、选择、IME、撤销没有出现跳光标或内容丢失；1MB、大量表格、大量图片与 200% 缩放均可工作。

## 2. 环境与版本

| 项目 | 版本 |
|---|---|
| Windows | Windows 11 专业版 10.0.26200 x64 |
| Node.js / npm | v24.14.0 / 11.9.0 |
| Rust | 1.100.0 stable-msvc |
| Tauri | 2.12.7 |
| Vue / Vite / TypeScript | 3.5.45 / 8.3.8 / 6.0.3 |
| CodeMirror | `codemirror` 6.0.2、`@codemirror/view` 6.43.15、`@codemirror/state` 6.7.6、`@codemirror/lang-markdown` 6.5.2、`@lezer/markdown` 1.8.1 |
| WebView2 | 157.0.4341.60（CDP 报告版本） |
| 测试方式 | Tauri dev + WebView2 CDP + Playwright 驱动；IME 使用 CDP composition 事件模拟 |

测试期间 WebView2 使用 `--disable-gpu` 运行（原因见 §10 未解决问题 7）。

## 3. 独立模块与数据保真设计

### 3.1 独立模块

- 新增 `spike/codemirror-poc06/`，独立 `package.json`、独立 Vite 端口 1440、独立 identifier、独立 WebView2 数据目录。
- 0.5 的 `spike/milkdown-poc/`、`spike/codemirror-poc/` 与两份旧报告均未修改。
- 24 个样本由 `src/lib/fixtures.ts` 从 0.5 原样复制，未改写样本内容。

### 3.2 数据保真约束

- 全部 Markdown 文本只存在于 CodeMirror `EditorState.doc`，Widget 与 Decoration 不写入 doc。
- 行内装饰（标题、粗体、斜体、删除线、行内代码、链接、引用、表格行、代码块行）由 `ViewPlugin` 提供。
- **Block Widget（表格预览、代码块头）由 `StateField` 提供**。这是 CM6 的硬约束：block decoration 不能由 ViewPlugin 提供，否则会抛 `RangeError: Block decorations may not be specified via plugins`。
- 表格单元格提交只替换该单元格的精确 range；增删行列只替换该表格块范围；不存在整篇文档重新序列化。
- 表格 Widget 的焦点恢复使用“待恢复焦点 + requestAnimationFrame”，Widget 重建后回到目标单元格。

### 3.3 关键文件

| 文件 | 作用 |
|---|---|
| `src/lib/inline-render.ts` | 行内装饰、block 装饰 StateField、视口窗口刷新 |
| `src/lib/table-model.ts` | 表格解析、单元格 range、增删行列 |
| `src/lib/table-widget.ts` | 表格 Widget、Tab/Shift+Tab、焦点恢复、单元格提交 |
| `src/lib/image-widget.ts` | 图片 Widget、相对路径白名单、`qnasset` URL |
| `src/lib/code-block-widget.ts` | 代码块语言标签与复制按钮 |
| `src/components/CodeMirrorEditor.vue` | 编辑器装配、setDoc/getDoc、选区、撤销 API |
| `src-tauri/src/lib.rs` | 工作区、附件导入、`qnasset` 协议、拖放事件、缩放 |

## 4. 测试用例与结果

### 4.1 24 样本往返与渲染完整性

| ID | 用例 | 步骤 | 预期 | 结果 |
|---|---|---|---|---|
| RT-01 | 24 样本往返 | 逐个 `setDoc(markdown)` → `getDoc()` → 分析器比对 | 24/24 完全一致 | **通过，24/24** |
| RT-02 | 渲染完整性 | 载入 F02/F05/F08/F10/F14/F18/F20/F24，全选后再次读取 | 长度与内容不变 | **通过** |
| RT-03 | Widget 不改源码 | 表格、图片、代码块 Widget 渲染后读取 doc | 与渲染前一致 | **通过** |
| RT-04 | 选区变化不改源码 | 光标 0 → 文档末尾 → 再读取 | 内容不变 | **通过** |
| RT-05 | 证据导出 | 导出报告到 artifacts | 生成 md + json | **通过** |

证据：`spike/codemirror-poc06/artifacts/cm06-roundtrip-2026-11-20T08-58-02-643Z.md`、
`cm06-roundtrip-2026-11-20T08-58-02-643Z.json`、`02-roundtrip.png`。

### 4.2 表格 Widget

表格 PoC 形态：**表格源码保留在原位，Widget 显示在表格块下方**；这不是 Typora 的“就地编辑整张表”，而是本轮刻意选择的安全形态（见 §10-1）。

| ID | 用例 | 步骤 | 预期 | 结果 |
|---|---|---|---|---|
| TB-01 | 单元格编辑 | 将第 2 行第 1 列改为“香蕉”并提交 | 仅该单元格文本变化，源码其余行不动 | **通过**：单行差异，`\| 香蕉 \|` |
| TB-02 | Tab 导航 | 编辑后按 Tab | 焦点移到同表下一单元格 | **通过**：row=1 col=1 |
| TB-03 | Shift+Tab 导航 | 在 row=1 col=1 按 Shift+Tab | 焦点移到 row=1 col=0 | **通过** |
| TB-04 | 新增行 | 点击“+ 行” | 表格源码增加一行 | **通过**：表格行 4 → 5 |
| TB-05 | 新增列 | 点击“+ 列” | 每行与分隔符增加一列 | **通过**：`\| 名称 \| 数量 \| 说明 \|  \|` |
| TB-06 | 删除行/列 | 点击“- 行”“- 列” | 恢复 3 列 2 行数据 | **通过** |
| TB-07 | 源码不变直到提交 | 只渲染、点击工具栏外区域 | doc 不变 | **通过** |
| TB-08 | 焦点不丢失 | 连续 Tab 跨单元格 | 焦点始终落在输入框 | **通过** |

证据：`03-table.png`、`core-drive.json`。

### 4.3 图片 Widget

| ID | 用例 | 步骤 | 预期 | 结果 |
|---|---|---|---|---|
| IMG-01 | 本地图片即时显示 | 粘贴剪贴板图片，等待 load | `<img>` naturalWidth/Height 非 0 | **通过**：160×100 |
| IMG-02 | 尺寸显示 | 读取 `.cm-image-meta` | 显示像素尺寸 | **通过**：`160×100 · 图片` |
| IMG-03 | 粘贴落盘 | 粘贴 | 文件写入 `assets/images/`，doc 插入相对路径 | **通过**：1170 B PNG |
| IMG-04 | 相对路径引用 | 读取 doc | 只出现 `assets/images/...` | **通过** |
| IMG-05 | 协议加载 | 请求 `http://qnasset.localhost/...` | 200 + `image/png` | **通过** |
| IMG-06 | 路径穿越 | 请求 `../secret.png`（URL 编码） | 403，不读出工作区 | **通过**：403 |
| IMG-07 | 绝对路径 | 请求 `C:\Windows\win.ini`（URL 编码） | 403 | **通过**：403 |
| IMG-08 | 不存在文件 | 请求 `assets/images/not-exist.png` | 404 | **通过**：404 |
| IMG-09 | 前端路径拦截 | 插入 `![](../secret.png)` | Widget 显示“路径被拒绝” | **通过** |
| IMG-10 | 拖放导入 | 触发 Tauri `file-drop` 事件 | 导入文件、插入引用、刷新附件表 | **通过**：80×50，255 B |

证据：`04-image.png`、`11-image-drop.png`、`extra-drive.json`。

### 4.4 代码块

| ID | 用例 | 步骤 | 预期 | 结果 |
|---|---|---|---|---|
| CODE-01 | 语言标识 | 载入 ts/python/rust 三个代码块 | 头部显示语言 | **通过**：3 个，`ts/python/rust` |
| CODE-02 | 语法高亮 | 统计颜色不同的 span | > 0 | **通过**：23 个 |
| CODE-03 | 复制代码 | 点击“复制代码” | 按钮变为“已复制” | **通过** |
| CODE-04 | 复制不改源码 | 复制前后读取 doc | 完全一致 | **通过** |
| CODE-05 | 围栏与语言保留 | 读取 doc | 6 个围栏行，语言标识原样 | **通过** |
| CODE-06 | 代码块内编辑 | 在 `const answer...` 行尾输入 ` // edited` 后撤销 | 文本进入代码块，围栏不变，撤销恢复 | **通过** |

证据：`05-code.png`、`12-code-edit.png`、`code-edit-drive.json`、`core-drive.json`。

### 4.5 Typora 式行内渲染

| ID | 元素 | 观察方式 | 结果 |
|---|---|---|---|
| INL-01 | 标题 | H1/H2/H3 字号与字重变化 | **通过** |
| INL-02 | 粗体 | 光标进入显示 `**`，移出隐藏，文字加粗 | **通过** |
| INL-03 | 斜体 | 同上 | **通过** |
| INL-04 | 删除线 | 同上 | **通过** |
| INL-05 | 行内代码 | 等宽字体与背景，标记隐藏/恢复 | **通过** |
| INL-06 | 链接 | 链接文字着色，URL 保留 | **通过（不可点击，见 §10-3）** |
| INL-07 | 引用 | 左侧引用样式 | **通过** |
| INL-08 | 表格 | 源码行样式 + 下方表格 Widget | **通过** |
| INL-09 | 图片 | 源码替换为图片 Widget，光标进入恢复源码 | **通过** |

证据：`10-interaction.png`、`03-table.png`、`04-image.png`。

### 4.6 光标、选择、IME 与撤销

| ID | 用例 | 步骤 | 预期 | 结果 |
|---|---|---|---|---|
| IX-01 | 点击标记区域 | 点击粗体文字与 `**` 位置 | 光标落在节点内，不崩溃，源码不变 | **通过**：head=11/14 |
| IX-02 | 左右移动 | 在粗体内部按两次 ArrowLeft | 每步 ±1，不跳位 | **通过**：14→13→12 |
| IX-03 | Shift 选择 | 从粗体起点 Shift+ArrowRight ×2 | 选中“粗体”，源码不变 | **通过** |
| IX-04 | 部分选中删除 | 选中“粗体”后 Backspace | 只删 2 字，其余完整 | **通过** |
| IX-05 | 撤销 | Ctrl+Z | 精确恢复原文 | **通过** |
| IX-06 | 重做 | Ctrl+Y | 精确恢复删除后的内容 | **通过** |
| IX-07 | 再次撤销 | Ctrl+Z | 再次精确恢复原文 | **通过** |
| IX-08 | 标记隐藏/恢复（键盘） | ArrowUp 离开段落、ArrowDown 返回 | 隐藏 → 恢复 | **通过** |
| IX-09 | 标记隐藏/恢复（点击） | 点击文档开头 | `**`/`~~` 从 DOM 消失 | **通过** |
| IX-10 | 中文 IME | CDP composition + commit “中文” | composition 事件完整，正文追加“中文” | **通过** |
| IX-11 | 选区变化不改源码 | 0 → 末尾选区切换 | doc 不变 | **通过** |
| IX-12 | 光标跳动/内容丢失 | 上述全过程对比 doc 快照 | 无丢失、无跳位 | **未发现** |

证据：`interaction-drive.json`、`10-interaction.png`。

## 5. 24 样本逐项结果

24 个样本全部“完全一致”。明细见导出的
[`cm06-roundtrip-2026-11-20T08-58-02-643Z.md`](archive/spike/codemirror-poc06/artifacts/cm06-roundtrip-2026-11-20T08-58-02-643Z.md)。

| 样本组 | 覆盖内容 | 结果 |
|---|---|---|
| F01–F06 | 标题、强调、删除线、列表、任务列表、引用 | 6/6 一致 |
| F07–F12 | 代码块、表格、链接与图片、分隔线、中文混排、转义 | 6/6 一致 |
| F13–F18 | Setext 标题、缩进代码块、HTML、脚注、公式、引用式链接 | 6/6 一致 |
| F19–F24 | 波浪线围栏、松散列表、混合图片链接、无语言围栏、列表内代码、连续空行 | 6/6 一致 |

## 6. 性能数据

环境：WebView2 157，Tauri dev，`--disable-gpu`，1MiB UTF-8 Markdown（663,832 字符），结果保存在 `perf-drive.json`。

| ID | 场景 | 数据 | 结论 |
|---|---|---|---|
| PF-01 | 1MB 载入 | dispatch 124ms / 首帧 140ms / get 3ms | 可用 |
| PF-02 | 1MB 下连续 200 次插入 | 519ms，平均 2.59ms/次 | 输入链路本身很快 |
| PF-03 | 1MB 下 20 次输入（含装饰刷新） | 平均 12.1ms，最大 56ms | 可接受，最大值为首次重建 |
| PF-04 | 200 个表格 | set 57ms；视口内 Widget 7 个 | 虚拟化生效 |
| PF-05 | 500 个图片引用 | set 65ms；视口内 Widget 13 个 | 虚拟化生效 |
| PF-06 | 500 次编辑 + 撤销 | 编辑 55ms；撤销 107 步 17ms；heap 50.2→49.7MB | 历史默认保留约 100+ 步 |
| PF-07 | 5000 次连续编辑 | 13,137ms（2.63ms/次）；heap 49.9→56.5MB | 无持续增长趋势 |
| PF-08 | 1MB 下滚动/大文档布局 | 页面高度 948px，编辑器固定 480px | 通过 |

### 6.1 本轮发现并修复的性能问题

| 问题 | 现象 | 修复 |
|---|---|---|
| Block 装饰全量重算 | 1MB 文档每次输入重扫全文档，200 次插入耗时 8,392ms（41.96ms/次） | block 装饰改为 StateField + 视口窗口（±5000 字符）+ rAF 合并刷新；200 次插入降至 519ms |
| 编辑器高度被 CSS 覆盖 | `.cm-editor { height: auto }` 让 1MB 文档页面高达 1,495,747px，截图失败 | 删除该规则，恢复各页面固定高度与内部滚动 |

> `performance.memory` 受 GC 时机影响很大（示例：1MB 测试前后出现 567.7MB → 32.5MB 的回落），上表 heap 仅用于趋势参考，不作为精确内存结论。

## 7. DPI / 缩放

通过 Rust `set_zoom` 代理 WebView 缩放，未修改系统 DPI。

| ID | 缩放 | innerWidth×Height | devicePixelRatio | 编辑器 CSS 宽度 | 点击定位 + 输入“甲” |
|---|---|---|---|---|---|
| DPI-01 | 100% | 1280×900 | 1.0 | 1184px | 通过 |
| DPI-02 | 125% | 1024×720 | 1.25 | 931px | 通过 |
| DPI-03 | 150% | 853×600 | 1.5 | 763px | 通过 |
| DPI-04 | 200% | 640×450 | 2.0 | 551px | 通过 |

200% 下 WebView2 的 CDP 截图返回空白，已改用系统级窗口截图
[`09-dpi-200-os.png`](archive/spike/codemirror-poc06/artifacts/09-dpi-200-os.png) 作为证据；界面、按钮、结果表均正常放大。

## 8. 截图与证据清单

| 文件 | 内容 |
|---|---|
| [`01-start.png`](archive/spike/codemirror-poc06/artifacts/01-start.png) | 应用启动 |
| [`02-roundtrip.png`](archive/spike/codemirror-poc06/artifacts/02-roundtrip.png) | 24/24 往返结果与完整性 |
| [`03-table.png`](archive/spike/codemirror-poc06/artifacts/03-table.png) | 表格源码 + Widget + 增删行列 |
| [`04-image.png`](archive/spike/codemirror-poc06/artifacts/04-image.png) | 图片显示、尺寸、安全拒绝 |
| [`05-code.png`](archive/spike/codemirror-poc06/artifacts/05-code.png) | 代码块语言标识与高亮 |
| [`06-perf-1mb.png`](archive/spike/codemirror-poc06/artifacts/06-perf-1mb.png) | 1MB 文档 |
| [`07-perf-tables.png`](archive/spike/codemirror-poc06/artifacts/07-perf-tables.png) | 200 个表格 |
| [`08-perf-images.png`](archive/spike/codemirror-poc06/artifacts/08-perf-images.png) | 500 个图片引用 |
| [`09-dpi-100/125/150/200.png`](archive/spike/codemirror-poc06/artifacts) | DPI 截图（200% 为空白，见下） |
| [`09-dpi-200-os.png`](archive/spike/codemirror-poc06/artifacts/09-dpi-200-os.png) | 200% 系统级截图 |
| [`10-interaction.png`](archive/spike/codemirror-poc06/artifacts/10-interaction.png) | 行内渲染与交互页 |
| [`11-image-drop.png`](archive/spike/codemirror-poc06/artifacts/11-image-drop.png) | 拖放导入后 |
| [`12-code-edit.png`](archive/spike/codemirror-poc06/artifacts/12-code-edit.png) | 代码块内编辑 |

机器可读证据：`core-drive.json`、`interaction-drive.json`、`perf-drive.json`、`extra-drive.json`、`code-edit-drive.json`。

## 9. 复现方式

```powershell
cd spike/codemirror-poc06
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9226 --disable-gpu"
npm run tauri dev

# 另开终端
node scripts/drive-core.mjs
node scripts/drive-interaction.mjs
node scripts/drive-perf.mjs
node scripts/drive-extra.mjs
node scripts/drive-code-edit.mjs
```

截图脚本：`scripts/capture-window.ps1`；缩放脚本：`scripts/set-zoom.mjs`。

## 10. 未解决问题与限制

1. **表格不是 Typora 就地表格**：当前是“源码在上、Widget 在下”的安全形态。优点是不用隐藏源码、数据绝对安全；缺点是视觉上仍是双份。M1 前必须确定目标形态：就地编辑、源码折叠、还是保持混合。
2. **图片父级相对路径被拒绝**：`../assets/x.png` 会被前端与 Rust 双重拒绝，因此样本 F09/F21 中类似路径会显示错误 Widget。需要在工作区 canonical root 内允许父级路径，或规定图片只能位于 `assets/` 下。
3. **链接不可点击**：目前只做视觉着色，`[链接](url)` 的方括号与 URL 仍显示。需要确定 Typora 式“点击打开 / Ctrl+点击编辑”的交互。
4. **链接标记未隐藏**：粗体、斜体、删除线、行内代码的标记会隐藏/恢复；链接的 `[]()` 暂未隐藏。
5. **Block Widget 窗口为视口 ±5000 字符**：极长的表格或代码块如果跨出窗口，可能短暂缺少预览，滚动后补上。需要为超长块做专门测试与按块缓存。
6. **撤销历史默认深度约 107 步**：CM6 `history` 默认 `minDepth` 约 100；产品需要决定是否调大以及对应的内存预算。
7. **WebView2 在 CDP 会话中出现过崩溃转储**：测试期间记录到 3 次 `.dmp`（16:50–16:52），随后使用 `--disable-gpu` 连续测试稳定。无法确认是测试工具、驱动还是应用自身；M1 需要加入 WebView2 崩溃监控与自动恢复策略。
8. **IME 为模拟验证**：本轮用 CDP `Input.imeSetComposition` + `insertText` 触发真实 composition 事件，未使用物理中文输入法。冻结前建议用微软拼音做一次人工验收。
9. **拖放为事件链路验证**：通过 Tauri `file-drop` 事件触发导入，未模拟真实 OS 拖拽手势；`asset_import_file` 与前端监听链路已覆盖。
10. **表格增删行列会重写整个表格块**：这是允许的（只重写该块，不是整篇），但会改变该表格的对齐空格形态；单元格编辑不会。
11. **`performance.memory` 不可靠**：heap 数据受 GC 影响，只能看趋势，不能作为精确内存指标。
12. **`qnasset` 响应未加 CORS 头**：`<img>` 正常；未来若需要用 `fetch`/Canvas 读取图片，需要补充 CORS 与缓存策略。
13. **代码高亮依赖 language-data 懒加载**：首次进入某语言代码块会有 chunk 加载延迟；离线场景需确认所有目标语言已本地打包。
14. **1MB 文档下 200 个表格仅验证了载入**：未单独测量“1MB + 表格内连续编辑”的最坏组合。

## 11. 是否推荐正式冻结 CodeMirror 6

### 推荐：**冻结**，但附带前置条件

支持冻结的证据：

- 数据保真：两轮独立 PoC 均 24/24；本轮 Widget、选区、IME、撤销全程未改写源码。
- 编辑体验：表格单元格编辑、Tab/Shift+Tab、增删行列、代码块编辑、图片粘贴/拖放、行内标记隐藏与恢复均已跑通。
- 性能：1MB 文档首帧 140ms；输入含装饰刷新平均 12.1ms；200 表格/500 图片载入 57/65ms；5000 次编辑无持续内存增长。
- 可演进性：block decoration 必须走 StateField 的约束已明确，视口窗口方案已验证；后续可就地表格、链接点击、图片策略继续在 CM6 上迭代。
- 工程风险可控：Tauri 2 + Vue 3 + Rust 基础设施保持不变，编辑器内核替换成本集中在 `src/lib` 与 `CodeMirrorEditor.vue`。

冻结前必须完成的产品/技术决策：

1. 表格最终交互形态（就地编辑 vs 混合 Widget）。
2. 图片路径策略（是否允许 `../`、是否强制 `assets/`）。
3. 链接点击与编辑语义。
4. 撤销历史深度与内存预算。
5. 用物理中文输入法做一次人工 IME 验收。
6. 将本轮 24 样本 + 表格/图片/代码块/光标用例固化为回归测试。

## 12. 本次变更文件

新增（均为 0.6 独立 PoC，不影响正式工程）：

- `spike/codemirror-poc06/`（完整 Tauri + Vue + TS PoC）
- `spike/codemirror-poc06/scripts/drive-core.mjs`
- `spike/codemirror-poc06/scripts/drive-interaction.mjs`
- `spike/codemirror-poc06/scripts/drive-perf.mjs`
- `spike/codemirror-poc06/scripts/drive-extra.mjs`
- `spike/codemirror-poc06/scripts/drive-code-edit.mjs`
- `spike/codemirror-poc06/scripts/set-zoom.mjs`
- `spike/codemirror-poc06/scripts/capture-window.ps1`
- `spike/codemirror-poc06/artifacts/`（截图与 JSON/Markdown 证据）
- `docs/TECH_SPIKE_PHASE_06_REPORT.md`（本文件）

未修改：

- `docs/TECH_SPIKE_REPORT.md`
- `docs/TECH_SPIKE_PHASE_05_REPORT.md`
- `spike/milkdown-poc/`、`spike/codemirror-poc/`、`spike/window-poc/`、`spike/git-poc/`

## 13. 停止点

Phase 0.6 到此停止，等待审核。未进入 M1，未将 CodeMirror 写入正式依赖，未删除任何原有 PoC。
