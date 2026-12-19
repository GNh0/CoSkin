# Keep the standalone entry point and use the same encoder as the build's freshness check.
$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'build.mjs') --native-only
if ($LASTEXITCODE -ne 0) { throw "CoSkin.Native build failed (exit $LASTEXITCODE)" }
