param([string]$InputDir='C:\OcrInput',[string]$OutputDir='C:\OcrOutput',[switch]$FreshVM,[switch]$FreshDevice)
$ErrorActionPreference='Stop'
$env:PSModulePath=(Join-Path $PSHOME 'Modules')+[IO.Path]::PathSeparator+$env:PSModulePath
Set-StrictMode -Version 2
$report=[ordered]@{ status='FAIL'; started=[DateTimeOffset]::UtcNow.ToString('o'); evidenceMode=$(if($FreshVM){'clean separate VM'}elseif($FreshDevice){'clean separate device'}else{'fresh Windows Sandbox'}); checks=@() }
$process=$null
function Save-Report {
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $OutputDir 'guest.json') -Encoding UTF8
}
function Check($name,$ok,$details=$null) {
    $report.checks += [ordered]@{ name=$name;ok=[bool]$ok;detail=$details }
    Save-Report
    if (!$ok) {throw "Failed: $name"}
}
function WebView-Version {
    $id='{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach($base in @('HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients','HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients','HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients')){
        $v=(Get-ItemPropertyValue -LiteralPath (Join-Path $base $id) -Name pv -ErrorAction SilentlyContinue)
        if($v -and $v -ne '0.0.0.0'){return $v}
    }
}
try {
    # Guard against accidental host execution before installing anything.
    if(!$FreshVM -and !$FreshDevice -and $env:USERNAME -ne 'WDAGUtilityAccount'){throw 'Requires a new Windows Sandbox guest.'}
    if($FreshVM -and -not ((Get-CimInstance Win32_ComputerSystem).Model -match 'virtual|vmware|qemu|KVM|VirtualBox')){throw 'FreshVM mode requires a separate virtual machine.'}
    if($FreshDevice -or $FreshVM) {
        $source=(Get-Content -LiteralPath (Join-Path $InputDir 'staging-host.sha256') -Raw).Trim()
        $machineId=Get-ItemPropertyValue 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid
        $hashInput=New-Object IO.MemoryStream(,[Text.Encoding]::UTF8.GetBytes($machineId))
        try {$fingerprint=(Get-FileHash -Algorithm SHA256 -InputStream $hashInput).Hash} finally {$hashInput.Dispose()}
        if($source -notmatch '^[A-Fa-f0-9]{64}$' -or $source -eq $fingerprint){throw 'Requires a different machine from the staging host.'}
    }
    if(-not (Test-Path -LiteralPath $OutputDir -PathType Container)){throw 'Missing isolated evidence mapping'}
    $report.host=$env:COMPUTERNAME;$report.user=$env:USERNAME
    $report.os=(Get-CimInstance Win32_OperatingSystem | Select-Object Caption,BuildNumber,LastBootUpTime)
    $adapters=@(Get-NetAdapter -ErrorAction Stop |Where-Object {$_.Status -eq 'Up'}|Select-Object ifIndex,InterfaceDescription,Status)
    $routes=@(Get-NetRoute -ErrorAction Stop|Where-Object {$_.DestinationPrefix -in @('0.0.0.0/0','::/0')}|Select-Object DestinationPrefix,NextHop,ifIndex)
    Check 'guest networking disabled' (($adapters.Count -eq 0) -and ($routes.Count -eq 0)) @($adapters+$routes)
    $paths=@($env:ProgramFiles,${env:ProgramFiles(x86)},$env:ProgramW6432,"$env:LOCALAPPDATA\Programs","$env:ProgramData\chocolatey\bin","$env:USERPROFILE\scoop\apps")|Where-Object {$_ -and (Test-Path -LiteralPath $_ -PathType Container)}|Sort-Object -Unique
    $engines=@(foreach($p in $paths){Get-ChildItem -LiteralPath $p -Filter tesseract.exe -File -Recurse -ErrorAction SilentlyContinue|ForEach-Object {$_.FullName}})
    $commands=@(Get-Command tesseract.exe -All -ErrorAction SilentlyContinue|ForEach-Object {$_.Source})
    $reg=@(foreach($key in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall')){
        if(Test-Path -LiteralPath $key){Get-ChildItem -LiteralPath $key|ForEach-Object {$v=Get-ItemPropertyValue -LiteralPath $_.PSPath -Name DisplayName -ErrorAction SilentlyContinue;if($v -match 'Tesseract|QuickNote'){ $v }}}
    })
    Check 'no system OCR executable, PATH command, previous QuickNote or OCR installation' ($engines.Count+$commands.Count+$reg.Count -eq 0) @{searched=$paths;files=$engines;commands=$commands;registered=$reg}
    $wv=WebView-Version
    if(!$wv){
        $offline=Join-Path $InputDir 'WebView2Standalone.exe'
        if(!(Test-Path -LiteralPath $offline)){throw 'BLOCKED: fresh guest lacks existing QuickNote prerequisite Microsoft Edge WebView2. Supply the Microsoft-signed standalone runtime via -WebView2OfflineInstaller and run again.'}
        $expectedWebView=(Get-Content -LiteralPath (Join-Path $InputDir 'webview2.sha256') -Raw).Trim()
        $actualWebView=(Get-FileHash -LiteralPath $offline -Algorithm SHA256).Hash
        # The connected host checked the Microsoft signature before staging. Check those exact bytes offline.
        Check 'offline WebView2 matches the verified Microsoft installer' ($actualWebView -eq $expectedWebView) $actualWebView
        $installed=Start-Process -FilePath $offline -ArgumentList '/silent','/install' -Wait -PassThru
        Check 'offline WebView2 prerequisite installation' ($installed.ExitCode -eq 0) $installed.ExitCode
        $wv=WebView-Version
        $report.webViewProvisioning='offline Microsoft-signed standalone installer'
    } else {$report.webViewProvisioning='already in guest'}
    Check 'WebView2 prerequisite available' ([bool]$wv) ([string]$wv)
    $stage='C:\QNOcrQA'
    Check 'unused guest test target' (!(Test-Path -LiteralPath $stage)) $stage
    [void](New-Item -Path $stage -ItemType Directory)
    $setup=Join-Path $InputDir 'QuickNote-setup.exe'
    $expected=(Get-Content -LiteralPath (Join-Path $InputDir 'installer.sha256') -Raw).Trim()
    $actual=(Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
    Check 'candidate SHA-256' ($actual -eq $expected) $actual
    $installer=Start-Process -FilePath $setup -ArgumentList '/S','/D=C:\QNOcrQA\Product' -Wait -PassThru
    Check 'offline NSIS installation' ($installer.ExitCode -eq 0) $installer.ExitCode
    $product=Join-Path $stage 'Product'
    $app=Join-Path $product 'quicknote.exe'
    Check 'installed QuickNote entry point' (Test-Path -LiteralPath $app -PathType Leaf) $app
    $engine=@(Get-ChildItem -LiteralPath $product -Filter 'tesseract.exe' -File -Recurse)
    Check 'private OCR runtime in installed files' ($engine.Count -eq 1) @($engine|ForEach-Object {$_.FullName})
    $report.engineRelative=$engine[0].FullName.Substring($product.Length+1)
    $report.files=@(Get-ChildItem -LiteralPath $engine[0].Directory.FullName -File -Recurse|Where-Object {$_.Extension -in '.exe','.dll','.traineddata'}|ForEach-Object {[ordered]@{relative=$_.FullName.Substring($product.Length+1);hash=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}})
    $workspace=Join-Path $stage 'notes';$assets=Join-Path $workspace 'assets';$notes=Join-Path $workspace '记录'
    [void](New-Item -ItemType Directory -Path $assets,$notes -Force)
    Copy-Item -LiteralPath (Join-Path $InputDir 'fixture\report.png'),(Join-Path $InputDir 'fixture\model.jpg') -Destination $assets
    $utf8=New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText((Join-Path $notes '设备.md'),"# 合成错误记录`n`n![截图](../assets/report.png)`n",$utf8)
    [IO.File]::WriteAllText((Join-Path $notes '型号.md'),"# 合成型号记录`n`n![截图](../assets/model.jpg)`n",$utf8)
    $env:QUICKNOTE_CONFIG_DIR=Join-Path $stage 'local-state'
    $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $stage 'webview'
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=19387 --remote-debugging-address=127.0.0.1'
    $env:TESSDATA_PREFIX=$null
    $process=Start-Process -FilePath $app -WorkingDirectory $product -PassThru
    & (Join-Path $InputDir 'node.exe') (Join-Path $InputDir 'verify-search.mjs') $workspace $OutputDir 19387
    $code=$LASTEXITCODE
    Check 'installed QuickNote offline Chinese and English screenshot search and source navigation' ($code -eq 0) $code
    $report.status='PASS'
} catch {
    $report.reason=$_.Exception.Message
    if($report.reason -like 'BLOCKED:*'){$report.status='BLOCKED'}
} finally {
    $report.finished=[DateTimeOffset]::UtcNow.ToString('o')
    if(Test-Path -LiteralPath $OutputDir){Save-Report; $report.status|Set-Content -LiteralPath (Join-Path $OutputDir 'finished.txt') -Encoding ASCII}
}
if($report.status -ne 'PASS'){exit 1}
