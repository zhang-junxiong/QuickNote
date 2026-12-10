; QuickNote Inno Setup 6 installer (Simplified Chinese)
; 构建：ISCC.exe src-tauri\installer\QuickNote.iss
; 先运行 npm.cmd run tauri -- build --no-bundle 生成 release\quicknote.exe

#define MyAppName "QuickNote"
#define MyAppVersion "0.1.0"
#define MyAppPublisher "QuickNote"
#define MyAppExeName "quicknote.exe"
#define MyAppSource "..\target\release\quicknote.exe"
#define MyAppIcon "..\icons\icon.ico"

[Setup]
AppId={{A3F1C6E2-9B47-4D2A-8C61-5E7D9F0B1A23}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\Programs\QuickNote
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\target\release\bundle\inno
OutputBaseFilename=QuickNote_0.1.0_x64_G4-UX3-Inno-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile={#MyAppIcon}
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
ChangesAssociations=yes
CloseApplications=yes
RestartApplications=no
VersionInfoVersion=0.1.0.0
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription={#MyAppName} 安装程序

[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加任务："; Flags: unchecked

[Files]
Source: "{#MyAppSource}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\resources\ocr\*"; DestDir: "{app}\ocr"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "MicrosoftEdgeWebview2Setup.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall; Check: WebView2Missing

[Icons]
Name: "{autoprograms}\QuickNote"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\QuickNote"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{tmp}\MicrosoftEdgeWebview2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "正在安装 Microsoft Edge WebView2 运行时…"; Flags: runhidden waituntilterminated; Check: WebView2Missing
Filename: "{app}\{#MyAppExeName}"; Description: "启动 QuickNote"; Flags: nowait postinstall skipifsilent

[Registry]
; QuickNote 自有 ProgID。
Root: HKCU; Subkey: "Software\Classes\QuickNote.Markdown.1"; ValueType: string; ValueData: "Markdown 笔记（QuickNote）"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\QuickNote.Markdown.1"; ValueType: string; ValueName: "FriendlyTypeName"; ValueData: "Markdown 笔记（QuickNote）"
Root: HKCU; Subkey: "Software\Classes\QuickNote.Markdown.1"; ValueType: string; ValueName: "SupportedTypes"; ValueData: ".md;.markdown"
Root: HKCU; Subkey: "Software\Classes\QuickNote.Markdown.1\DefaultIcon"; ValueType: string; ValueData: """{app}\{#MyAppExeName}"",0"
Root: HKCU; Subkey: "Software\Classes\QuickNote.Markdown.1\shell"; ValueType: string; ValueData: "open"
Root: HKCU; Subkey: "Software\Classes\QuickNote.Markdown.1\shell\open"; ValueType: string; ValueData: "用 QuickNote 打开"
Root: HKCU; Subkey: "Software\Classes\QuickNote.Markdown.1\shell\open\command"; ValueType: string; ValueData: """{app}\{#MyAppExeName}"" ""%1"""

; 进入「打开方式」候选，不写扩展名默认值。
Root: HKCU; Subkey: "Software\Classes\.md\OpenWithProgids"; ValueType: string; ValueName: "QuickNote.Markdown.1"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.markdown\OpenWithProgids"; ValueType: string; ValueName: "QuickNote.Markdown.1"; ValueData: ""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.md\OpenWithList"; ValueType: string; ValueName: "QuickNote.Markdown.1"; ValueData: "0"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.markdown\OpenWithList"; ValueType: string; ValueName: "QuickNote.Markdown.1"; ValueData: "0"; Flags: uninsdeletevalue

; 专用模板只用于资源管理器「新建」，生成的文件使用真正的 .md 后缀。
Root: HKCU; Subkey: "Software\Classes\.quicknote-new-markdown"; ValueType: string; ValueData: "QuickNote.NewMarkdownDocument"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\QuickNote.NewMarkdownDocument"; ValueType: string; ValueData: "Markdown 文档.md"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\QuickNote.NewMarkdownDocument\DefaultIcon"; ValueType: string; ValueData: """{app}\{#MyAppExeName}"",0"
Root: HKCU; Subkey: "Software\Classes\.quicknote-new-markdown\ShellNew"; ValueType: string; ValueName: "NullFile"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\.quicknote-new-markdown\ShellNew"; ValueType: string; ValueName: "MenuText"; ValueData: "@{app}\{#MyAppExeName},-4101"
Root: HKCU; Subkey: "Software\Classes\.quicknote-new-markdown\ShellNew"; ValueType: string; ValueName: "ItemName"; ValueData: "@{app}\{#MyAppExeName},-4102"
Root: HKCU; Subkey: "Software\Classes\.quicknote-new-markdown\ShellNew\Config"; ValueType: string; ValueName: "NoExtension"; ValueData: ""

; 应用级文件关联能力。
Root: HKCU; Subkey: "Software\Classes\Applications\quicknote.exe"; ValueType: string; ValueData: "Markdown 笔记（QuickNote）"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\Applications\quicknote.exe\shell\open\command"; ValueType: string; ValueData: """{app}\{#MyAppExeName}"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\Applications\quicknote.exe\supportedTypes"; ValueType: string; ValueName: ".md"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\Applications\quicknote.exe\supportedTypes"; ValueType: string; ValueName: ".markdown"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\Applications\quicknote.exe\Capabilities"; ValueType: string; ValueName: "ApplicationName"; ValueData: "QuickNote"
Root: HKCU; Subkey: "Software\Classes\Applications\quicknote.exe\Capabilities"; ValueType: string; ValueName: "ApplicationDescription"; ValueData: "本地优先的 Markdown 笔记应用"
Root: HKCU; Subkey: "Software\Classes\Applications\quicknote.exe\Capabilities\FileAssociations"; ValueType: string; ValueName: ".md"; ValueData: "QuickNote.Markdown.1"
Root: HKCU; Subkey: "Software\Classes\Applications\quicknote.exe\Capabilities\FileAssociations"; ValueType: string; ValueName: ".markdown"; ValueData: "QuickNote.Markdown.1"
Root: HKCU; Subkey: "Software\RegisteredApplications"; ValueType: string; ValueName: "QuickNote"; ValueData: "Software\Classes\Applications\quicknote.exe\Capabilities"; Flags: uninsdeletevalue

[Code]
function WebView2Missing: Boolean;
begin
  Result :=
    not RegKeyExists(HKLM, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}') and
    not RegKeyExists(HKLM64, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}') and
    not RegKeyExists(HKCU, 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}');
end;
