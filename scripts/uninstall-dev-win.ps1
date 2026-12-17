# Removes the SCCTLM Font dev extension link from %APPDATA%\Adobe\CEP\extensions.
# The built dist\ folder is not touched. PlayerDebugMode registry values are left in place
# because other development panels may rely on them.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ExtId = 'com.scctlm.font'
$Target = Join-Path $env:APPDATA "Adobe\CEP\extensions\$ExtId"

if (Test-Path $Target) {
  $Item = Get-Item -Path $Target -Force
  if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    [IO.Directory]::Delete($Target, $false)
  } else {
    Remove-Item -Path $Target -Recurse -Force
  }
  Write-Host "Removed $Target"
} else {
  Write-Host "Not installed: $Target"
}

Write-Host 'Restart Illustrator. PlayerDebugMode registry values were kept.'
