# Run from the repository root in a separate process: pwsh -NoProfile -File scripts/test-ux.ps1
$ErrorActionPreference = 'Stop'
$previous = $env:TAURI_CONFIG
try {
$env:TAURI_CONFIG='{"identifier":"com.quicknote.uxqa.local","build":{"devUrl":"http://127.0.0.1:35961"},"app":{"windows":[{"label":"main","title":"QuickNote UX QA","width":1180,"height":760,"x":-25000,"y":-25000,"skipTaskbar":true,"visible":false,"focus":false,"resizable":true}]}}'
New-Item -ItemType Directory -Path src-tauri/target/ux-qa -Force | Out-Null
cargo build --manifest-path src-tauri/Cargo.toml --locked --bin quicknote --bin quicknote-cli *> src-tauri/target/ux-qa/build-native.log
if ($LASTEXITCODE -ne 0) { Get-Content -LiteralPath src-tauri/target/ux-qa/build-native.log -Tail 40
exit 1 }
Copy-Item -LiteralPath src-tauri/target/debug/quicknote.exe -Destination src-tauri/target/ux-qa/quicknote.exe
Copy-Item -LiteralPath src-tauri/target/debug/quicknote-cli.exe -Destination src-tauri/target/ux-qa/quicknote-cli.exe
Get-Content -LiteralPath src-tauri/target/ux-qa/build-native.log -Tail 6
} finally {
  $env:TAURI_CONFIG = $previous
}
# Rebuild the normal development binary after copying the isolated executable.
cargo build --manifest-path src-tauri/Cargo.toml --locked --bin quicknote
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
foreach ($case in @("ux-first-steps","ux-recovery","ux-search-inbox","ux-library-scale","ux-ai-brief","ux-obsidian","ux-agent","ux-delivery","ux-file-flows","ux-long-writing","ux-writing","ux-workbench","ux-management","ux-whole-sync")) {
  node "tests/e2e/$case.mjs"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
node tests/e2e/ux-whole-sync.mjs --github-mock
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node tests/e2e/team-review-layout.mjs
exit $LASTEXITCODE
