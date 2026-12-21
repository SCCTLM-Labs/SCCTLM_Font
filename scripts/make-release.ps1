# Builds the panel and packs it into release/SCCTLM_Font.zip for a GitHub release.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts/make-release.ps1 -Version 0.2.0
param([Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path $PSScriptRoot -Parent)

$file = (Resolve-Path 'package.json').Path
$text = [IO.File]::ReadAllText($file) -replace '"version": "[^"]*"', "`"version`": `"$Version`""
[IO.File]::WriteAllText($file, $text)

npm run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }

New-Item -ItemType Directory -Force release | Out-Null
# ditto keeps the symlinks and executable bits of the macOS compiler.
if ($IsMacOS) { ditto -c -k dist release/SCCTLM_Font.zip }
else { Compress-Archive -Path dist\* -DestinationPath release\SCCTLM_Font.zip -Force }
"Xong: $((Resolve-Path release\SCCTLM_Font.zip).Path)"
"Tạo release trên GitHub với tag v$Version và đính kèm file này."
