; QuickNote NSIS 安装钩子 —— 文件关联注册
;
; 目标（F05）：
;   1. 只为 .md / .markdown 注册 QuickNote 自己的处理能力（自有 ProgID），
;      由用户在 Windows「默认应用」里自行选择，QuickNote 不替用户做决定。
;   2. 安装与升级都不写任何扩展名的默认值，也不碰
;      HKCU\...\Explorer\FileExts\<ext>\UserChoice，
;      因此原有默认项（回退关联或用户已选的 UserChoice）原样保留。
;   3. 卸载只清理 QuickNote 自有的注册项，不还原、不删除任何其他应用的关联。
;   4. 安装和卸载都在后置钩子中修改关联；取消关闭运行中的应用时保留原状态。
;
; 说明：Tauri 内置的 fileAssociations 会用 APP_ASSOCIATE 改写
; `Software\Classes\.md` 的默认值并使用通用类名 `Markdown`，
; 卸载时还会删除该通用类，因此本项目不启用它，改用下面的钩子。

!define QN_PROGID "QuickNote.Markdown.1"
!define QN_CLASSES "Software\Classes"
!define QN_EXE "$INSTDIR\${MAINBINARYNAME}.exe"
!define QN_APP_CAPABILITIES "${QN_CLASSES}\Applications\${MAINBINARYNAME}.exe\Capabilities"
!define QN_NEW_EXTENSION "${QN_CLASSES}\.quicknote-new-markdown"
!define QN_NEW_PROGID "QuickNote.NewMarkdownDocument"

!macro QN_ShellNotifyAssocChanged
  ; 通知资源管理器关联已变化，使「打开方式」列表即时生效。
  System::Call "shell32::SHChangeNotify(i,i,i,i) (0x08000000, 0x1000, 0, 0)"
!macroend

; ---------------------------------------------------------------- 注册（安装）
!macro QN_RegisterFileHandling
  ; 1. QuickNote 自有 ProgID：类名带产品前缀，不会与其他应用的通用类名冲突。
  WriteRegStr HKCU "${QN_CLASSES}\${QN_PROGID}" "" "Markdown 笔记（QuickNote）"
  WriteRegStr HKCU "${QN_CLASSES}\${QN_PROGID}" "FriendlyTypeName" "Markdown 笔记（QuickNote）"
  WriteRegStr HKCU "${QN_CLASSES}\${QN_PROGID}" "SupportedTypes" ".md;.markdown"
  WriteRegStr HKCU "${QN_CLASSES}\${QN_PROGID}\DefaultIcon" "" '"${QN_EXE}",0'
  WriteRegStr HKCU "${QN_CLASSES}\${QN_PROGID}\shell" "" "open"
  WriteRegStr HKCU "${QN_CLASSES}\${QN_PROGID}\shell\open" "" "用 QuickNote 打开"
  WriteRegStr HKCU "${QN_CLASSES}\${QN_PROGID}\shell\open\command" "" '"${QN_EXE}" "%1"'

  ; 2. 进入「打开方式」候选列表：只新增条目，不写扩展名的默认值。
  WriteRegStr HKCU "${QN_CLASSES}\.md\OpenWithProgids" "${QN_PROGID}" ""
  WriteRegStr HKCU "${QN_CLASSES}\.markdown\OpenWithProgids" "${QN_PROGID}" ""
  WriteRegStr HKCU "${QN_CLASSES}\.md\OpenWithList" "${QN_PROGID}" "0"
  WriteRegStr HKCU "${QN_CLASSES}\.markdown\OpenWithList" "${QN_PROGID}" "0"

  ; Explorer 只枚举有文件类型的「新建」项。将模板登记在产品自己的类型下，
  ; 即使 .md 没有默认编辑器也能创建。NoExtension 禁止追加内部模板扩展名。
  WriteRegStr HKCU "${QN_NEW_EXTENSION}" "" "${QN_NEW_PROGID}"
  WriteRegStr HKCU "${QN_CLASSES}\${QN_NEW_PROGID}" "" "Markdown 文档.md"
  WriteRegStr HKCU "${QN_CLASSES}\${QN_NEW_PROGID}\DefaultIcon" "" '"${QN_EXE}",0'
  WriteRegStr HKCU "${QN_NEW_EXTENSION}\ShellNew" "NullFile" ""
  WriteRegStr HKCU "${QN_NEW_EXTENSION}\ShellNew" "MenuText" "@${QN_EXE},-4101"
  WriteRegStr HKCU "${QN_NEW_EXTENSION}\ShellNew" "ItemName" "@${QN_EXE},-4102"
  WriteRegStr HKCU "${QN_NEW_EXTENSION}\ShellNew\Config" "NoExtension" ""

  ; 3. 应用级能力声明：Windows「默认应用」读取 RegisteredApplications 指向的
  ;    Capabilities 键，其中必须包含应用说明与扩展名到 ProgID 的映射。
  WriteRegStr HKCU "${QN_APP_CAPABILITIES}" "ApplicationName" "QuickNote"
  WriteRegStr HKCU "${QN_APP_CAPABILITIES}" "ApplicationDescription" "本地优先的 Markdown 笔记应用"
  WriteRegStr HKCU "${QN_APP_CAPABILITIES}\FileAssociations" ".md" "${QN_PROGID}"
  WriteRegStr HKCU "${QN_APP_CAPABILITIES}\FileAssociations" ".markdown" "${QN_PROGID}"
  WriteRegStr HKCU "Software\RegisteredApplications" "QuickNote" "${QN_APP_CAPABILITIES}"

  ; 4. 按可执行文件登记支持的文件类型（经典「打开方式」对话框使用）。
  WriteRegStr HKCU "${QN_CLASSES}\Applications\${MAINBINARYNAME}.exe" "" "Markdown 笔记（QuickNote）"
  WriteRegStr HKCU "${QN_CLASSES}\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" '"${QN_EXE}" "%1"'
  WriteRegStr HKCU "${QN_CLASSES}\Applications\${MAINBINARYNAME}.exe\supportedTypes" ".md" ""
  WriteRegStr HKCU "${QN_CLASSES}\Applications\${MAINBINARYNAME}.exe\supportedTypes" ".markdown" ""
!macroend

; ---------------------------------------------------------------- 清理（卸载）
!macro QN_UnregisterFileHandling
  ; 只删除 QuickNote 自有的注册项：
  ;  - 自有 ProgID 及其子键
  ;  - 自己在扩展名下写入的 OpenWithProgids / OpenWithList 条目
  ;  - 自己在「默认应用」列表中的条目
  ; 绝不写入扩展名的默认值，绝不触碰 UserChoice 或其他应用的关联。
  DeleteRegKey HKCU "${QN_CLASSES}\${QN_PROGID}"
  DeleteRegValue HKCU "${QN_CLASSES}\.md\OpenWithProgids" "${QN_PROGID}"
  DeleteRegValue HKCU "${QN_CLASSES}\.markdown\OpenWithProgids" "${QN_PROGID}"
  DeleteRegValue HKCU "${QN_CLASSES}\.md\OpenWithList" "${QN_PROGID}"
  DeleteRegValue HKCU "${QN_CLASSES}\.markdown\OpenWithList" "${QN_PROGID}"
  DeleteRegKey HKCU "${QN_NEW_EXTENSION}"
  DeleteRegKey HKCU "${QN_CLASSES}\${QN_NEW_PROGID}"
  DeleteRegValue HKCU "Software\RegisteredApplications" "QuickNote"
  DeleteRegKey HKCU "${QN_CLASSES}\Applications\${MAINBINARYNAME}.exe"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro QN_RegisterFileHandling
  !insertmacro QN_ShellNotifyAssocChanged
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro QN_UnregisterFileHandling
  !insertmacro QN_ShellNotifyAssocChanged
!macroend
