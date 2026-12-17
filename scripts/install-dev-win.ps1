# SCCTLM Font dev installer for Windows (no admin rights required).
# DEV ONLY: enables CEP PlayerDebugMode and junctions dist\ into %APPDATA%\Adobe\CEP\extensions.
# Production releases install a signed ZXP under Program Files instead.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ExtId = 'com.scctlm.font'
$Root = Split-Path -Parent $PSScriptRoot
$Dist = Join-Path $Root 'dist'

if (-not (Test-Path (Join-Path $Dist 'CSXS\manifest.xml')) -or -not (Test-Path (Join-Path $Dist 'index.html'))) {
  Write-Host 'dist\ is not built. Run "npm run build" first.' -ForegroundColor Red
  exit 1
}

# Let Illustrator load unsigned CEP panels (dev only).
foreach ($n in 9..14) {
  $key = "HKCU:\Software\Adobe\CSXS.$n"
  if (-not (Test-Path $key)) {
    New-Item -Path $key -Force | Out-Null
  }
  Set-ItemProperty -Path $key -Name PlayerDebugMode -Value '1' -Type String
}
Write-Host 'Enabled CEP PlayerDebugMode for CSXS.9-14 (dev only; production uses a signed ZXP).'

$ExtRoot = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
New-Item -ItemType Directory -Path $ExtRoot -Force | Out-Null
$Target = Join-Path $ExtRoot $ExtId

if (Test-Path $Target) {
  $Item = Get-Item -Path $Target -Force
  if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    # Remove the junction/symlink itself; the dist\ target is untouched.
    [IO.Directory]::Delete($Target, $false)
  } else {
    Write-Host "Removing existing extension folder: $Target"
    Remove-Item -Path $Target -Recurse -Force
  }
}

New-Item -ItemType Junction -Path $Target -Target $Dist | Out-Null
Write-Host "Installed dev extension: $Target -> $Dist"
Write-Host 'Restart Illustrator, then open Window > Extensions > SCCTLM Font.'
