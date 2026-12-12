param([Parameter(Mandatory)][string]$Workspace,[Parameter(Mandatory)][string]$OutputDir)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing,System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class OcrFolderDialog {
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h,int m,IntPtr w,string l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,int m,IntPtr w,IntPtr l);
}
'@
$A=[Windows.Automation.AutomationElement]
$scope=[Windows.Automation.TreeScope]
$all=[Windows.Automation.Condition]::TrueCondition
$report=[ordered]@{status='FAIL';driver='Windows UI Automation';workspace=$Workspace;cases=@()}
function Wait-Ui($read,$label) {
    $end=[DateTime]::UtcNow.AddSeconds(65)
    do {
        try {$result=& $read;if($result){return $result}} catch {$lastError=$_.Exception.Message}
        Start-Sleep -Milliseconds 250
    } until([DateTime]::UtcNow -ge $end)
    throw "Timed out waiting for $label. $lastError"
}
function Windows {
    $A::RootElement.FindAll($scope::Children,(New-Object Windows.Automation.PropertyCondition($A::ProcessIdProperty,[int]$script:app.Id)))
}
function Elements {foreach($w in (Windows)){$w;$w.FindAll($scope::Descendants,$all)}}
function Entry($type,$pattern) {
    (Elements)|Where-Object {$_.Current.ControlType.ProgrammaticName -eq "ControlType.$type" -and $_.Current.Name -like $pattern}|Select-Object -First 1
}
function Button($name){Wait-Ui {Entry 'Button' $name} $name}
function Invoke-Ui($control){$control.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()}
function Save-Screen($name) {
    $rect=[Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image=New-Object Drawing.Bitmap($rect.Width,$rect.Height)
    $graphics=[Drawing.Graphics]::FromImage($image)
    try {
        $graphics.CopyFromScreen($rect.Location,[Drawing.Point]::Empty,$rect.Size)
        $image.Save((Join-Path $OutputDir $name),[Drawing.Imaging.ImageFormat]::Png)
    } finally {$graphics.Dispose();$image.Dispose()}
}
function Open-Notes {
    if(Entry 'Button' '列表操作'){return}
    Invoke-Ui (Button '打开文件夹')
    $dialog=Wait-Ui {(Windows)|Where-Object {$_.Current.Name -like '*笔记根目录*'}|Select-Object -First 1} 'folder picker'
    $filename=Wait-Ui {$dialog.FindAll($scope::Descendants,$all)|Where-Object {$_.Current.AutomationId -eq '1152'}|Select-Object -First 1} 'folder input'
    $choose=$dialog.FindAll($scope::Descendants,$all)|Where-Object {$_.Current.AutomationId -eq '1'}|Select-Object -First 1
    [void][OcrFolderDialog]::SendMessage([IntPtr]$filename.Current.NativeWindowHandle,12,[IntPtr]::Zero,$Workspace)
    [void][OcrFolderDialog]::PostMessage([IntPtr]$choose.Current.NativeWindowHandle,245,[IntPtr]::Zero,[IntPtr]::Zero)
    [void](Wait-Ui {Entry 'Text' $Workspace} 'exact selected workspace')
    Invoke-Ui (Button '使用此文件夹')
}
function Search-Image($term,$file,$note,$image,$dimensions,$step) {
    Invoke-Ui (Button '列表操作')
    Invoke-Ui (Wait-Ui {Entry 'MenuItem' '搜索截图文字'} 'screenshot search menu item')
    $field=Wait-Ui {Entry 'Edit' '截图关键词'} 'search field'
    $field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($term)
    Invoke-Ui (Button '搜索')
    $hit=Button "*$term*$note*assets/$file"
    $result=$hit.Current.Name
    $status=(Wait-Ui {Entry 'Text' '*搜索完成*匹配 1 处*'} 'one matching screenshot').Current.Name
    $engine=(Wait-Ui {Entry 'Text' '*内置 OCR*简体中文*英文*'} 'bundled Chinese and English runtime').Current.Name
    Save-Screen "result-$step.png"
    Invoke-Ui $hit
    [void](Wait-Ui {Entry 'Text' $note} 'original note path')
    $selected=Wait-Ui {
        $doc=Entry 'Document' 'QuickNote'
        $text=($doc.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).GetSelection()|ForEach-Object {$_.GetText(-1)}) -join ''
        if($text.Trim() -ceq $image -or ($text.Contains([char]0xFFFC) -and $text.Contains($dimensions+' · 截图') -and $text.Contains('查看大图'))){return $text.Trim()}
    } 'source link or selected inline image with fixture dimensions'
    Save-Screen "source-$step.png"
    $report.cases+=@([ordered]@{query=$term;file=$file;result=$result;status=$status;engine=$engine;openedNote=$note;selected=$selected})
}
try {
    $script:app=Wait-Ui {Get-Process quicknote -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0 | Select-Object -First 1} 'installed QuickNote'
    Open-Notes
    Invoke-Ui (Button '设备 记录/设备.md*')
    Invoke-Ui (Button '源码')
    Search-Image 'QN7429' 'report.png' '记录/设备.md' '![截图](../assets/report.png)' '1120×200' 1
    Search-Image '设备' 'model.jpg' '记录/型号.md' '![截图](../assets/model.jpg)' '1050×170' 2
    $report.status='PASS'
} catch {$report.reason=$_.Exception.Message}
finally {$report|ConvertTo-Json -Depth 6|Set-Content (Join-Path $OutputDir 'ocr-ui.json') -Encoding UTF8}
if($report.status -ne 'PASS'){exit 1}
