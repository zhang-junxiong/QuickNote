# QuickNote Windows 快捷键

## 编辑文档

在「设置 → 编辑器 → 格式快捷键」点击当前键位，再按想使用的组合键。支持加粗、斜体、下划线、删除线、行内代码、清除格式、链接和表格。按 `Esc` 取消录制，也可恢复默认。正文、表格和独立 Markdown 窗口使用同一份设置，右键菜单显示当前键位。组合键和其他应用内命令或全局快记冲突时会提示。下表列出默认键位。 [Typora 快捷键参考](https://docs.typora.io/guide/shortcut-keys)

| 快捷键 | 操作 |
| --- | --- |
| Ctrl+B / Ctrl+I | 粗体 / 斜体 |
| Ctrl+U | 切换下划线 |
| Ctrl+\ | 清除正文或表格单元格的行内文字样式 |
| Alt+Shift+5 | 删除线 |
| Ctrl+K | 在行内正文和表格选择章节或输入链接地址。主窗口也可选择工作区笔记。源码模式插入 Markdown 链接模板 |
| Ctrl+Shift+I | 在正文选择一张或多张本地图片 |
| Ctrl+点击 | 打开网址、跳到章节，或打开工作区内的笔记、附件相对链接 |
| Alt+Enter | 打开光标或选区所在的正文链接。选区需完整位于同一个链接内 |
| Alt+← / Alt+→ | 返回上一个阅读位置 / 前往下一个阅读位置 |
| Ctrl+Alt+\ | 打开或关闭对照阅读 |
| Alt+↑ / Alt+↓ | 行内模式上移／下移整个段落、内容块或同层列表项。源码模式按行移动 |
| Ctrl+0 / Ctrl+1 至 Ctrl+6 | 普通段落 / 一级至六级标题 |
| Ctrl+= / Ctrl+- | 提高 / 降低标题级别，在普通段落与 H1 至 H6 之间调整 |
| Ctrl+Shift+[ / Ctrl+Shift+] | 有序列表 / 无序列表 |
| Ctrl+Shift+X | 将当前段落、列表项或选中的多行转换为任务列表 |
| Ctrl+[ / Ctrl+] | 增加缩进 / 减少缩进 |
| Ctrl+L | 选择当前行 |
| Ctrl+E | 选择当前行内样式，再按可扩大到外层样式 |
| Ctrl+Alt+P | 选中当前段落、列表项及子项、代码块或整张表格 |
| Ctrl+Alt+Shift+E | 删除所在行内样式的文字与 Markdown 标记 |
| Ctrl+Alt+Shift+L | 删除当前句子。代码、公式和源码模式中删除当前行，表格中删除当前数据行 |
| Ctrl+Alt+Shift+P | 删除当前内容块，包含列表子项或整张表格 |
| Ctrl+Shift+Enter | 在当前内容块之后继续写正文，适用于行内模式 |
| Ctrl+D / Ctrl+Shift+D | 选中光标处的词 / 删除光标处的词或已选文字 |
| Ctrl+J | 滚回当前光标或选区，保留选中的文字 |
| Ctrl+T | 正文中插入表格，单元格中调整当前表格尺寸。也可用编辑区工具栏或右键菜单 |
| Ctrl+Shift+M | 插入公式块并选中公式示例，直接输入即可替换 |
| Shift+F10 / 菜单键 | 打开文档编辑菜单 |
| F1 | 打开编辑使用说明 |
| Ctrl+Shift+Q | 切换引用，若同键已设为系统全局快记则由快记先接收 |
| Ctrl+Shift+反引号 / Ctrl+Shift+K | 行内代码 / 代码块 |
| Ctrl+F / Ctrl+H | 查找正文 / 替换正文 |
| F3 / Shift+F3 | 下一个匹配 / 上一个匹配（查找框内也可按 Enter / Shift+Enter） |
| Esc | 关闭正文查找 |
| Ctrl+Z / Ctrl+Y | 撤销 / 重做 |
| Ctrl+/ | 在文档编辑区切换行内和源码 |
| Ctrl+C | 行内模式复制可见文字和富文本，源码模式复制原始 Markdown |
| Ctrl+Shift+C / Ctrl+Shift+V | 复制原始 Markdown / 粘贴纯文本 |
| Enter / Shift+Enter | 行内模式的普通段落中，新建段落 / 段内换行 |

在行内模式按 `Ctrl+F`，点「选项 → 可见文字」，即可查找带不同格式的词句。例如搜索 `跨格式文本` 能找到 `跨**格式**文本`。链接按显示文字查找。`F3` 和 `Shift+F3` 在结果间跳转。查找选项默认沿用源码查询，正则表达式也按源码匹配。 [Typora 文档查找参考](https://docs.typora.io/guide/search#find-and-replace)

用 `Ctrl+H` 在「可见文字」中替换，可保留匹配范围外的加粗、斜体和链接地址。若匹配跨过格式标记或触及受保护内容，「全部替换」会停在原文并提示原因。

编辑和保存已有 Markdown 文件时，QuickNote 保留原有的 LF、CRLF 或 CR 换行符。新插入的换行采用打开文件时的第一种换行格式，新建文件默认用 LF。行内与源码模式使用相同的保存规则。 [Typora 换行符参考](https://docs.typora.io/guide/line-breaks#line-endings)

在表格单元格里用 `Ctrl+/` 切到源码，会定位到该单元格的 Markdown 和对应选区。切回行内时，光标在表格内会回到对应单元格和分页，表格中的输入仍可撤销。 [Typora 源码模式参考](https://support.typora.io/What%27s-New-1.13/)

在正文按 F1 或右键选择「使用说明」，可查看当前编辑场景的帮助。可按分类浏览，也可搜索「粘贴为表格」或 `Ctrl+T` 等操作和快捷键。按 Esc 关闭并返回编辑位置。

在行内模式的新空白段落输入 `/`，可就近打开插入菜单。继续输入 `表格`、`table`、`图片`、`代码` 或 `h2` 筛选。用 `↑`、`↓` 和 `Enter` 选择，也可直接点击。表格继续使用尺寸选择器，链接和图片沿用各自的选择窗口。菜单打开时按 `Esc` 会保留已经输入的 `/` 和文字。 [Typora 斜杠命令参考](https://docs.typora.io/guide/slash-commands)

正文右键或按 `Ctrl+Shift+P` 选择「插入片段…」，可预览并插入内置或本地片段。也可在行内空白段落输入 `/待办`、`/行动项`、`/问题记录` 直接插入。插入时替换当前选区，`Ctrl+Z` 可撤销插入。

点「打开片段文件夹」可添加 UTF-8 编码的 `.md` 或 `.markdown`，放好后点「刷新片段」。`{{title}}` 填入当前文件标题，`{{date}}`、`{{time}}` 填入本地日期和时间，`{{selection}}` 填入原选区的 Markdown。`{{1:事项}}` 和 `{{2:负责人}}` 是按编号填写的占位项。同号占位项用文字或空格隔开，填写时会一起选中。按 `Tab` 和 `Shift+Tab` 切换，最终到达 `{{cursor}}` 或片段末尾。`Esc` 结束填写。要保留字面占位符，在它前面加反斜杠。 [Typora 片段参考](https://docs.typora.io/guide/templates-and-snippets)

从资源管理器直接打开 Markdown 后，独立窗口的编辑工具栏可插入表格和链接，也可打开「编辑命令」和「使用说明」。点「插入表格」时，光标在普通正文会创建表格，在单元格中会调整当前表格尺寸。

列表命令可处理当前行或选中的多行。对同一类型再按一次可移除列表标记。取消编号后，新段落可以先输入文字，再按 `Ctrl+1` 至 `Ctrl+6` 设为标题。列表中按 Enter 继续同层，在最外层的空列表项再按 Enter 可退出到正文。按 Tab 将当前项缩进到上一项下，按 Shift+Tab 返回上一级。Ctrl+[ 和 Ctrl+] 也可在列表中调整层级。

在普通正文或标题按 `Ctrl+1` 至 `Ctrl+6` 可直接设置标题级别，`Ctrl+0` 恢复正文。可以一次选多行，代码围栏和 YAML 文档头保留原文。若原段落写着 `发布 #`，转为标题后末尾的 `#` 仍然可见。用 `===` 或 `---` 标记的单行标题也可直接转换。多行下划线式标题可在一级、二级和正文之间切换；更高等级需要先将标题文字合并到一行。

在行内模式中，右键选择「上移当前内容」或「下移当前内容」，也可按 `Alt+↑` 或 `Alt+↓`。段落的所有行、代码围栏和列表项的子内容一起移动，保留选区。到达同层首尾，或选区跨层时，移动会停止。用 `Ctrl+Z` 一次撤销。 [Typora 移动段落参考](https://support.typora.io/What%27s-New-1.11/#move-row-up--down)

在行内模式把鼠标停在段落、代码块或列表项上，拖动左侧把手可移到其他同级内容块前后。拖到编辑区上下边缘时，正文会自动滚动。出现插入线后松开鼠标即可移动，按 `Esc` 可取消。列表项连同子项一起移动，有序列表保留当前层的编号顺序。按 `Ctrl+Z` 可一次撤销。 [Typora 内容块移动参考](https://docs.typora.io/guide/editing#moving-blocks)

在行内正文按 `Ctrl+Alt+P`，或从右键和编辑命令面板选「选择内容块」。选择包括段落里的所有行、列表项的子项和代码围栏。引用按整个引用块处理，标题只选择该标题本身。用「删除内容块」删除，`Ctrl+Z` 可一次恢复。选区跨越不同层级，或删除会改变相邻 Markdown 结构时，命令会停止。表格内对应的菜单是「选择整张表格」和「删除整张表格」，会处理所有页。 [Typora 结构化选择与删除参考](https://docs.typora.io/guide/editing#selecting)

在行内模式用 `Ctrl+E` 选中样式文字，或用 `Ctrl+Alt+Shift+E` 删除所在样式及其标记。`Ctrl+Alt+Shift+L` 按所在位置删除句子或行，在表格里删除当前数据行，表头保留。用 `Ctrl+Alt+Shift+P` 删除整个内容块或表格。可通过右键和命令面板执行相同操作，每次删除可用 `Ctrl+Z` 恢复。 [Typora 删除范围参考](https://support.typora.io/Delete-Range/)

行内正文的右键菜单和命令面板提供「在前方插入段落」与「在后方插入段落」。在列表或引用内执行时，光标落在整个列表或引用外。标题按当前标题的范围处理。命令优先使用现有的独立空行，新增的空行可一次撤销。 [Typora 段落操作参考](https://docs.typora.io/guide/editing#headings-and-paragraphs)

在普通段落或列表项按 `Ctrl+Shift+X`，也可从右键菜单或命令面板选「任务列表」。支持一次转换多行，保留编号、缩进和选区内已有任务的状态。选中的条目全是任务时，再执行会移除复选框并保留列表。 [Typora 2.0 快捷键参考](https://docs.typora.io/guide/shortcut-keys#paragraph)

有序任务按 `Enter` 会在同一层续编号和空复选框。空任务按 `Enter` 退出当前层，嵌套时回到上一级。一次 `Ctrl+Z` 可撤销换行和由此产生的重编号。

选中多项后，在右键菜单或 `Ctrl+Shift+P` 命令面板选择「切换任务完成状态」。有未完成任务时勾选这些任务。选中的任务都已完成时，取消这些勾选。 [Typora 任务状态参考](https://support.typora.io/Task-List/#quickly-changing-task-status)

行内模式可直接勾选任务列表，勾选状态会写回 Markdown。用 `Ctrl+C` 复制任务列表，再用 `Ctrl+V` 粘到行内正文，完成状态和嵌套会保留。从网页粘贴列表项开头的复选框，也会转换为可勾选的任务。用 `Ctrl+Shift+V` 粘贴纯文本时保留剪贴板里的可见文字。粘贴富文本也可保留标题、粗体、斜体、普通列表和表格。

「设置 → 编辑器」可独立开启括号和引号配对、Markdown 标记配对。开启后，在正文输入左括号或引号可补齐另一侧，选中文字时可用符号包裹选区。Markdown 标记配对只在行内模式生效，例如选中文字后按 `=` 可高亮，按 `~` 可加删除线。 [Typora 自动配对参考](https://support.typora.io/Auto-Pair/)

行内正文的右键菜单和 `Ctrl+Shift+P` 命令面板提供两项中文排版操作。「添加中英文空格」可将 `用QuickNote写第2篇` 调整为 `用 QuickNote 写第 2 篇`。「转换中文直角引号」可将成对的 “” 和 ‘’ 转为「」和『』。可选中正文，也可把光标放在当前正文段落。操作保留标题、链接、代码、公式、表格和文档头，`Ctrl+Z` 可一次撤销。 [Typora 中文排版参考](https://docs.typora.io/guide/editing#chinese-typography)

在「设置 → 编辑器 → 中文输入」可独立开启「输入时添加中英文空格」和「输入时转换直角引号」。两项默认关闭，开启后只处理行内正文的新输入。中英文和数字相邻时会补一个空格，弯引号闭合时转换为「」或『』。现有段落可用右键菜单排版。 [Typora 中文输入参考](https://docs.typora.io/guide/editing#chinese-typography)

| 表格内快捷键 | 操作 |
| --- | --- |
| Ctrl+T | 调整当前表格的列数和数据行数 |
| Ctrl+K | 在主窗口的单元格中插入或编辑链接 |
| Alt+Enter | 编辑单元格时打开光标或完整选区所在的链接 |
| Alt+↑ / Alt+↓ | 移动当前数据行，表头留在顶部 |
| Tab / Shift+Tab | 移到下一格 / 上一格，支持跨页，末格按 Tab 新增一行 |
| Shift+Enter | 在同一单元格内换行 |
| Ctrl+Enter | 在当前行下方插入一行 |
| Ctrl+Shift+Enter | 在整张表格后继续写正文 |
| Ctrl+L / Ctrl+E | 选中当前行 / 选中当前单元格文字 |
| Shift+点击另一格 / Alt+Shift+方向键 | 选中或扩展矩形区域，支持跨页 |
| Ctrl+Shift+Backspace | 删除当前数据行 |
| Ctrl+C / Ctrl+X | 复制 / 剪切所选文字、整行、整列或多格区域 |
| Ctrl+Shift+C | 复制所选内容的 Markdown。单格内没有选区时复制整格 |
| Delete | 删除明确选中的整行或整列，或清空普通多格选区 |
| Backspace / Esc | 清空所选多格区域 / 退出多格选取 |
| Ctrl+V / Ctrl+Shift+V | 从当前单元格开始按行列粘贴 / 将文本粘在当前单元格内 |
| Ctrl+D / Ctrl+Shift+D | 选中格内词语 / 删除格内词语或已选文字 |
| Ctrl+J | 滚回当前单元格 |
| Ctrl+F / Ctrl+H | 查找 / 替换，单元格选中的文字作关键词 |
| Ctrl+Home / Ctrl+End | 跳到当前文档开头 / 结尾 |

从表格查找或跳到文档首尾时，QuickNote 会先提交单元格里的输入。选中文字后查找或替换会按字面匹配，并定位到所选匹配项。包含管道符时使用对应的 Markdown 写法。没有选中文字时沿用上次查询。 [Typora 文档快捷键](https://support.typora.io/Shortcut-Keys/#edit)

替换会保留未匹配的 Markdown，包括行内代码里原有的反斜线。

行内模式可以在独立一行输入 `| 名称 | 备注 |` 后按 Enter 开始编辑表格。右键单元格可增删行列、复制。表格工具栏可调整尺寸或复制包括其他分页在内的整表。缩小尺寸时，如果会删掉已有文字，需要在对话框内确认。

在同一单元格按 `Shift+Enter` 或粘贴多行文字，可在该格内分行。Markdown 源码用 `<br>` 保存格内换行，每条表格数据仍占一行。 [Typora 换行快捷键](https://support.typora.io/Shortcut-Keys/#edit)

右键单元格选「在表格前插入段落」或「在表格后插入段落」，可提交格内输入并把光标移到表格外。已有合适空行时直接使用。新增空段可单独撤销，保留已提交的单元格输入。 [Typora 段落操作参考](https://docs.typora.io/guide/editing#headings-and-paragraphs)

增删数据行或只调整数据行数时，会保留已有行的原始 Markdown 写法。插入或删除列时，会尽量保留其余文字和分隔样式。 [Typora 表格行列操作参考](https://support.typora.io/Table-Editing/#add-row-in-table)

右键单元格选择「整理表格源码」，可对齐整张表格的 Markdown 列分隔符，保留单元格内容、对齐和分行。在源码模式可看到整理结果。用 `Ctrl+Z` 撤销本次整理。 [Typora 表格源码整理参考](https://docs.typora.io/guide/tables#tidying-the-source)

把光标放在正文，再点工具栏「插入表格」，可创建新表格。光标在行内表格单元格时，同一按钮调整当前表格的尺寸。尺寸网格可选列数和数据行数，顶部单独显示表头，也支持方向键和 Enter。需要更大尺寸时可直接输入数字。取消调整会返回原单元格。 [Typora 表格编辑参考](https://support.typora.io/Table-Editing/#resize-table)

从 Excel 或网页复制矩形数据后，把光标放在行内模式的正文空行，按 `Ctrl+V` 可直接建表。第一行用作表头，光标进入第一格数据。只有一行的制表符数据也可通过右键「粘贴为表格」建表。用 `Ctrl+Shift+V` 可以把数据作为普通文字插入。 [Typora 粘贴操作参考](https://support.typora.io/Copy-and-Paste/)

复制 QuickNote 表格或网页里的富文本表格，再粘贴成新表格时，左对齐、居中和右对齐会随列保留。同一列的单元格明确设置了不同对齐时，新表格使用默认对齐。粘贴到现有表格时，单元格内容进入目标位置，目标列保留原对齐方式。

先点起始单元格，再按住 Shift 点击另一角，就能选中两角之间的单元格。终点在另一页时，先用表格下方的翻页按钮找到它，再按住 Shift 点击。用 `Alt+Shift+↑` 或 `Alt+Shift+↓` 扩展到相邻页时，编辑器会跟随选区翻页。复制、剪切和清空使用整个选区。剪切或清空保留表格结构，且可一次撤销。右键选区也可以复制或清空。

选区横跨多列时，点表格工具栏的「左」「中」「右」可以一次设置这些列的对齐方式，`Ctrl+Z` 可撤销。 [Typora 多列对齐参考](https://support.typora.io/What%27s-New-1.4/)

选中整行或多格时，用 `Ctrl+Shift+C` 复制带原表头和列对齐的 Markdown 表格。右键「复制整张表格为 Markdown」包含所有页。可以把结果粘贴到另一篇笔记的正文空行。普通 `Ctrl+C` 仍可用来复制到电子表格等应用。 [Typora 复制为 Markdown](https://support.typora.io/Copy-and-Paste/#copy-as-markdown)

在行内模式右键或打开 `Ctrl+Shift+P` 编辑命令面板，选「复制为 HTML 代码」，把选区的 HTML 标签以纯文本放入剪贴板。正文无选区时复制当前行，表格按当前文字、单元格或多格选区复制，也可选「复制整张表格为 HTML 代码」包含所有页。可以粘贴到 HTML 编辑器继续编写。需要把图片一并带出时，可使用 HTML 导出。 [Typora HTML 代码复制参考](https://support.typora.io/Copy-and-Paste/#copy-as-html-code)

从 Excel 或网页复制矩形区域后，点击 QuickNote 表格中的起始单元格，再按 `Ctrl+V`。有多格选区时从左上角开始填入，必要时新增行或列。粘贴范围之外的内容会保留；整次粘贴可用 `Ctrl+Z` 一次撤销。网页表格中受支持的行内格式也会保留。想把内容留在当前单元格时，使用 `Ctrl+Shift+V` 或右键「粘贴纯文本」。

网页表格里的合并单元格会按原行列展开。内容留在合并区域左上格，其余格留空。可以粘贴到现有表格，也可以在正文空行粘贴成新表格。 [Typora 表格粘贴参考](https://docs.typora.io/guide/copy-and-paste#tables)

用「复制整张表格为 Markdown」或 `Ctrl+Shift+C` 复制的 Markdown 表格，也可按 `Ctrl+V` 填入现有表格。原表头作为第一行填入，单元格格式与格内换行随内容带入，目标列继续使用原来的对齐。用 `Ctrl+Z` 可撤销本次粘贴。 [Typora 表格粘贴参考](https://docs.typora.io/guide/copy-and-paste#tables)

选中多格后，按 `Ctrl+V` 粘贴单个值，可填满整个选区，包括其他分页。可粘贴一行普通文字或复制来的单格表格内容。用 `Ctrl+Z` 撤销整次填充。 [Typora 单格填充参考](https://docs.typora.io/guide/copy-and-paste#tables)

右键「选择当前行」或「选择当前列」后按 `Ctrl+C`。也可直接用右键「复制当前行」或「复制当前列」。在目标单元格按 `Ctrl+V`，整行会插在当前数据行前，整列会插在当前列前。光标在表头时，整行插在表头下方。先明确选中同类整行或整列再粘贴，可替换它。复制的列保留列名和对齐，表格尺寸不同时按需补齐空单元格或扩展。用 `Ctrl+Z` 一次撤销。 [Typora 行列粘贴参考](https://docs.typora.io/guide/copy-and-paste#tables)

用右键或 `Ctrl+L` 选中整行，或用右键选中整列后，按 `Delete` 可删除所选行列。表头和唯一的一列受保护。矩形框选时按 `Delete` 清空所选单元格。用 `Ctrl+Z` 可恢复。 [Typora 行列操作参考](https://docs.typora.io/guide/tables#rows-and-columns)

选中整行或整列后按 `Ctrl+X` 或右键「剪切」。剪贴板收到完整行列后，原位置的行或列会移除，可用 `Ctrl+V` 粘贴到另一位置。整列保留列名和对齐。表头与唯一列受保护，剪贴板写入失败时保留原行列。用 `Ctrl+Z` 分步撤销粘贴和剪切。

拖动数据行左侧或列顶端的把手，可以重排行列。也可在单元格右键菜单中上移、下移、左移或右移，支持相邻数据行跨页移动。表头保持在顶部，列对齐随列移动，`Ctrl+Z` 可撤销。 [Typora 表格操作参考](https://support.typora.io/Table-Editing/#move-rowcolumn)

把鼠标移到数据行左侧或某列表头，可以点击边缘的 `+` 在这一行上方或这一列左侧插入。只有表头时，左上角的 `+` 会在表头下插入第一条数据行。右键单元格也可以选择上、下、左、右的插入位置。点击点状把手选中整行或整列，拖动把手可以移动。 [Typora 行列操作参考](https://docs.typora.io/guide/tables#rows-and-columns)

如果上一张表还有草稿，点击另一张表的加号或操作把手时，QuickNote 会先提交草稿，再在原本点中的表格执行操作。撤销插入或重排会保留已提交的草稿。

表格单元格可显示粗体、斜体、删除线、下划线、高亮、上下标、行内代码、公式和链接。进入格内可选中文字，再用格式快捷键或右键调整。按住 Ctrl 点击渲染出的链接，或用右键「打开链接」，可跳到章节或打开目标。

单元格正在编辑时，把光标放在链接的文字或地址内，亦可用右键「打开链接」或 `Alt+Enter`。选区需完整位于同一个链接内。跳转后 `Alt+←` 返回原单元格和选区。

在表格预览中，直接右键想修改的链接，选择「插入或编辑链接」。即使同一格里有两个链接指向同一章节，也可以单独修改点中的那个。

正文和表格支持 `==高亮==`、`H~2~O`、`x^2^`、`<u>下划线</u>`。上下标内有空格时用 `\ `，例如 `x~两个\ 词~`。右键可应用或取消这些格式，富文本复制与 HTML/PDF 导出会保留样式。 [Typora 格式参考](https://support.typora.io/Markdown-Reference/#highlight)

在正文或表格中右键选择「清除格式」或按 `Ctrl+\`。选区内的文字样式可以一次清除，标题级别、列表、表格与链接目标会保留。光标在一段带样式的文字里时，也可直接清除这一段的样式。

在行内模式把光标放在粗体、斜体、高亮、行内代码或链接文字中，右键或按 `Shift+F10` 选「选择样式范围」。也可从 `Ctrl+Shift+P` 编辑命令面板搜索。先选中最内层文字，再执行可扩大到包住它的外层样式。表格单元格内也可执行，选区只包含这段样式内的文字，Markdown 原文不改动。 [Typora 编辑操作参考](https://support.typora.io/Shortcut-Keys/#edit)

用 `[查看排查](#排查)` 跳到当前笔记的标题，用 `[查看清单](../资料/清单.md#检查项)` 打开工作区内另一篇笔记并定位。右键标题选择「复制标题链接」，可直接粘贴复制的地址。同名标题的地址按出现顺序编号。相对路径从当前笔记所在文件夹算起。路径中的空格和文件名中的 `#` 可分别写成 `%20` 和 `%23`。

在行内正文或表格里将鼠标停在链接上，可查看目标地址，并直接点「打开链接」或「复制链接地址」。打开章节后可按 `Alt+←` 返回阅读位置。 [Typora 链接工具条参考](https://docs.typora.io/guide/links#the-link-toolbar)

在「设置 → 编辑器」开启「显示标题层级编号」，可在行内标题、大纲和 `[TOC]` 里看到相同的章节编号。默认关闭。编号沿最近的上级标题排列，例如一级标题下的三级标题直接显示为 `1.1`。筛选和折叠大纲时沿用全文编号。编号只用于显示，Markdown 原文与标题链接地址保留。 [Typora 标题编号参考](https://support.typora.io/Auto-Numbering/)

正文和表格里的笔记链接也可以省略扩展名，例如 `[查看清单](../资料/清单#检查项)`。QuickNote 会在当前工作区查找 `.md` 和 `.markdown`。同一文件夹两种文件同时存在时，请写明扩展名。导出 HTML 后要继续跳转到其他文件时，请在 Markdown 链接里保留扩展名。 [Typora 本地链接](https://support.typora.io/Links/#link-to-local-files)

外部 Markdown 窗口也可用 `Ctrl+点击` 或右键「打开链接」，打开相对路径指向的 Markdown 并跳到 `#标题`。例如 `[查看清单](../资料/清单.md#检查项)`，地址末尾仅写 `#` 可回到目标文档开头。外部文档复用已打开的独立窗口及其草稿；工作区笔记会在所属工作区打开。

从工作区笔记打开指向工作区外的相对 Markdown 链接时，先核对弹窗显示的实际路径，再确认打开。其他已登记工作区的笔记会在所属工作区打开，其余 Markdown 会在独立窗口打开。在正文和表格中都可用 `Ctrl+点击`、右键「打开链接」或在链接内按 `Alt+Enter`。支持 `#章节`。打开后用 `Alt+←` 返回原笔记，再用 `Alt+→` 前进。 [Typora 本地文件链接参考](https://support.typora.io/Links/#link-to-local-files)

外部文档的行内正文和表格可点「插入链接」或按 `Ctrl+K`，从「本文章节」选择当前编辑内容里的标题，或用「输入链接」填写网站地址及相对 Markdown 路径。确认后写入常规 Markdown 链接。 [Typora 文档内链接](https://support.typora.io/Links/#internal-links)

打开尚未存在的相对笔记链接时，可以核对路径并选择「创建并打开」。QuickNote 在当前工作区中已存在的文件夹内创建空白笔记。省略扩展名时使用 `.md`，明确写了 `.markdown` 时使用该扩展名。创建后按 `Alt+←` 可回到原阅读位置。 [Typora 缺失链接操作](https://support.typora.io/Links/#faq)

用 `[附件手册](../资料/手册.pdf)` 链接当前工作区内已有的附件，可用 Ctrl+点击或右键「打开链接」交给 Windows 默认应用。支持 PDF、TXT、CSV、DOCX、XLSX、PPTX、PNG、JPEG、GIF、WebP、BMP、MP3、WAV、FLAC、MP4 和 WebM。相对路径从笔记所在文件夹算起。 [Typora 本地文件链接参考](https://support.typora.io/Links/#link-to-local-files)

在主窗口的正文或表格单元格按 `Ctrl+K`，选择「选择附件…」，可从系统文件窗口挑选工作区里的文件。QuickNote 自动填写编码后的相对路径。已有显示文字会保留，留空时使用文件名，确认后插入链接。

外部 Markdown 的「选择附件…」从原文目录打开 Windows 文件选择器，可链接同目录及子目录中的 PDF、文档、图片和音视频。选择后会填入编码的相对路径，确认才插入链接。用 `Ctrl+点击`、右键「打开链接」或在链接内按 `Alt+Enter`，即可交给 Windows 默认应用打开。 [Typora 本地文件链接参考](https://support.typora.io/Links/#link-to-local-files)

`<a id="检查点"></a>` 可为任意位置命名，使用 `[跳到检查点](#检查点)` 跳转。独立锚点的开头和结束标记也可以分行写。 [Typora 具名锚点](https://support.typora.io/Links/#internal-links)

在主窗口正文或表格单元格放置光标或选中文字，再点编辑器工具栏的「插入链接」，也可按 `Ctrl+K` 或用右键菜单。行内模式可以选当前笔记的章节，也可以按标题、文件名或路径找到当前工作区的另一篇笔记，再选整篇或指定章节。同名章节会显示其上级标题和出现顺序。「输入链接」可填写或粘贴网址和相对地址。确认后生成普通 Markdown 链接，`Ctrl+点击` 跳转。取消后恢复原选区。源码模式直接插入 Markdown 链接模板。 [Typora 链接操作参考](https://support.typora.io/Links/)

对于 `[说明][指南]` 这样的引用式链接，可从右键或正文命令面板选择「跳到链接定义」，定位并选中当前文档 `[指南]: 地址` 中的地址。`Alt+←` 返回原处，`Alt+→` 前进。「复制为 HTML 代码」也会保留选区中有效引用式链接的地址和标题。 [Typora 引用式链接语法](https://support.typora.io/Links/#reference-link)

在同一工作区的两篇笔记之间，用行内模式的 `Ctrl+C` 和 `Ctrl+V` 复制正文或表格，相对链接和图片会按目标笔记所在目录调整，继续指向原文件。右键粘贴也适用。仅含 `#章节` 的链接以粘贴后的当前笔记为起点。

行内模式按 `Ctrl+Shift+V` 或右键选择「粘贴纯文本」，`**示例**`、`# 标题` 等符号会作为普通字符显示。表格内的文字和分行保留在当前单元格。用 `Ctrl+Z` 可以一次撤销。源码模式、代码和公式正文直接插入原字符。 [Typora 复制粘贴参考](https://docs.typora.io/guide/copy-and-paste#pasting)

在笔记列表右键选「移动到…」，可以把一篇笔记移到工作区内的另一个文件夹。QuickNote 按新位置重算该笔记里的本地 Markdown 链接和图片路径，图片仍从原处读取，指向本篇章节的链接随笔记移动。目标存在同名文件或原文件出现外部修改时，移动会停止，原文与未保存编辑仍可保留。

正文自链接及专用于文字链接的引用若省略扩展名，移动时会在确认唯一目标后补上扩展名并保留章节锚点。来源同时有同名的 `.md` 和 `.markdown` 时，需要先在链接中写明所指文件，再移动。

在独立一行输入 `[TOC]` 可生成随标题更新的文档目录，也可在正文右键选择「插入文档目录」。

点击正文链接、文档目录或侧栏大纲跳转后，可用编辑器工具栏的左右箭头或 `Alt+←` / `Alt+→` 返回或前往。阅读记录保留当前工作区内的笔记、选区和滚动位置。正文变化时会尽量定位到附近的原文；已移动或无法访问的笔记记录会在尝试打开时移除。

点击「对照阅读」或按 `Ctrl+Alt+\`，可在编辑区旁打开只读参考。选择「当前笔记」时随正在编辑的内容更新，也可以在工作区选另一篇笔记固定在参考区。参考区独立滚动，点章节链接会在参考区跳转。独立 Markdown 窗口支持对照当前文档。窄窗口上下排列。 [Typora 并排阅读参考](https://docs.typora.io/guide/split-view)

外部 Markdown 也支持阅读记录。点击 `#标题` 链接、文档目录或大纲，或者确认命令面板的行号跳转后，可用左右箭头或 `Alt+←` / `Alt+→` 回到选区和滚动位置。从外部文档通过相对链接跳到另一篇外部 Markdown 或工作区笔记后，同一组按钮可返回仍打开的原窗口，再前往目标文档。已有的未保存内容仍由各自的编辑器保留。关闭外部窗口后，它的记录会在下次尝试返回时移除。

从表格里的链接跳转后，返回会聚焦原来的渲染链接，并回到它所在的页。如果离开时正在编辑单元格，前进或返回到该位置会恢复原单元格和选区。笔记内容已发生变化时，阅读位置按附近的 Markdown 原文恢复。

在主窗口或外部文档中先选中多格或整行，再从大纲跳转。返回原位置后，可用 `Ctrl+C` 或右键「复制」继续复制原选区的内容和对齐。

主窗口的「大纲」跟随编辑或阅读位置高亮章节。用「筛选标题」缩小范围，同名结果会显示上级章节。按方向键下键进入结果列表，点击标题或按 Enter 跳转，Esc 清空筛选。 [Typora 大纲参考](https://support.typora.io/Outline/)

大纲可切换「树形」和「列表」。树形中每个父级可以单独折叠，筛选时仍能找到折叠的标题。选择「定位当前标题」可展开它的上级并聚焦该标题。本次运行期间，各工作区和笔记分别保留自己的折叠状态。

外部文档可用工具栏「大纲」或 `Ctrl+Shift+1` 浏览和筛选当前编辑内容的标题。大纲跟随阅读位置，窄窗口显示在编辑区上方。 [Typora 大纲交互](https://support.typora.io/Outline/#navigation-with-outline-panel)

在独立 Markdown 窗口按 `Ctrl+P`，或点工具栏「定位标题」，可直接按标题或上级章节名称搜索本篇。同名标题会显示上级章节和出现顺序。用方向键和 `Enter` 跳转，`Alt+←` 返回原位置。按 `Esc` 关闭搜索并继续原处编辑。

打开仓库 README 时，来自 GitHub 的章节链接可能用连续的连字符表示标题里的连续空格。例如 `# 使用  Markdown  API` 可以通过 `#使用--markdown--api` 跳转。QuickNote 在这种地址能唯一定位时接受它；遇到与已有章节地址重名的情况，仍按原地址跳转。标题里的行内代码按文字显示，包括源码中的 `&amp;`。 [GitHub 章节链接规则](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#section-links)

清除筛选后，拖动标题右侧的把手，可把整节移到同一父标题下的另一个同级标题之前或之后。也可聚焦标题，按 `Alt+↑` / `Alt+↓` 移动一节。正文和子标题随章节一起移动，`Ctrl+Z` 一次撤销。移动会改变链接指向或 Markdown 结构时，QuickNote 会提示并保留原文。 [Typora 章节移动参考](https://docs.typora.io/guide/editing#moving-blocks)

在主笔记正文，使用工具栏「插入图片」、右键「插入本地图片」或 `Ctrl+Shift+I`。QuickNote 将所选图片复制到工作区的附件目录，在笔记中写入相对链接。可一次选择多张图片，之后仍可用 Markdown 工具读取笔记。 [Typora 图片参考](https://support.typora.io/Images/)

外部 Markdown 窗口也能行内预览原文件目录及子目录中的 PNG、JPEG、GIF、WebP 和 BMP。路径从原文件所在的文件夹算起，例如 `![图示](assets/图示.png)`。预览和查看大图使用该文件相对引用的原图。 [Typora 相对图片参考](https://support.typora.io/Images/#display-images-in-relative-path)

在外部文档点「插入图片」、右键选「插入本地图片」或按 `Ctrl+Shift+I`，可多选图片。原文目录及子目录中的图片直接引用，其他目录的图片复制到原文旁的 `assets/images`。插入生成相对路径，`Ctrl+Z` 可一次撤销整批链接。 [Typora 本地图片参考](https://support.typora.io/Images/#select-from-local-files)

也可以从资源管理器把图片拖到外部文档的正文，QuickNote 在放下的位置插入相对链接。复制截图后，在正文按 `Ctrl+V`、右键「粘贴」或点「粘贴图片」，图片保存在原文旁的 `assets/images`。Markdown 中写入的是相对路径。 [Typora 图片拖放与粘贴](https://support.typora.io/Images/#drag--drop)

在行内模式，右键本地图片或使用图片右上角的「调整图片大小」。输入像素宽度后会等比缩放，可用 `Ctrl+Z` 撤销，或在对话框中选择「恢复原尺寸」。尺寸保存在 Markdown 文档的 `<img width="…">` 中，另存、HTML 和 PDF 导出都会保留。 [Typora 图片宽度格式](https://support.typora.io/Resize-Image/)

点行内图片上的「查看大图」或从图片右键菜单打开。用滚轮或 `+` / `-` 缩放，拖动已放大的图片继续阅读，也可按 `0` 适应窗口。`←` / `→` 按笔记中的出现顺序翻图，`Home` / `End` 到首张或末张，`Esc` 返回编辑器。查看比例和笔记里的图片尺寸独立。 [Typora 图片查看参考](https://docs.typora.io/guide/editing#images)

在工作区笔记中，点图片上的「编辑图片信息」，或从图片右键菜单打开。可以改替代文字、标题和相对于当前笔记的路径。路径变化时先检查工作区内的目标文件。修改引用式图片的路径或标题只更新所选图片，该图片改用直接链接，同一引用定义继续供其他图片使用。`Ctrl+Z` 一次撤销。 [Typora 图片编辑参考](https://docs.typora.io/guide/images#the-image-toolbar)

同一张图片可以使用 `![第一张][图示]` 和 `![第二处][图示]` 共用 `[图示]: assets/图示.png "标题"`。行内会显示这些引用，也支持 `![图示][]` 和 `![图示]`。调整一处尺寸时只修改这一处，`Ctrl+Z` 可恢复原引用。 [CommonMark 图片语法](https://spec.commonmark.org/0.31.2/#images)

### 代码块

- 在行内模式的独立行输入三个反引号（可紧接语言名，如 `` ```python ``），按 Enter 自动补齐结束围栏，光标停在代码区。也可按 `Ctrl+Shift+K` 插入代码块。
- 光标位于行内围栏代码块的正文时，按 `Ctrl+A` 先选中块内代码，再按一次选中整篇笔记。用 `Ctrl+C` 或 `Ctrl+X` 获取代码正文。把多行代码粘贴到所选代码区时，所在引用和列表的续行前缀会保留。 [Typora 代码选择参考](https://support.typora.io/Code-Fences/#copy-code-content)
- 点击块顶的语言按钮，按名称或别名查找语言，例如 `py`、`js`。用方向键定位选项，按 `Enter` 应用，按 `Esc` 取消。支持纯文本和自定义语言标记。切换到源码模式可编辑完整的 Markdown 围栏。
- 「复制代码」可从块顶、右键菜单或编辑命令面板执行，剪贴板只包含块内代码。JavaScript、TypeScript、JSON 和 CSS 可从两个菜单自动缩进选中的代码行或整个块，撤销可恢复原缩进。 [Typora 代码块操作参考](https://docs.typora.io/guide/code-blocks)
- 在「设置 → 编辑器」可分别切换「显示代码块行号」和「代码块长行自动换行」。默认关闭行号、开启长行换行。行号在每个行内代码块从 1 开始，空行计数，折行仍为同一个行号。关闭长行换行后，可在编辑区横向滚动查看。普通正文仍可换行。这两项设置只影响行内编辑视图。 [Typora 代码块显示选项参考](https://docs.typora.io/guide/code-blocks#options)

### 公式与图表

- 正文右键可插入行内公式、公式块和 Mermaid 图。行内公式可写成 `$x^2$`。公式块使用两行独立的 `$$` 包住 LaTeX 源码，也可按 `Ctrl+Shift+M` 插入。 [Typora 快捷键](https://support.typora.io/Shortcut-Keys/)
- 在独立的 `mermaid` 代码围栏内可写流程图（`flowchart` 或 `graph`）与时序图（`sequenceDiagram`）。
- 点行内公式可编辑。公式块和图表使用「编辑源码」，移出该段后重新预览。也可用 `Ctrl+/` 切换整篇源码。
- HTML 和 PDF 导出保留公式与图表预览。公式的富文本剪贴板含可供 QuickNote 粘贴恢复的 LaTeX 原文。 [Typora 公式](https://support.typora.io/Math/) · [Typora 图表](https://support.typora.io/Draw-Diagrams-With-Markdown/)

### 脚注、文档头和提示块

- 右键选择「插入脚注」，或用 `[^来源]` 引用文末的 `[^来源]: 说明`。点编号可跳到脚注，脚注旁可返回原引用位置。源码模式下把光标放在标记上，按 `Alt+Enter` 跳转。
- 行内模式复制带脚注的正文时，会带上引用所需的脚注定义。粘贴时定义会放到目标笔记末尾，重名时自动为新脚注选用其他名称。`Ctrl+Z` 可一次撤销正文和脚注。 [Typora 复制粘贴参考](https://docs.typora.io/guide/copy-and-paste#copying)
- 右键选择「编辑 YAML 文档头」，或用两行 `---` 把文档开头的属性围起来。行内模式可展开查看，也可回到源码编辑。HTML 和 PDF 导出正文时省略文档头。
- 行内右键或在命令面板搜索「提示块」，可以选类型插入、转换普通引用，或更改已有提示块的类型。也可在空白段落输入 `/提示块`。五种类型分别保存为 `NOTE`、`TIP`、`IMPORTANT`、`WARNING` 和 `CAUTION`。更改类型保留正文和选区，可用 `Ctrl+Z` 撤销。 [Typora 提示块操作](https://docs.typora.io/guide/editing#alerts) · [GitHub 提示块语法](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#alerts)

## 主窗口

在编辑区按 `Ctrl+Shift+P`，或点工具栏「编辑命令」，可按名称、常用英文词或快捷键搜索编辑操作。用 `↑`／`↓` 选择、`Enter` 执行，`Esc` 返回原选区。位于表格时会显示单元格与表格操作。 [Typora 命令面板参考](https://docs.typora.io/guide/command-palette)

在命令面板选择「跳转到行」，或直接输入 `:12`、`:12:5` 或 `:12,5`。行列基于 Markdown 源码并从 1 开始计数，列按可见字符计算，超过行宽时定位到行尾。输入有效范围会滚动预览，按 `Enter` 才记录跳转，`Esc` 恢复原选区和视图，`Alt+←` 可返回已确认跳转的起点。跳到表格数据行会打开对应页。 [Typora 行号定位参考](https://docs.typora.io/guide/command-palette#jump-to-a-line)

| 快捷键 | 操作 |
| --- | --- |
| Ctrl+N / Ctrl+S | 新建或保存笔记 |
| Ctrl+O | 打开 .md 或 .markdown 文件 |
| Ctrl+P | 快速打开笔记或跳转到当前文档标题，方向键选中后按 Enter |
| Ctrl+Shift+F | 搜索工作区内的笔记标题和正文 |
| Ctrl+Shift+1 | 展开或收起文档大纲，点击标题跳转 |
| Ctrl+Shift+2 | 聚焦笔记列表，保留搜索与文件夹筛选 |
| Ctrl+Shift+3 | 展开文件夹树并聚焦当前目录 |
| Ctrl+Shift+= / Ctrl+Shift+- | 主窗口界面放大 / 缩小，每次调整 10 个百分点 |
| Ctrl+Shift+0 | 主窗口界面恢复 100% |
| Ctrl+, | 打开设置 |
| Ctrl+Tab / Ctrl+Shift+Tab | 在已打开的工作区标签之间前进 / 后退 |
| Ctrl+W | 保存并关闭当前工作区标签，保存失败时保留标签 |
| Ctrl+Shift+T | 回到原工作区，重开最近关闭的笔记标签 |
| Ctrl+Shift+S | 将当前编辑内容另存为一篇笔记 |
| Ctrl+Shift+L | 展开或收起左侧导航 |
| F8 | 编辑区切换专注模式，突出当前输入行或表格 |
| F9 | 编辑区切换打字机模式，将输入位置保持在视区中间 |
| F11 | 切换主窗口全屏 |

全局快记快捷键以设置页中的配置为准。 [Typora Windows 快捷键对照](https://support.typora.io/Shortcut-Keys/)

点顶部文档标签右侧的「×」关闭该文档。工作区笔记会先保存，写入失败时标签会保留。独立文档有未保存内容时会在其窗口中询问如何处理。

按 `Ctrl+N` 或点「新建」，可在「模板」选择每日工作计划、会议纪要、项目记录或自己的模板。核对预览、标题和保存位置后点「创建」，生成普通 Markdown 笔记。

点「打开模板文件夹」，可把 UTF-8 编码的 `.md` 或 `.markdown` 文件放进去，回到对话框刷新列表。`{{title}}` 会填入所填标题，`{{date}}` 和 `{{time}}` 会填入打开新建对话框时的本地日期和时间，`{{cursor}}` 指定开始写的位置。写成 `\{{date}}` 可在笔记中保留字面 `{{date}}`。模板中的相对链接以新笔记目录为起点。 [Typora 模板参考](https://docs.typora.io/guide/templates-and-snippets)

工作区搜索结果保留原始大小写。点选结果，或在搜索框按 `Enter` 打开首项，编辑器会选中正文的第一处匹配。表格内的匹配可跳到所在页和单元格。只匹配文件名时正常打开笔记。 [Typora 跨文件搜索参考](https://support.typora.io/Search/#file-search-search-across-files)

工作区搜索框下方可组合开启「区分大小写」「整词匹配」和「正则表达式」。整词匹配会排除 `API_v2` 中的 `API`，正则搜索可输入 `任务-\d+` 匹配带数字的任务编号。选项同时作用于文件名和正文，摘要突出用于跳转的正文匹配。正则支持分组、字符类、行首行尾和 `\n`，结果只列出包含字符的匹配。环视和反向引用会提示语法不支持。 [Typora 搜索选项参考](https://support.typora.io/Search/#file-search-search-across-files)

切回已打开的笔记时，表格保留原页、滚动位置和选区。用 `Ctrl+Tab` 切回可接着编辑原单元格。用鼠标从笔记列表切回时，键盘焦点留在列表。

在快速打开中选「当前文档标题」，也可直接输入 `@` 加标题关键词。同名标题会显示上级章节和出现顺序。按 `Enter` 跳转，`Alt+←` 返回原阅读位置。标题来自当前编辑内容。 [Typora 快速打开参考](https://docs.typora.io/guide/open-quickly)

「设置 → 界面缩放」支持 50% 至 300%，会在主窗口重启后恢复。编辑字号单独设置。视口较窄时，用窗口上方「导航 / 笔记 / 正文」切换面板。状态栏当前比例可点击恢复 100%。

在本次运行期间，切换或重开笔记标签会恢复该笔记的行内／源码模式、专注和打字机模式。正文相同时也会恢复光标、选区、阅读位置和撤销／重做历史。载入外部变更后的正文时，撤销从新版本开始。点击章节链接或大纲标题会跳到指定位置。

主编辑区「另存为」可选择当前工作区内的目录和文件名，副本使用打开对话框时的编辑内容。原标签可以切回继续编辑，原笔记按平时规则自动保存。保存到其他目录时，已有的工作区内相对链接与图片会调整到正确路径。已有同名文件时请选择另一个文件名。

### 写作统计

主窗口底栏显示当前笔记的字词数。选中正文或表格后，点底栏数字可同时查看全文和选区。明细包含字词、正文字符、Markdown 字符、行数和预计阅读时间，点项目名称可在本次运行中切换底栏显示。

汉字逐字计数，英语按词计数。正文字符统计带标点的可见字形，Markdown 字符还包含空白和格式标记。阅读时间按每分钟 300 字词估算。 [Typora 字数统计参考](https://support.typora.io/Word-Count/)

## 导出笔记

在主笔记或独立 Markdown 窗口，点工具栏「打印」或按 `Alt+Shift+P`。选好纸张、边距、分页及页眉页脚后点「打开打印预览」。预览使用当前正文和表格输入，可查看版式、选择打印机或取消。打印机的最终纸张与可打印区域以打印窗口中的选择为准。完成后可关闭预览窗口回到笔记。 [Typora 打印快捷键](https://docs.typora.io/guide/shortcut-keys#file)

打开一篇主工作区笔记，在编辑区工具栏点「导出」，选择 HTML 或 PDF，再使用 Windows 保存对话框选择文件位置。导出包含打开对话框时的编辑内容。

从资源管理器打开的外部 Markdown 文档，也可以在独立窗口直接导出。导出使用当前编辑内容，可嵌入原文件所在目录及子目录中的相对路径图片。导出和保存原文是两个独立操作。 [Typora 导出参考](https://support.typora.io/Export/)

在同一窗口中成功导出当前笔记后，按 `Ctrl+Shift+E` 可用上次的 HTML 或 PDF 设置导出最新编辑内容，并重新选择保存位置。也可以在「导出」窗口点「沿用上次 PDF 设置」或「沿用上次 HTML 设置」。导出失败或取消会保留上次成功的设置。首次使用时会打开选项窗口。 [Typora 沿用上次导出设置](https://support.typora.io/Export/#export-with-previous-settings)

导出窗口的「包含标题层级编号」默认沿用编辑器设置，可为本次 HTML 或 PDF 导出单独调整。勾选后，导出正文和目录沿用编辑器的章节编号，标题链接和具名锚点仍指向原章节。

有标题的笔记在导出 PDF 时可勾选「生成 PDF 书签」。打开 PDF 阅读器的书签侧栏，即可按标题层级跳到相应章节。书签名称沿用本次导出的编号设置，默认不生成书签。

遇到 WebView2 兼容问题时，可关闭「生成 PDF 书签」继续导出普通 PDF。

导出 PDF 前可选择 A4、A5 或 Letter，设置横向或纵向，以及上下、左右页边距。默认 A4 纵向，上下各 16 毫米、左右各 18 毫米。取消 Windows 保存对话框后可以继续调整。

在正文空行右键选择「插入分页符」，也可以按 `Ctrl+Shift+P` 搜索该命令。光标位于普通段落或标题时，分页符插在该段或标题后。行内显示「分页符」，源码保留兼容 Typora 的 HTML 标记。用 `Ctrl+Z` 可撤销整次插入。手动分页符在导出 PDF 或打印导出的 HTML 时生效。 [Typora 分页参考](https://support.typora.io/Page-Breaks/#forced-page-break)

复制带分页符的正文时，粘贴到 QuickNote 可继续保留分页。纯文本粘贴显示「分页符」，源码模式或「复制为 Markdown」可取得标记原文。

导出 PDF 时勾选「一级标题另起一页」，从第二个顶层一级标题开始分页。标题支持井号和等号下划线两种写法。 [Typora PDF 导出参考](https://support.typora.io/Export/#page-break)

展开「页眉与页脚」，可为 PDF 每页添加自定义文字。「使用笔记标题」填入 `${title}`，「使用页码」填入「第 `${pageNo}` / `${pageCount}` 页」。可在变量前后添加文字。启用时，上下边距至少为 8 毫米。超出纸张可用宽度的文字会以省略号缩短，页码会保留。留空可省略对应区域。 [Typora 页眉页脚参考](https://support.typora.io/Export/#header--footer)

- HTML 可离线打开，嵌入工作区内可读的 PNG、JPEG、GIF、WebP 和 BMP。保留目录和章节链接。跨笔记的相对链接沿用笔记之间的相对路径。
- PDF 使用选定的页面设置，包含可选择的文字、表格和嵌入的本地图。文内目录和章节链接可跳转，跨笔记的相对链接显示为文字。
- 远程、SVG、缺失或超限图片以文字提示代替。 [Typora 导出参考](https://support.typora.io/Export/)
