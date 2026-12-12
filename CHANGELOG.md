# Changelog

本项目从 M1 起记录用户可见变化与里程碑交付。技术验证阶段（Phase 0 / 0.5 / 0.6）的详细证据见 `docs/TECH_SPIKE_REPORT.md`、`docs/TECH_SPIKE_PHASE_05_REPORT.md`、`docs/TECH_SPIKE_PHASE_06_REPORT.md`。

## [0.1.31] - 2026-12-12

- 左侧新增「密码保险库」，分工作区加密保存账号、密码、API Key 和备注。密码默认隐藏，闲置 5 分钟或隐藏到托盘时自动锁定。主密码无法重置，请单独妥善保管。
- 支持通过整库或 Gitee 团队目录手动同步保险库密文。选择性同步不包含根目录保险库。两端同时修改时提示冲突，ZIP 备份保留密文。[使用和恢复说明](docs/PASSWORD_VAULT.md)
- 顶栏「笔记列表」可单独折叠中间栏，重启后记住本机选择。搜索和回收站等视图可临时展开，回到文件夹树后恢复收起。

## [0.1.30] - 2026-12-11

- 打开和切换笔记文件夹统一到左侧，显示当前路径；顶部移除重复的工作区入口，管理和备份从设置进入。
- 左侧目录树显示根目录及子目录中的 Markdown 文件，点击或按 Enter 直接打开，保留新建文件夹、子文件夹和重命名。
- 保留未提交表格、保存失败和退出期间的操作保护；修复旧打开请求迟到时覆盖较新笔记选择的问题。
- 修复矮窗口中文件树被挤没，以及窄窗口下编辑器操作按钮横向溢出的问题。

## [0.1.29] - 2026-12-11

- 公式渲染、导出界面与对照阅读按需加载，保留离线使用；修复首次脚注公式导出与冷态表格公式复制的边界。
- 大文档字数统计使用独立的纯文本解析依赖，修复生产 Worker 中的 DOM 引用错误，减少 Worker 资源体积。
- 分离表格视图与菜单、文档标签、同步及备份的职责模块，保持既有公开接口、保存与旧 Git v1 ZIP 兼容行为。
- 内置 OCR 结果在 AppData 中按工作区持久缓存，重启后可复用；图片、引擎或模型变化后失效，缓存异常时重新识别。
- 补充贡献和安全报告说明；历史验证、阶段交接与旧计划迁入 `docs/archive/`，当前开发状态与任务迁入 `docs/development/`。

- 设置中的「工作区管理与备份」统一为侧栏菜单项，保留独立工作区操作页面。
- 回收站与恢复中心隐藏不适用的「搜索截图文字」入口。
- 增加 Windows CI 质量检查，下一版冻结新功能，按稳定性打磨计划分批补回归与优化性能。

## [0.1.28] - 2026-12-11

- 回收站页头新增「清空回收站」，确认当前工作区与数量后永久清理；取消不删除，其他工作区和确认后新移入的笔记保留，失败时显示剩余结果。
- 设置改为五类导航，点击分类只显示对应偏好；编辑器按自动配对、内容显示、中文输入和格式快捷键分组，支持窄窗口。
- 顶部新增「管理工作区」，工作区管理和 ZIP 备份与恢复迁入独立页面；AI、Wiki 的工作区入口同步调整。
- 手写或粘贴「1、事项」后按 Enter 自动继续「2、3、」，空编号项再次按 Enter 结束，Shift+Enter 只换行；行内和源码模式均支持。
- 每日笔记设置显示当天笔记的完整保存路径，根目录选项改为「工作区文件夹（根目录）」。
- 笔记列表右键新增「在资源管理器中显示」，打开所在文件夹并选中这篇笔记。

## [0.1.27] - 2026-12-11

- 修复行内模式中手写或粘贴「1、2、3、」编号文字时，按回车额外插入空行的问题。

## [0.1.26] - 2026-12-10

- 编辑帮助在切换分类和搜索时保持位置稳定。「编辑和查找」「表格」「链接与目录」可按操作展开，点击搜索结果可直接定位到对应段落。

## [0.1.25] - 2026-12-10

- 编辑器右键菜单改为两级。剪切、复制、粘贴可以直接使用，文字格式、插入、列表、段落和表格操作按需展开。窗口较窄时可原地进入分类，再返回主菜单。

## [0.1.24] - 2026-12-10

- Windows 资源管理器的「右键 → 新建」增加「Markdown 文档」，可以直接在当前文件夹创建空白 `.md` 文件。
- 在行内模式点击、选中或筛选定位标题时，标题和加粗文字持续以排版效果显示。跳转后可以直接输入，切换到源码模式可查看原始标记。

## [0.1.23] - 2026-12-10

- Windows 安装包内置简体中文和英文 OCR。在笔记列表搜索 PNG/JPEG 截图中的文字，点击结果可定位到原图。
- 新增反向链接、移动前引用预览、拖入附件、每日笔记和待办汇总，支持导出带附件的 Markdown ZIP 和可编辑的 Word 文档。
- 修复退出有序列表后创建分级标题的操作。工作区笔记支持本地历史对比与恢复副本。

## [0.1.22] - 2026-12-07

- 从资源管理器打开工作区外的 Markdown 文件时只显示文档窗口。重复打开会回到同一窗口，原来的 QuickNote 页面保持不变。
- 顶部文档标签增加关闭按钮。工作区笔记保存失败会保留标签，独立文档有未保存的改动时会提示确认。

## [0.1.21] - 候选

- `Ctrl+1` 至 `Ctrl+6` 和 `Ctrl+0` 现在按 Markdown 结构转换标题和正文，支持下划线式标题。批量设置标题会保留文档头、代码和标题文字末尾原本可见的井号。
- 只读对照和导出根据列表项开头的 Markdown 原文识别任务框。转义的 `\[x]` 和用实体写的括号会保留文字，有同名引用链接时真正的任务框也能正确显示。
- `请**注意：**下一步` 等中文加粗写法在正文、表格、只读对照和导出中显示一致，代码中的星号保持原样。
- 旧 README 链接中连续空格产生的多枚连字符可以定位到对应标题。大纲按字面显示标题里的行内代码，使用旧章节地址的链接仍可跳转。同名标题及手写锚点沿用原有目标。
- 独立文档保存期间再按一次 `Ctrl+S` 或点击「保存」，会在前一次写入返回后保存这次请求的内容。之后继续输入的草稿仍可单独保存。
- 缩小表格时，如果正在编辑的单元格被裁掉，一次撤销会回到该格并恢复原选区。继续输入会替换原来选中的文字。
- 工作区与独立窗口的建表按钮和 F1 帮助显示当前快捷键。可在帮助中搜索「创建表格」「复制表格」或「表格查找」。
- 在表格末格按 `Tab` 新增一行后，一次撤销会回到原单元格并保留先前的草稿和选区，跨页也能继续编辑。
- 修改同一单元格中的文字时，保留未编辑的原有换行标记及转义。新插入的格内换行使用 `<br>`。

- 行内正文中，选中同一链接内的文字后从右键编辑，取消会回到原选区，反向选择也会保留。
- 表格单元格里有多个链接时，在预览中右键选择「插入或编辑链接」会编辑点中的链接。两个链接地址相同也可分别修改。
- 修复表格中转义引用标签相近时可能改到相邻链接的问题。右键编辑加粗文字中的裸网址会替换该网址，并保留两侧的加粗标记。

## [0.1.20] - 2026-12-01

- 可从右键、命令面板或 `/` 选择提示块类型。支持转换普通引用和切换已有提示块的类型，保留正文并可撤销。
- 新建空白文档时，输入 `/` 可直接打开插入菜单。
- 行内查找增加「可见文字」，支持跨加粗、斜体等格式查找，并在安全范围内保留 Markdown 标记执行替换。
- 编辑保存时保留 Markdown 文件原有换行符。新增换行沿用原文件格式。
- 表格切换行内和源码时保留当前单元格、选区与页码，提交的单元格输入仍可撤销。
- 引用式链接可从右键菜单跳到文档中的地址定义，并使用阅读历史返回。复制为 HTML 代码会保留选区使用的引用链接及其标题。
- 工作区和独立 Markdown 窗口可通过右键菜单、命令面板或 `/` 插入 Markdown 片段。支持本地片段、选区和日期变量，以及用 `Tab` 填写编号占位项。
- 新建笔记可选择并预览内置或本地 Markdown 模板，填入标题和本地日期、时间，并把光标定位到模板指定的位置。
- 编辑器设置可独立开启输入时添加中英文空格和转换直角引号，处理行内正文的新输入。两项默认关闭。
- 编辑器工具栏和 `Ctrl+Alt+\` 可打开对照阅读，独立滚动和跳转章节。工作区可固定另一篇笔记，独立 Markdown 窗口可对照当前内容。
- 增加行内样式选择、样式删除、当前句子或行删除、内容块删除快捷键。表格沿用整格选择，可用同一套按键删当前数据行或整表，支持一次撤销。
- 工作区笔记和独立 Markdown 窗口可直接打印当前内容。支持纸张、边距、分页及页眉页脚，通过 Windows 上的 WebView2 打印预览确认。
- 可在编辑器设置录制常用格式、链接和表格快捷键，检测冲突或恢复默认。正文、表格和独立窗口共用键位，右键菜单显示实际组合键。
- 工作区笔记和独立 Markdown 窗口可用 Ctrl+Shift+E 沿用同一文档上次成功的 HTML 或 PDF 设置，导出最新内容并重新选择保存位置。
- 行内正文可拖动左侧把手重排同级段落、代码块和列表项。列表项携带子项，有序列表保留编号顺序，支持一步撤销。
- 行内粘贴纯文本会按字面保留 Markdown 符号。表格单元格内可以原样粘贴文字与分行，源码和代码正文直接插入原字符。
- 行内复制带上所用的脚注。粘贴时将定义放在笔记末尾，并为重名脚注分配新名称。
- 选中表格整行或整列后可剪切并粘贴到新位置。剪切成功才移除原行列，保留列对齐并支持撤销。
- 表格行首和列表头可点击加号插入行列，右键可选插入方向。点击点状把手可选中行或列。
- 同一篇笔记内，切到另一张表点击加号或操作把手时，会先将前一张表的草稿提交到笔记，再在目标表执行。
- 同一工作区内跨笔记复制粘贴行内正文或表格时，相对链接和图片按新目录调整，仍指向原文件。
- 表格选中整行或整列后可按 Delete 删除。粘贴网页表格时可展开合并单元格，内容留在左上格。
- 表格可选中并复制整行或整列。粘贴到单元格可插入行列，粘贴到同类整行或整列可替换，保留原有 Markdown 格式及复制列的对齐，支持一次撤销。
- 行内正文和表格的链接支持悬停预览地址，可直接打开或复制。
- 表格支持将一个单元格的值粘贴到整个多格选区，包括跨页区域，可一次撤销。
- 工作区搜索加入区分大小写、整词匹配和正则表达式，摘要按实际匹配突出显示，可继续点击或回车跳转。
- 行内围栏代码块可按 `Ctrl+A` 选中代码正文，再按一次选中整篇。复制和剪切带出代码正文，多行粘贴保留引用及列表的续行前缀。
- Markdown 表格源码可粘到现有表格并按单元格填入，保留行内样式、格内换行和目标列对齐。
- 工作区搜索可从结果直接定位正文匹配，包括跨页表格的单元格，摘要保留原始大小写。
- 表格右键可整理 Markdown 源码，对齐分隔符并保留内容、列对齐和分页。
- PDF 导出可生成保留标题层级的阅读器侧栏书签，支持直接跳转章节。
- HTML 与 PDF 导出可单独选择包含标题层级编号，导出内容保留原有标题链接。
- 设置可开启标题层级编号，行内标题、大纲和文档目录同步显示，使用原有的 Markdown 锚点。
- 行内正文的右键菜单和命令面板新增中英文空格与中文直角引号转换，支持选区或当前正文段落和单次撤销。
- 编辑器设置增加行内代码块行号和长行自动换行。关闭代码换行时可横向滚动，普通正文仍自动换行。
- 行内代码块的语言按钮可搜索语言名和别名。右键与命令面板可复制代码，并为 JavaScript、TypeScript、JSON 和 CSS 自动缩进所选代码或整块代码。
- 行内模式可从右键菜单或命令面板在内容块前后插入普通段落。用 `Ctrl+Shift+Enter` 可直接在列表、引用或代码块之后继续写正文。

## [0.1.19] - 2026-12-01

- 行内模式的新空白段落可输入 `/` 搜索插入命令，例如表格、图片、链接、标题和代码块。关闭菜单会保留已输入的文字。
- 行内模式支持选择和删除整个内容块，包括多行段落、带子项的列表项、代码块和跨页表格。删除可用一次撤销恢复。
- 行内正文、单元格和表格选区可复制为 HTML 代码，也可复制包含所有页的整张表格。HTML 标签可作为纯文本粘贴。
- 行内正文和表格可从右键或编辑命令面板选中当前样式的文字。嵌套格式可逐层扩大选区。
- 独立 Markdown 窗口可按 `Ctrl+P` 或点「定位标题」，搜索当前文档的章节。重名标题显示上级章节，跳转可返回原位置。
- 正文和表格中的链接都可用 `Alt+Enter` 打开。把光标放在链接内，或选中同一个链接内的文字即可跳转。

- 保留工作区笔记和独立 Markdown 的章节链接跳转、表格插入和右键「使用说明」。有序列表前三层显示数字、小写字母和罗马数字，无序列表前三层显示实心圆、空心圆和方块。Markdown 源码保持兼容。

## [0.1.18] - 2026-12-01

- 大表格可跨页扩展矩形选区。翻页后按住 Shift 点另一角，或用 `Alt+Shift+方向键` 扩展。复制、剪切和清空覆盖整个选区。
- 表格单元格可用 `Shift+Enter` 换行。多行内容保存为标准 Markdown 表格中的 `<br>`，复制和导出保留分行。
- 工作区笔记可通过相对链接打开库外已存在的 Markdown。确认实际路径后，按目标归属切换工作区或打开独立文档窗口，支持指定章节和阅读往返。
- 从外部 Markdown 打开工作区笔记后，可用 `Alt+←` 回到仍打开的外部文档，再用 `Alt+→` 回到工作区笔记。编辑器各自保留草稿、选区和阅读位置。
- 有序列表按层显示 `1.`、`a.`、`i.`，无序列表按层显示实心圆、空心圆、方块，继续使用标准 Markdown 源码。

## [0.1.17] - 2026-12-01

- 独立打开的 Markdown 文档也可以用工具栏、右键和快捷键插入表格、建立章节链接、查看大纲和打开使用说明。
- 支持相对文档链接和附件。用 `Alt+←` 和 `Alt+→` 在仍打开的外部文档之间返回或前进，同时保留各自的编辑草稿、选区和阅读位置。
- 通过链接打开的文档在保存时会核对原目录。目录被替换时，窗口保留草稿并提示重新打开。
- 在独立文档窗口可以选择、粘贴或拖入本地图片，还可以预览图片和调整显示宽度。
- 独立文档支持 HTML 和 PDF 导出。PDF 新增手动分页、按一级标题分页、页眉、页脚和页码。
- 保留表格换行、查找和复制，以及有序列表的数字、字母和罗马数字分层、无序列表的实心圆、空心圆和方块分层。列表源码继续使用标准 Markdown。

## [0.1.12] - 2026-11-30

- 主编辑区可用 Ctrl+K 或右键选择工作区笔记和标题。链接、大纲和目录跳转后可用 Alt+←、Alt+→ 返回或前进。
- 行内可预览 Markdown 引用式图片，单独调整一处的宽度。另存保留相对路径，外部导入可复制实际引用的本地附件。
- 底栏提供全文和选区的字词、字符、行数及阅读时间统计，支持表格选区。
- 保留表格插入、复制、多格编辑、右键帮助和列表分层。有序列表前三层依次显示数字、小写字母和罗马数字，无序列表依次显示实心圆、空心圆和方块；Markdown 源码保持兼容。

## [0.1.11] - 2026-11-30

- 每篇笔记在本次运行期间保留编辑模式、光标、选区、阅读位置及独立的撤销和重做历史。
- 可在编辑器设置中分别启用括号与引号配对、行内 Markdown 标记配对。
- 表格支持按矩形粘贴 Excel 或网页数据，可拖动重排行列，也可选中多格进行复制、剪切和清空。
- 延续章节链接跳转、表格插入、右键编辑帮助及列表分层。有序列表前三层显示数字、小写字母和小写罗马数字，无序列表显示实心圆、空心圆和方块。列表源码仍使用标准 Markdown。

## [0.1.10] - 2026-11-30

- 文档大纲随阅读和编辑位置高亮。支持树形与列表、逐级折叠、筛选同名标题和定位当前章节。
- Windows 主窗口支持 50%–300% 界面缩放并记住比例。窄窗口可切换导航、笔记列表和正文。
- 主笔记可一次插入多张本地图片，Markdown 保存相对链接。笔记另存到同工作区的其他目录时会重算相对链接，已有同名文件会保留。
- 补齐清除格式、选词、标题升降级、文件夹定位和重开标签等操作。修复连续编辑列表时缩进偶尔失效的问题。
- 保留章节链接、右键编辑帮助、表格以及有序和无序列表分层。有序前三层显示数字、小写字母和小写罗马数字，无序前三层显示实心圆、空心圆和方块。

## [0.1.9] - 2026-11-30

- 正文和表格支持 LaTeX 公式，Mermaid 流程图和时序图可离线预览。
- 新增脚注双向跳转、可折叠的 YAML 文档头和五种 Markdown 提示块。
- 正文和表格支持高亮、上下标、下划线及富文本复制粘贴。修复目录和表格旁拖选文字时的光标偏移。
- 保留章节链接跳转、右键编辑帮助、表格插入和编辑，以及 HTML / A4 PDF 导出。
- 有序列表按层显示数字、小写字母、小写罗马数字，无序列表按层显示实心圆、空心圆、方块。Markdown 源码保持兼容。

## [0.1.8] - 2026-11-30

- 正文链接可跳到当前笔记的标题或同工作区其他笔记的指定章节。支持复制标题链接和使用可点击的 `[TOC]` 目录。
- 编辑器右键菜单提供常用编辑操作、表格命令和帮助。`F1` 打开编辑帮助，`F8` 切换专注模式，`F9` 切换打字机模式。
- 可从工具栏或右键菜单插入表格并调整行列。表格单元格支持粗体、斜体、删除线、代码和链接，也可复制富文本。
- 可将当前笔记导出为独立 HTML 或 A4 PDF，保留目录、表格、章节链接和本地图片。
- 继续提供有序列表的数字、小写字母和罗马数字分层，以及无序列表的实心圆、空心圆和方块分层。Markdown 列表源码保持兼容。

## [0.1.7] - 2026-11-27

- 行内列表按层区分标记。有序列表前三层显示为数字、小写字母、小写罗马数字，无序列表显示为实心圆、空心圆、方块。Markdown 源码仍可用普通编辑器读写。
- 表格保存先提交单元格输入，支持跨页导航、选择表格大小、快捷插删行和复制。表格查找替换保留单元格边界，支持正则引用全文 `$0`。
- 行内任务可勾选，普通段落支持 Enter 新段和 Shift+Enter 段内换行。复制支持富文本和显式复制 Markdown，粘贴可选择纯文本。
- Ctrl+P 按文件名或路径打开笔记，Ctrl+Shift+F 搜索整个工作区，Ctrl+Shift+1 打开文档大纲。

## [0.1.5] - 2026-11-26

- 行内表格单元格默认自动换行，列数多时可以横向滚动。选中的单元格文字使用 Ctrl+C 复制，表格工具栏可复制整表、当前行或当前列。
- Ctrl+F 打开编辑区顶部的正文查找栏，显示匹配位置和总数。支持快捷键跳转、跨页定位表格单元格、按需展开替换与查找选项。
- 主窗口的红色工作区提示条可以关闭，关闭后可以继续编辑并保存当前笔记。

## [0.1.4] - 2026-11-25

- 同一个 Gitee 或 GitHub 仓库和分支可在不同电脑上选择各自的同步目录。现有工作区默认同步全部目录。
- 在「云同步 → 本机同步范围」保存目录选择后，可预览并同步。取消勾选会保留远端目录，有未保存或未同步的改动时会阻止缩小同步范围。
- 选择部分目录时，共享图片仍可用。新笔记请选择同步范围内的保存位置。需要创建包含完整 Git 历史的 ZIP 备份时，请先切回「全部目录」。

## G4 Cloud 2.0 候选

- 工作区可独立启用、暂停或关闭同步。旧 Gitee 私人令牌配置和已建立的 GitHub 绑定保持原有归属。
- 云端账户支持 GitHub 设备授权与 Gitee 私人令牌，可切换查看账号的仓库、创建空私仓并明确选择绑定。退出账号会保留工作区绑定，恢复后仍需要核对绑定的账号和仓库。
- 同步执行核对确认时的预览版本。变更过期、冲突和敏感文件会阻止上传，已发布 Wiki、附件及工作区共享标识可随 Git 同步。

## [G1 Core 2.0] - 2026-11-21

### Added

- 多工作区支持：本机工作区注册表（UUID）、共享 lineage（`<root>/.quicknote/workspace.json`）、添加/切换/重新定位/移除/永久删除。
- 顶栏工作区切换器与设置页「工作区管理」「备份与恢复」「Windows 文件关联」面板。
- 手动 ZIP 备份与安全恢复：清单 + 逐条目 SHA-256、可选 Git 历史（bundle）、路径与限额校验、恢复到新目录。
- Windows 文件关联：安装包注册 `.md` 与 `.markdown`；首次启动可跳过的引导，设置页可再次打开系统“默认应用”。
- 工作区外 Markdown 的独立外部文档窗口（`#/external`）与显式导入（保留原件、复制相对附件）。
- 命令族：`workspace_list`、`workspace_add_root`、`workspace_switch`、`workspace_relocate`、`workspace_remove`、`workspace_delete_preview`、`workspace_delete_permanently`、`workspace_resolve_file`、`open_files_take`、`external_*`、`backup_*`、`system_open_default_apps` 等。

### Changed

- 笔记、搜索、回收站、恢复、附件命令新增可选 `workspaceId`；省略时沿用当前工作区，旧调用与旧测试保持兼容。
- 编辑会话记录所属工作区，切换工作区后迟到的自动保存仍写回原工作区。
- 快速记录窗口在创建时固定目标工作区。
- `qnasset` 资源协议支持 `ws` 参数，多工作区下按笔记所属工作区解析附件。

### Fixed

- 旧单根目录配置在首次运行时自动迁移为一个工作区注册项；重复启动不会重复创建 UUID。
- 工作区根目录被移动后可通过“重新定位”恢复，并同步迁移索引、置顶、回收站、草稿与同步绑定分区。
- 移除工作区不再有删除磁盘文件的风险；永久删除需要预览真实根目录并二次确认。

### Security

- 永久删除拒绝盘符根、用户目录、AppData、重解析点与嵌套注册，且不影响远端仓库。
- ZIP 恢复拒绝越界路径、绝对路径、盘符、备用数据流、Windows 保留名、大小写冲突、链接条目、清单外条目与超限归档；失败时清理暂存目录且不落地目标。
- 备份范围排除 `.git` 管理目录、AppData、索引与凭据；清单不含绝对路径、Token 或 OAuth 回调。

### Tests

- `cargo test`：152/152 通过；`cargo fmt`、`cargo clippy --all-targets -- -D warnings` 通过。
- `npm run typecheck`、`npm run lint`、`npm run test`：通过（63/63）。
- `npm run test:e2e`：M1 10、M2 19、M3 48、M5 22、M4 24，合计 123/123。
- `npm run test:e2e:g1`：33/33 通过（新增）。
- `npm run test:e2e:m5.2b`：13/13 通过。
- `npm run tauri build`：通过；NSIS 5.39 MiB。

### Documentation

- 新增 `quicknote-delivery/G1/`（HANDOFF / PROGRESS / MATRIX_RESULTS / EVIDENCE）。
- 更新 `docs/IPC_CONTRACT.md`（第 12 节）、`docs/ARCHITECTURE.md`（6.6）、`.ai/PROJECT_STATE.md`、`.ai/TASKS.md`。

### Not implemented

- G2 Wiki 1.0 与 G3 AI（等待 G1 独立 PASS 与用户放行）。
- C3-01 / C3-02 的 Windows 证据：安装候选包后的默认应用选择与 Explorer 冷/热启动打开。

## [M5.2-C1] - 2026-11-21

### Added

- `ProviderId`、`ProviderCapabilities`、`CloudError`、`AuthChallenge`、`LoginOutcome`、`TokenSet`、`RepositoryPage`、`GitCredential`。
- `AccountProvider`、`RepositoryProvider`、`GitCredentialProvider` Trait 与 `ProviderRegistry`。
- `GitHubProvider`、`GitHubGitCredentialProvider`，复用现有 `GitHubClient`。
- `AccountService`、`CredentialService`、`RepositoryService`；`CloudService` 保留为兼容 Facade。
- 旧账户状态迁移测试、单条坏记录容错测试、Provider 注册与未注册错误测试。

### Changed

- `CloudService` 内部委托给 Registry 与三个服务；Tauri 命令、参数与 DTO 不变。
- `poll_login` 通过 Provider Trait 执行，登录会话仍由 `AccountService` 持有。
- 绑定时的远端写权限探测改用 Provider 的 Git 凭据，不再硬编码 `x-access-token`。
- `accounts.json` 逐条解析；旧 `needsreauth` 自动归一化为 `needs_reauth`。

### Fixed

- 历史值 `status: "needsreauth"` 读取失败的问题；读取兼容、保存统一 `snake_case`。
- 单条账户记录损坏会清空整个账号列表的问题；现在只跳过损坏记录。
- 迁移前保留 `accounts.json.pre-m5.2-c1.bak`，每次保存保留 `accounts.json.bak`。

### Security

- 迁移不读取、不删除、不重写 Windows Credential Manager 中的 Token。
- 未知 Provider 返回 `CLOUD_UNSUPPORTED`，不伪造登录成功。
- `SecretString` 继续覆盖 device code、Access/Refresh Token 与 Git 凭据；Token 不进入前端/JSON/日志。
- Gitee `gitee:default` PAT 与 `config.json` 保持不变，未强制迁移。

### Tests

- `cargo test`：130/130 通过。
- `cargo fmt --all`、`cargo clippy --all-targets -- -D warnings`：通过。
- `npm run typecheck`、`npm run lint`、`npm run test`：通过（63/63）。
- `npm run test:e2e`：M1 10、M2 19、M3 48、M5 22、M4 24，合计 123/123。
- Mock GitHub E2E：13/13。
- 真实 GitHub 回归：账号、仓库列表、绑定摘要、Fetch/预览、Push、同步后复预览、Token 不落 JSON/日志，9/9。
- `npm run tauri build`：通过；NSIS 5.13 MiB。

### Documentation

- 新增 `docs/M5_2_C1_REPORT.md`、`docs/M5_2_PROVIDER_MIGRATION_RESULT.md`。
- 更新 `docs/M5_2_PROVIDER_ARCHITECTURE.md`、`docs/M5_2_ACCOUNT_DATA_MODEL.md`、`docs/IPC_CONTRACT.md`、`docs/ARCHITECTURE.md`。

### Not implemented

- Gitee OAuth / Broker / Gitee Provider（仍待 M5.2-C）。
- 真实 Device Flow、真实 Token 刷新、真实 Clone 本轮未重跑（NOT_TESTED）。
- 程序化撤销 GitHub 授权。

## [M5.2-B] - 2026-11-21

### Added

- GitHub App Device Flow 登录：授权码、复制、打开 GitHub、倒计时、取消。
- 多 GitHub 账号：UUID、重复登录更新、账号状态、Token 过期、绑定数量、退出保护。
- GitHub App 安装检测：`/user/installations`、安装仓库与用户仓库合并。
- GitHub 仓库列表：搜索、私有/只读、默认分支、更新时间、分页。
- 软件内创建个人/组织私有仓库。
- 工作区绑定：`cloud/bindings/<workspace-hash>.json`、权限/分支/远端检查、`origin` 设置、解绑。
- 云端账户页面 `/cloud` 与侧栏入口；同步中心显示云端账号/仓库/凭据模式。
- Token 自动刷新与轮换；Windows Credential Manager `QuickNote.Cloud`。
- 错误码：`CLOUD_PROVIDER_NOT_CONFIGURED`、`CLOUD_AUTH_REQUIRED`、`CLOUD_AUTH_STATE_MISMATCH`、`CLOUD_REPO_PERMISSION_DENIED`、`CLOUD_REPO_CREATE_FAILED`、`CLOUD_RATE_LIMITED`、`CLOUD_NETWORK_ERROR`、`CLOUD_UNSUPPORTED`、`CLOUD_ACCOUNT_HAS_BINDINGS`。
- `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_SLUG` 配置读取（公开 Client ID，无 Secret/Private Key）。
- Mock GitHub E2E 13 项；Rust 云端测试 12 项；截图 7 张。

### Changed

- `sync_preview` / `sync_execute` 从 `CloudService::resolve_sync_context` 获取 `GitAuth`；M5 同步算法不变。
- `sync_get_status` 增加云端 Provider、账号、仓库与绑定模式字段。
- 同步中心“仓库名称/地址/分支/凭据”优先使用云端绑定。
- M5 Gitee PAT 保留，无绑定时行为不变。

### Security

- Client Secret、Private Key、Installation Token 不进入 EXE；Device Flow 不需要。
- Access/Refresh Token 只存 Credential Manager；JSON 只存引用与过期时间。
- 测试断言 `accounts.json` 与日志不含 Token。
- Refresh 先写 Refresh 再写 Access；网络失败保留旧凭据；`invalid_grant` 标记重新授权。
- 有绑定时禁止删除账号。

### Fixed

- 同步引擎远端 URL 校验原先只允许 Gitee，导致 GitHub 绑定后无法预览/同步；新增 `validate_sync_remote_url` 支持 Gitee/GitHub HTTPS，`preview`、`execute`、`remote_info` 使用。
- `AccountStatus` 序列化由 `needsreauth` 修正为 `needs_reauth`，与前端和设计一致。
- Vault 写入失败时标记 `needs_reauth`，不再继续使用未安全保存的 Token。

### Tests

- `cargo test`：126 项通过（108 + 12 云端 + 1 项 GitHub 远端校验 + 5 项 Token 生命周期）。
- `npm run test:e2e:m5.2b`：13/13 通过（Mock GitHub + 本地 bare remote）。
- `npm run test:e2e`：M1 10、M2 19、M3 48、M5 22、M4 24，合计 123/123。
- 真实 GitHub（M5.2-B.1）：Device Flow、用户资料、安装检测、仓库列表、个人私有仓库创建、Git Clone/Fetch/Push、Token 刷新与 App 内同步通过；自然过期/撤销/多账号/组织仓库/只读仓库待验证。
- 发布版 M5 E2E：22/22。

### Documentation

- 新增 `docs/M5_2_B2_REPORT.md`、`docs/M5_2_PROVIDER_MIGRATION_PLAN.md`。
- 修正 M5.2-B 报告旧结论，更新真实/Mock 分栏与测试数字。

### Not implemented

- Gitee OAuth / Broker（M5.2-C）。
- Provider Trait 抽象与 Registry（M5.2-C 前置）。
- 真实 GitHub 授权、真实 Git HTTPS、真实 Token 刷新与权限不足验证。
- 程序化撤销 GitHub 授权（需要 Client Secret）。
- 从 GitHub 克隆到新目录的云端克隆 UI。
- GitHub 组织仓库真实创建验证。

## [M5] - 2026-11-20

### Added

- Gitee 私有仓库配置：仓库 URL、用户名、Token、默认分支、设备名称。
- Token 安全存储：Windows Credential Manager（`QuickNote.Gitee` / `gitee:default`），支持更新与删除，前端不读取明文。
- 连接测试：读取远端默认分支、分支列表与空仓库状态。
- 首次连接：克隆到空目录；已有笔记库初始化 Git；空远端推送初始提交；非空且无共同历史时阻止覆盖。
- 同步中心：仓库信息、连接状态、设备、最近同步、本地/远端/冲突数量、预览、执行、取消、历史。
- 双向同步：本地新增/修改/删除/重命名、远端新增/修改/删除、不同文件双向合并、普通 Push。
- 同步预览：删除单独显示；二进制标记；冲突路径；被跳过的敏感/本地文件。
- 冲突中心：本地/远端/基础版本、手动合并编辑区、保留本地、保留远端、另存为两个文件；所有操作二次确认。
- 同步历史：时间、设备、结果、新增/修改/删除/拉取/推送数量，最多 50 条，不含正文。
- 同步前保存：主窗口与快速窗口 flush 成功后才预览/执行。
- 托盘“同步中心”入口与主窗口同步入口。
- 错误码 `SYNC_NOT_CONFIGURED`。
- M5 E2E 22 项与临时 bare remote Rust 集成测试。

### Changed

- `git_configure_remote`、`git_test_remote`、`sync_preview`、`sync_execute`、`sync_cancel` 从占位实现变为正式实现。
- 同步仅远端领先使用 `merge --ff-only`；双方分叉普通 merge，避免无意义合并提交。
- `.gitignore` 在首次初始化时补充本地数据/敏感文件规则（不覆盖已有文件）。
- 状态栏里程碑更新为 M5；设置页新增同步中心入口。

### Fixed

- 发布版（Windows GUI 子系统、无控制台）Git for Windows 偶发 `0xC000013A`（`STATUS_CONTROL_C_EXIT`）导致同步随机失败；所有 Git 子进程改用 `CREATE_NO_WINDOW` 创建标志。

### Not implemented

- SSH 远端（第一版只支持 HTTPS）。
- 真实 Gitee 仓库、真实 Token、网络中断与权限不足的人工验收。
- Git LFS、大仓库性能优化。
- 文件系统 watcher（保留 3 秒轮询）。
- 逐行 diff / 三方合并可视化。

### Tests

- `npm run test`：63 个前端测试通过。
- `cargo test`：105 个 Rust 测试通过（含临时 bare remote 同步集成测试）。
- `npm run test:e2e:m5`：22/22 通过。
- `npm run test:e2e`：M1 10/10、M2 19/19、M3 48/48、M5 22/22、M4 24/24，合计 123/123。
- 发布版 EXE：M5 E2E 22/22 通过（CDP 9227、`tauri.localhost`）。

## [M4] - 2026-11-20

### Added

- 独立快速记录窗口 `quick-capture`：CodeMirror 6 行内渲染、表格、代码块、图片粘贴、自动保存、保存并继续、保存并关闭、打开主窗口。
- 全局快捷键 `Ctrl+Shift+N`：启动注册、用户修改、注销旧键、冲突提示、连续触发复用同一窗口；窗口隐藏到托盘后仍有效。
- 系统托盘：打开 QuickNote、快速记录、同步占位（M5）、退出 QuickNote；左键单击显示主窗口。
- 主窗口关闭按钮隐藏到托盘；设置页新增快捷键设置与“退出 QuickNote”。
- 退出协调：向主窗口与快速窗口发送 flush 请求，全部成功才退出；失败或 8 秒超时取消退出并提示。
- 快速窗口创建/保存后通知主窗口刷新笔记列表；主窗口支持 `Ctrl+N` 新建。
- 错误码 `SHORTCUT_CONFLICT`；`AppConfig.quickCaptureShortcut` 与 `ShortcutStatus` DTO。
- `useEditorAssets` 共用图片粘贴/拖放/链接打开逻辑，主窗口与快速窗口行为一致。
- 快速记录文件名为 `快速记录 YYYY-MM-DD HH-mm-ss.md`，默认 `Inbox`，同名自动追加序号。
- M4 E2E 24 项：窗口复用、真实 OS 快捷键、快捷键冲突、自动保存、图片粘贴、表格关闭提交、保存失败阻止关闭、右上角关闭提交、隐藏到托盘、双窗口并行编辑、同文件 revision 冲突、SVG CSP、200% 缩放、退出阻塞与成功退出。

### Changed

- `system_show_quick_window`、`system_register_shortcut`、`system_unregister_shortcut` 从占位实现变为正式实现。
- `system_quit` 改为退出协调入口，不再直接 `app.exit(0)`。
- 主窗口关闭按钮不再直接关闭应用，而是保存后隐藏到托盘。
- 数据模型文档与实际文件名规则统一：标题作为文件名，快速记录使用时间戳标题。
- 图片相对路径规则统一为“相对当前笔记目录”，由 `qnasset` 在 Rust 侧安全解析。

### Not implemented

- Gitee 双向同步（M5）。
- 文件系统 watcher（保留 3 秒轮询；M4 未影响保存稳定性）。
- 托盘菜单真实点击的自动化；已通过托盘命令链路、全屏截图与人工操作验证。
- 物理中文输入法人工验收仍待用户完成（M4 已用 CDP composition + 真实窗口回归）。
- 表格单块源码切换、行列拖动、单元格多选。

### Tests

- `npm run test`：63 个前端测试通过。
- `cargo test`：75 个 Rust 测试通过。
- `npm run test:e2e`：M1 10/10、M2 19/19、M3 48/48、M4 24/24，合计 101/101。
- 发布版 EXE：M4 E2E 24/24；NSIS 安装包 3.61 MiB。

## [M3] - 2026-11-20

### Added

- Typora 式行内渲染：标题、粗体、斜体、删除线、行内代码、引用、链接、图片、表格、代码块。
- 标记隐藏与恢复：光标进入标题/强调/链接/引用/图片时显示 Markdown 标记或源码。
- 表格 Inline Widget：默认隐藏源码、单元格直接编辑、Tab/Shift+Tab、末格 Tab 新增行、增删行列、列对齐、撤销/重做、长表格分页。
- 图片 Widget：即时渲染、尺寸、失败提示、点击进入源码。
- 图片安全协议 `qnasset`：允许工作区内 `../assets`，拒绝绝对路径、协议 URL、越界路径与越界符号链接。
- 剪贴板图片：`Ctrl+V`、工具栏“粘贴图片”；图片保存为 PNG 到 `assets/images/`。
- 文件拖放：Tauri DragDrop → 导入 → 插入相对路径。
- 代码块：语言标识、语法高亮、复制代码、围栏隐藏、块内编辑、离线语言资源。
- 链接：普通点击编辑、Ctrl+点击打开、悬停 URL、右键打开/复制/编辑。
- 链接安全：仅允许 http/https/mailto，前后端双重校验。
- 行内/源码模式切换（Compartment，不改文档与撤销历史）。
- 恢复中心：展示、恢复、删除恢复草稿。
- 窗口关闭前提交当前表格单元格输入。
- M3 E2E 48 项、M3 单元测试、发布版 EXE 全量 E2E 验证。

### Changed

- 正式编辑器默认行内渲染，CodeMirror 6 生产 chunk 拆分为编辑器主包 + 按需语言包。
- 图片附件统一保存到工作区 `assets/images/`。
- 新增 `@codemirror/language-data`、`arboard`、`image`、`percent-encoding`、`url`、`open` 依赖。
- 状态栏里程碑更新为 M3。

### Not implemented

- 快速记录窗口与全局快捷键（M4）。
- Gitee 双向同步（M5）。
- 文件系统 watcher（保留 3 秒轮询）。
- 物理中文输入法人工验收、真实 OS 拖拽手势人工验收。
- 表格单块源码切换、行列拖动、单元格多选。
- 引用式链接打开、图片 alt/title 弹窗编辑。

### Tests

- `npm run test`：59 个前端测试通过。
- `cargo test`：66 个 Rust 测试通过。
- `npm run test:e2e`：M1 10/10、M2 19/19、M3 48/48。
- 发布版 EXE：M3 E2E 48/48。
- `npm run tauri build`：NSIS 安装包 3.48 MiB。

## [M2] - 2026-11-20

### Added

- 工作区只读预览：选择目录后展示文件夹数、Markdown 数、其他文件数与样例，确认后才切换。
- 文件夹树：层级展开/收起、文件夹筛选、全部笔记/最近编辑/置顶/回收站视图。
- 笔记新建、读取、编辑、重命名、移动到文件夹、删除到回收站、从回收站恢复。
- 600ms 防抖自动保存、`Ctrl+S` 立即保存、底部保存状态。
- 串行保存队列、SHA-256 revision 校验、Rust 工作区/文件写锁、原子写入。
- 外部修改 3 秒轮询；冲突时暂停自动保存，提供“载入磁盘版本”与“另存为副本”。
- 恢复草稿：编辑后约 1 秒写入 AppData，打开笔记时提示恢复或丢弃；保存成功自动清理。
- 窗口关闭前自动保存；保存失败阻止关闭并提示。
- 回收站：复制并校验 SHA-256 后删除原件；同名恢复自动使用 `-restored` 后缀。
- 置顶与最近编辑元数据，保存在 AppData，不写入笔记仓库。
- 标题与正文中文全文搜索、文件夹筛选、结果高亮、增量索引、损坏自动重建、手动重建入口。
- 工作区预览、新建、重命名、移动、删除确认对话框与右键菜单。
- M2 E2E 测试（19 项）与前端保存队列/会话测试（11 项）。

### Changed

- `workspace_select_root` 改为返回只读预览，确认后由 `workspace_set_root` 切换。
- `NoteSummary` 增加 `pinned` 与 `lastOpenedAt`；`SearchHit` 增加 `modifiedAt` 与 `matchInTitle`。
- CodeMirror 6 从只读预览开放为正式 Markdown 源码编辑。
- M1 的未实现命令测试改用 `sync_execute`（Gitee 同步仍在 M5）。
- 新建笔记使用标题作为文件名，同名自动追加序号。

### Not implemented

- 完整 Typora 式行内渲染、表格/图片/代码块 Widget（M3）。
- 快速记录窗口与全局快捷键（M4）。
- Gitee 双向同步（M5）。
- 文件夹新建/删除/重命名、拖放移动、实时文件监听、独立恢复中心。

### Tests

- `npm run test`：19 个前端测试通过。
- `cargo test`：55 个 Rust 测试通过。
- `npm run test:ipc`：10/10。
- `npm run test:e2e:m2`：19/19。
- `npm run tauri build`：NSIS 安装包生成。

## [0.1.0] - 2026-11-20

### Added

- 建立 QuickNote 正式工程：Tauri 2 + Vue 3 + TypeScript strict + Vite + Rust。
- 建立前端分层：`app`、`features`、`services`、`stores`、`types`、`styles`。
- 建立 Rust 分层：`commands`、`domain`、`services`、`filesystem`、`git`、`security`、`windows`。
- 统一错误 DTO 与错误码（`WORKSPACE_NOT_CONFIGURED`、`PATH_OUTSIDE_WORKSPACE`、`NOT_IMPLEMENTED` 等）。
- 统一前端 IPC 封装 `invokeCommand` 与错误归一化 `normalizeApiError`。
- 文件日志与敏感信息脱敏；日志位于应用配置目录，不写入笔记仓库。
- 原子写入工具（临时文件 + flush/sync + 原子替换）。
- 工作区路径规范化、Windows 保留名检查与路径穿越防护。
- Windows 凭据管理器封装接口（`CredentialStore` + `WindowsCredentialStore`）。
- Git CLI 安全调用封装：参数数组、固定工作目录、超时、输出限长、交互提示禁用、错误分类。
- 仓库级 Git 互斥锁基础实现。
- CodeMirror 6 正式依赖与 Editor Adapter；撤销历史默认深度 100；源码为唯一数据源。
- 主窗口 UI 骨架：顶部工具栏、左侧导航、笔记列表、只读编辑器、底部状态栏、亮/暗主题基础结构。
- 设置页：主题、工作区状态、前后端诊断。
- 编辑器挂载试验页：可编辑的临时缓冲区与撤销/重做。
- 测试体系：Vitest 单元测试、Rust 单元测试、CDP 前后端通信冒烟测试。
- ESLint、Prettier、rustfmt、Clippy、TypeScript strict 配置。
- 单实例插件，降低多 WebView2 实例争用用户数据目录的风险。

### Not implemented

- 笔记新建、保存、自动保存、重命名、移动、回收站（M2）。
- 标题/正文搜索（M2）。
- 完整 Typora 式行内渲染、表格/图片/代码块 Widget（M3）。
- 快速记录窗口与全局快捷键（M4）。
- Gitee 双向同步（M5）。

以上命令已建立接口契约，调用时返回明确的 `NOT_IMPLEMENTED`，不伪装成功。

### Preserved

- `spike/` 下 Phase 0 / 0.5 / 0.6 技术验证工程与证据未删除、未覆盖。
- `docs/TECH_SPIKE_REPORT.md`、`docs/TECH_SPIKE_PHASE_05_REPORT.md`、`docs/TECH_SPIKE_PHASE_06_REPORT.md` 未修改。
