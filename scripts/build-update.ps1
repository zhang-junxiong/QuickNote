[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$')][string]$Version,
    [Parameter(Mandatory)][string]$PublicKeyFile,
    [uri]$ManifestUrl = 'https://github.com/zhang-junxiong/QuickNote-Releases/releases/latest/download/latest.json',
    [uri]$AssetBaseUrl,
    [string]$ReleaseNotesFile,
    [string]$ProtectedPrivateKeyFile
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-PublicHttpsUrl([uri]$Url) {
    if (!$Url.IsAbsoluteUri -or $Url.Scheme -ne 'https' -or $Url.UserInfo -or $Url.Query -or $Url.Fragment) {
        throw 'Update URLs must be absolute HTTPS URLs without credentials, query strings, or fragments.'
    }
}

if (!$AssetBaseUrl) {
    $AssetBaseUrl = [uri]"https://github.com/zhang-junxiong/QuickNote-Releases/releases/download/v$Version/"
}
Assert-PublicHttpsUrl $ManifestUrl
Assert-PublicHttpsUrl $AssetBaseUrl
if (!$AssetBaseUrl.AbsolutePath.EndsWith('/')) {
    throw 'AssetBaseUrl must end with a slash.'
}
if (!$ProtectedPrivateKeyFile -and [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)) {
    throw 'Set TAURI_SIGNING_PRIVATE_KEY in this process before building.'
}
if (!(rustc.exe -vV | Select-String '^host: x86_64-pc-windows-msvc$')) {
    throw 'The update build requires the native Windows x64 MSVC Rust toolchain.'
}
if ($env:CARGO_TARGET_DIR -or $env:CARGO_BUILD_TARGET) {
    throw 'Run the update build with the repository default Cargo target directory.'
}

$repository = Split-Path -Parent $PSScriptRoot
$publicKey = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $PublicKeyFile).Path).Trim()
try {
    $decodedKey = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($publicKey))
} catch {
    throw 'Use the .pub file produced by the Tauri signing tool.'
}
if (!$decodedKey.StartsWith('untrusted comment:')) {
    throw 'Use the .pub file produced by the Tauri signing tool.'
}

$artifacts = Join-Path $repository "src-tauri/target/updates/$Version"
if (Test-Path -LiteralPath $artifacts) {
    throw 'This version already has staged update artifacts.'
}
$tempConfig = Join-Path ([IO.Path]::GetTempPath()) ("quicknote-updater-" + [guid]::NewGuid().ToString('N') + '.json')
$utf8 = [Text.UTF8Encoding]::new($false)
$config = @{
    version = $Version
    bundle = @{ createUpdaterArtifacts = $true }
    plugins = @{
        updater = @{
            pubkey = $publicKey
            requireSignedVersion = $true
            endpoints = @($ManifestUrl.AbsoluteUri)
            windows = @{ installMode = 'passive' }
        }
    }
} | ConvertTo-Json -Depth 6

$previousBuildVersion = $env:QUICKNOTE_BUILD_VERSION
$previousSigningKey = $env:TAURI_SIGNING_PRIVATE_KEY
$previousSigningPassword = $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
$keyFile = if ($ProtectedPrivateKeyFile) { (Resolve-Path -LiteralPath $ProtectedPrivateKeyFile).Path }
$notes = if ($ReleaseNotesFile) { [IO.File]::ReadAllText((Resolve-Path -LiteralPath $ReleaseNotesFile).Path) }
Push-Location -LiteralPath $repository
try {
    $env:QUICKNOTE_BUILD_VERSION = $Version
    if ($keyFile) {
        $context = [Text.Encoding]::UTF8.GetBytes('QuickNote release signing key v1')
        $keyBytes = [Security.Cryptography.ProtectedData]::Unprotect(
            [IO.File]::ReadAllBytes($keyFile), $context,
            [Security.Cryptography.DataProtectionScope]::CurrentUser
        )
        try {
            $env:TAURI_SIGNING_PRIVATE_KEY = [Text.Encoding]::UTF8.GetString($keyBytes).Trim()
            $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
        } finally {
            [Array]::Clear($keyBytes, 0, $keyBytes.Length)
        }
    }
    [IO.File]::WriteAllText($tempConfig, $config, $utf8)
    $buildStarted = [DateTime]::UtcNow
    npm.cmd run tauri build -- --bundles nsis --config $tempConfig
    if ($LASTEXITCODE -ne 0) { throw "Tauri build failed with exit code $LASTEXITCODE." }

    $name = "QuickNote_${Version}_x64-setup.exe"
    $setup = Get-Item -LiteralPath (Join-Path $repository "src-tauri/target/release/bundle/nsis/$name")
    $signature = Get-Item -LiteralPath ($setup.FullName + '.sig')
    foreach ($file in @($setup, $signature)) {
        if (!$file.Length -or $file.LastWriteTimeUtc -lt $buildStarted) {
            throw 'The current build did not produce a fresh signed installer.'
        }
    }
    $signed = [IO.File]::ReadAllText($signature.FullName).Trim()
    $decodedSignature = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($signed))
    $trustedComment = ($decodedSignature -split '\r?\n') | Where-Object { $_.StartsWith('trusted comment:') }
    if (@($trustedComment).Count -ne 1 -or ($trustedComment -split '\t') -cnotcontains "version:$Version") {
        throw 'The installer signature does not contain the build version.'
    }

    $metadata = @{
        version = $Version
        platforms = @{
            'windows-x86_64' = @{
                url = ([uri]::new($AssetBaseUrl, $name)).AbsoluteUri
                signature = $signed
            }
        }
    }
    if ($notes) { $metadata.notes = $notes }
    $manifest = $metadata | ConvertTo-Json -Depth 6

    $artifactRoot = Split-Path -Parent $artifacts
    $staging = Join-Path $artifactRoot ('quicknote-stage-' + [guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($staging) | Out-Null
    try {
        foreach ($file in @($setup, $signature)) {
            [IO.File]::Copy($file.FullName, (Join-Path $staging $file.Name), $false)
        }
        [IO.File]::WriteAllText((Join-Path $staging 'latest.json'), $manifest, $utf8)
        [IO.Directory]::Move($staging, $artifacts)
    } finally {
        if ([IO.Directory]::Exists($staging)) {
            foreach ($entry in @($name, ($name + '.sig'), 'latest.json')) {
                [IO.File]::Delete((Join-Path $staging $entry))
            }
            [IO.Directory]::Delete($staging)
        }
    }
    Get-FileHash -LiteralPath (Join-Path $artifacts $setup.Name) -Algorithm SHA256
} finally {
    $env:QUICKNOTE_BUILD_VERSION = $previousBuildVersion
    $env:TAURI_SIGNING_PRIVATE_KEY = $previousSigningKey
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $previousSigningPassword
    Pop-Location
    if (Test-Path -LiteralPath $tempConfig) {
        Remove-Item -LiteralPath $tempConfig
    }
}
