<#
.SYNOPSIS
Installs an exact QuickNote candidate in a fresh, offline Windows Sandbox and exercises screenshot search.
.EXAMPLE
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests\e2e\bundled-ocr\start-clean-windows.ps1 -Installer "D:\build\QuickNote_x64-setup.exe"
.NOTES
Requires Windows Sandbox and Node.js 22+ on the host, used only by the UI test driver.
Supply -WebView2OfflineInstaller when the guest image lacks Microsoft's WebView2 Runtime.
-PrepareOnly stages the same inputs and prints the .wsb path without starting or installing anything.
Pass -RunsDirectory to keep every test run and its evidence in a chosen persistent directory.
The output directory contains guest.json, ocr-ui.json, UI screenshots and finished.txt.
For a separate freshly installed offline Windows VM, copy the staged input folder, then call
guest.ps1 -FreshVM -InputDir <staged-folder> -OutputDir <fresh-evidence-folder> inside that VM.
Use -FreshDevice for a separate clean physical Windows machine with networking disconnected.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Installer,
    [string]$WebView2OfflineInstaller,
    [string]$NodePath,
    [string]$RunsDirectory=$env:TEMP,
    [switch]$PrepareOnly
)
$ErrorActionPreference='Stop'
$env:PSModulePath=(Join-Path $PSHOME 'Modules')+[IO.Path]::PathSeparator+$env:PSModulePath
$installerInfo=Get-Item -LiteralPath $Installer
if(!$NodePath){$NodePath=(Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source}
if(!(Test-Path -LiteralPath $NodePath -PathType Leaf)){throw 'The harness requires the Windows Node.js 22+ executable (test driver only).'}
$nodeVersion=(& $NodePath --version | Select-Object -Last 1)
$major=[int]$nodeVersion.TrimStart('v').Split('.')[0]
if($major -lt 22){throw 'Node.js 22+ is required by the test driver.'}
[void](New-Item -Path $RunsDirectory -ItemType Directory -Force)
$case=Join-Path (Get-Item -LiteralPath $RunsDirectory).FullName ('quicknote-offline-guest-'+[guid]::NewGuid().ToString('N'))
$inputPath=Join-Path $case 'input';$outputPath=Join-Path $case 'evidence'
[void](New-Item -Path $inputPath,$outputPath -ItemType Directory)
$here=Join-Path $PSScriptRoot 'input'
Copy-Item -LiteralPath (Join-Path $here 'guest.ps1'),(Join-Path $here 'verify-search.mjs') -Destination $inputPath
Copy-Item -LiteralPath (Join-Path $here 'fixture') -Destination $inputPath -Recurse
Copy-Item -LiteralPath $NodePath -Destination (Join-Path $inputPath 'node.exe')
Copy-Item -LiteralPath $installerInfo.FullName -Destination (Join-Path $inputPath 'QuickNote-setup.exe')
$hash=(Get-FileHash -LiteralPath $installerInfo.FullName -Algorithm SHA256).Hash
$hash|Set-Content -LiteralPath (Join-Path $inputPath 'installer.sha256') -Encoding ASCII
$machineId=Get-ItemPropertyValue 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid
$hashInput=New-Object IO.MemoryStream(,[Text.Encoding]::UTF8.GetBytes($machineId))
try {
    (Get-FileHash -Algorithm SHA256 -InputStream $hashInput).Hash | Set-Content -LiteralPath (Join-Path $inputPath 'staging-host.sha256') -Encoding ASCII
} finally {$hashInput.Dispose()}
if($WebView2OfflineInstaller) {
    $auth=Get-AuthenticodeSignature -LiteralPath $WebView2OfflineInstaller
    if ($auth.Status -ne 'Valid' -or $auth.SignerCertificate.Subject -notmatch 'Microsoft Corporation'){throw 'Expected the valid Microsoft-signed WebView2 offline installer.'}
    (Get-FileHash -LiteralPath $WebView2OfflineInstaller -Algorithm SHA256).Hash | Set-Content -LiteralPath (Join-Path $inputPath 'webview2.sha256') -Encoding ASCII
    Copy-Item -LiteralPath $WebView2OfflineInstaller -Destination (Join-Path $inputPath 'WebView2Standalone.exe')
}
$escapedInput=[System.Security.SecurityElement]::Escape($inputPath);$escapedOutput=[System.Security.SecurityElement]::Escape($outputPath)
$xml=@"
<Configuration>
  <Networking>Disable</Networking>
  <vGPU>Disable</vGPU>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <AudioInput>Disable</AudioInput>
  <MappedFolders>
    <MappedFolder><HostFolder>$escapedInput</HostFolder><SandboxFolder>C:\OcrInput</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$escapedOutput</HostFolder><SandboxFolder>C:\OcrOutput</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand><Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\OcrInput\guest.ps1</Command></LogonCommand>
</Configuration>
"@
$wsb=Join-Path $case 'QuickNote-OCR-offline.wsb'
[IO.File]::WriteAllText($wsb,$xml,(New-Object Text.UTF8Encoding($false)))
Write-Host ('Candidate SHA256: '+$hash)
Write-Host ('Read-only inputs: '+$inputPath)
Write-Host ('Evidence folder: '+$outputPath)
Write-Host ('Prepared WSB: '+$wsb)
if($PrepareOnly){return}
$launcher=Get-Command WindowsSandbox.exe -ErrorAction SilentlyContinue
$cli=Get-Command wsb.exe -ErrorAction SilentlyContinue
if($launcher){
    Start-Process -FilePath $launcher.Source -ArgumentList ('"'+$wsb+'"') -WindowStyle Hidden
} elseif($cli){
    & $cli.Source start --config $xml
    if($LASTEXITCODE -ne 0){throw 'Windows Sandbox CLI rejected the guest configuration.'}
} else {
    $pending=Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending'
    [ordered]@{status='BLOCKED';reason='Windows Sandbox launcher is unavailable';hostRebootPending=$pending;installerSHA256=$hash;preparedWSB=$wsb}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $outputPath 'host.json') -Encoding UTF8
    throw ('Windows Sandbox could not start. Host reboot pending: '+$pending+'. The WSB and evidence folder are ready.')
}
$end=[DateTime]::UtcNow.AddMinutes(6)
$marker=Join-Path $outputPath 'finished.txt'
while([DateTime]::UtcNow -lt $end -and !(Test-Path -LiteralPath $marker)){Start-Sleep -Seconds 2}
if(!(Test-Path -LiteralPath $marker)){throw ('Guest timed out. See partial evidence in '+$outputPath)}
Get-Content -LiteralPath (Join-Path $outputPath 'guest.json') -Raw
if((Get-Content -LiteralPath $marker -Raw).Trim() -ne 'PASS'){throw 'Guest acceptance did not pass.'}
