# Build a clean offline ZIP. No signing key, existing installation, or user profile is used.
[CmdletBinding()]
param(
    [ValidatePattern('^\d+\.\d+\.\d+(-[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)*)?$')][string]$Version
)
$ErrorActionPreference = 'Stop'
$vars = @('TAURI_CONFIG', 'QUICKNOTE_BUILD_VERSION', 'VITE_QUICKNOTE_PORTABLE')
$prior = @{}
foreach ($key in $vars) { $prior[$key]=[Environment]::GetEnvironmentVariable($key,'Process') }
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    if (!$Version) { $Version=(Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version }
    if ($Version -notmatch '^\d+\.\d+\.\d+(-[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)*)?$') { throw 'Invalid version' }
    if ($env:CARGO_BUILD_TARGET -or !(rustc.exe -vV | Select-String '^host: x86_64-pc-windows-msvc$')) {
        throw 'Use the Windows x64 MSVC toolchain with the default build target.'
    }
    $base='src-tauri/target/portable'
    $stem="QuickNote_${Version}_x64-portable"
    $zip=Join-Path (Get-Location) "$base/$stem.zip"
    if ((Test-Path -LiteralPath $zip) -or (Test-Path -LiteralPath "$zip.sha256")) { throw 'A package with that version already exists. Use a new version or archive the old output.' }
    New-Item -ItemType Directory -Force -Path $base | Out-Null
    $env:QUICKNOTE_BUILD_VERSION=$Version
    $env:VITE_QUICKNOTE_PORTABLE='1'
    $env:TAURI_CONFIG=@{
        version=$Version
        identifier='com.quicknote.portable'
        build=@{frontendDist='target/portable/web'}
        bundle=@{createUpdaterArtifacts=$false}
        plugins=@{updater=@{pubkey=''; endpoints=@()}}
    } | ConvertTo-Json -Compress -Depth 8
    python scripts/prepare-ocr.py
    if ($LASTEXITCODE) {throw 'Invalid OCR files'}
    npm.cmd run build -- --outDir "$base/web"
    if ($LASTEXITCODE) {throw 'Web build failed'}
    cargo build --release --manifest-path src-tauri/Cargo.toml --locked --features tauri/custom-protocol,portable --bins --target-dir "$base/build" -j 4
    if ($LASTEXITCODE) {throw 'Portable binary build failed'}
    $build="$base/build/release"
    $versionInfo = & "$build/quicknote-cli.exe" --version | ConvertFrom-Json
    if ($LASTEXITCODE -or $versionInfo.version -cne $Version) {throw 'CLI version mismatch'}
    $stage = Join-Path (Get-Location) ("$base/staging-"+[guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path "$stage/skills/quicknote/agents" | Out-Null
    foreach($name in 'quicknote.exe','quicknote-cli.exe') {
        Copy-Item -LiteralPath "$build/$name" -Destination $stage
    }
    foreach($name in 'SKILL.md','agents/openai.yaml'){
        Copy-Item -LiteralPath "skills/quicknote/$name" -Destination "$stage/skills/quicknote/$name"
    }
    Copy-Item -LiteralPath 'src-tauri/resources/ocr' -Destination "$stage/ocr" -Recurse
    New-Item -ItemType Directory -Path "$stage/docs" | Out-Null
    Copy-Item -LiteralPath 'LICENSE' -Destination $stage
    Copy-Item -LiteralPath 'docs/CLI.md' -Destination "$stage/docs"
    $intro=(Get-Content -LiteralPath 'docs/PORTABLE.md' -Raw -Encoding utf8).Replace('](CLI.md)','](docs/CLI.md)')
    [IO.File]::WriteAllText("$stage/README.md",$intro,[Text.UTF8Encoding]::new($false))
    python scripts/prepare-ocr.py --payload-dir "$stage/ocr"
    if ($LASTEXITCODE) {throw 'Staged OCR files are incomplete'}
    $entries=Get-ChildItem -LiteralPath $stage -File -Recurse -Force
    if ($entries.Count -ne 18 -or ($entries | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })) {throw 'Unexpected ZIP content'}
    $tempZip="$stage.zip"
    [IO.Compression.ZipFile]::CreateFromDirectory($stage,$tempZip,[IO.Compression.CompressionLevel]::Optimal,$false)
    $hash=(Get-FileHash -LiteralPath $tempZip -Algorithm SHA256).Hash
    [IO.File]::Move($tempZip,$zip,$false)
    [IO.File]::WriteAllText("$zip.sha256","$hash  $stem.zip"+[Environment]::NewLine,[Text.Encoding]::ASCII)
    Write-Output "$zip $hash"
} finally {
    foreach($key in $vars){[Environment]::SetEnvironmentVariable($key,$prior[$key],'Process')}
    Pop-Location
}
