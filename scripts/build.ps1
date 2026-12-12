# Thin wrapper kept for the documented `./scripts/build.ps1 -Portable`. The build itself
# (protocol check, native bridge, renderer bundle, loader build/publish) lives in
# scripts/build.mjs. As before, this wrapper always rebuilds the native bridge (--native).
param([string]$Dotnet='dotnet',[switch]$Portable)
$ErrorActionPreference='Stop'
$buildArguments=@((Join-Path $PSScriptRoot 'build.mjs'),'--native','--dotnet',$Dotnet)
if ($Portable) { $buildArguments+='--portable' }
& node @buildArguments
if ($LASTEXITCODE -ne 0) { throw "CoSkin build failed (exit $LASTEXITCODE)" }
