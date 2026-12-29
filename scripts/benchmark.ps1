param(
    [ValidateRange(1,20)][int]$Runs=3,
    [ValidateRange(10,300)][int]$Operations=100,
    [switch]$BuildOnly,
    [switch]$FramesOnly,
    [switch]$Compare,
    [switch]$NoBuild
)
$ErrorActionPreference = 'Stop'
$originalConfig = $env:TAURI_CONFIG
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    $directory = 'src-tauri/target/quicknote-perf'
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
    if (!$NoBuild) {
        python scripts/prepare-ocr.py
        if ($LASTEXITCODE) { throw 'Offline OCR payload check failed' }
        npm.cmd run build -- --outDir "$directory/web"
        if ($LASTEXITCODE) { throw 'Frontend build failed' }
        $env:TAURI_CONFIG = '{"identifier":"com.quicknote.perf.local","build":{"frontendDist":"target/quicknote-perf/web"},"app":{"windows":[{"label":"main","title":"QuickNote Performance","width":1280,"height":820,"x":-25000,"y":-25000,"skipTaskbar":true,"visible":false,"focus":false,"resizable":true}]}}'
        cargo build --manifest-path src-tauri/Cargo.toml --release --locked --features tauri/custom-protocol --bin quicknote --target-dir "$directory/build" -j 4
        if ($LASTEXITCODE) { throw 'Isolated release build failed' }
        Copy-Item -LiteralPath "$directory/build/release/quicknote.exe" -Destination "$directory/quicknote-perf.exe"
        if (!(Test-Path -LiteralPath "$directory/ocr")) {
            Copy-Item -LiteralPath 'src-tauri/resources/ocr' -Destination "$directory/ocr" -Recurse
        }
    }
    if (!$BuildOnly) {
        $measureOptions=@('--runs',$Runs,'--operations',$Operations)
        if ($FramesOnly) { $measureOptions+='--frames-only' }
        if ($Compare) { $measureOptions+='--compare' }
        node scripts/benchmark.mjs @measureOptions
        if ($LASTEXITCODE) { throw 'Performance run failed' }
    }
} finally {
    $env:TAURI_CONFIG = $originalConfig
    Pop-Location
}
