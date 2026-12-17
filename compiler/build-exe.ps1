#requires -Version 7.0
<#
Builds the standalone Windows compiler sidecar with PyInstaller --onedir (no UPX).

Output: <repo>\bin\compiler\scctlm-font-compiler.exe (+ _internal\ runtime files)
Requires: uv (installed via pip/PyPI or winget), network access for `uv sync`/`pip-audit`.

The bundle is intentionally unsigned dev output. Release builds should Authenticode-sign
bin\compiler\scctlm-font-compiler.exe before packaging the CEP ZXP.
#>
$ErrorActionPreference = 'Stop'
$CompilerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $CompilerDir
$TargetDir = Join-Path $RepoRoot 'bin\compiler'

Push-Location $CompilerDir
try {
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
        throw 'uv is required to build the sidecar (https://docs.astral.sh/uv/). Install it and re-run.'
    }

    Write-Host '==> uv sync --frozen'
    & uv sync --frozen
    if ($LASTEXITCODE -ne 0) { throw "uv sync failed with exit code $LASTEXITCODE" }

    Write-Host '==> pip-audit'
    & uv run --frozen pip-audit
    if ($LASTEXITCODE -ne 0) { throw "pip-audit failed with exit code $LASTEXITCODE" }

    $BuildRoot = Join-Path $CompilerDir 'build\pyinstaller'
    $DistDir = Join-Path $BuildRoot 'dist'
    $WorkDir = Join-Path $BuildRoot 'work'
    $SpecDir = Join-Path $BuildRoot 'spec'
    if (Test-Path $BuildRoot) { Remove-Item $BuildRoot -Recurse -Force }
    foreach ($dir in @($BuildRoot, $DistDir, $WorkDir, $SpecDir)) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
    }

    # Explicit hidden imports for fontTools tables/CFF/feaLib and ufo2ft writers that are
    # loaded dynamically (hooks-contrib covers the base packages, these guarantee tables).
    $HiddenImports = @(
        'fontTools.ttLib.ttFont',
        'fontTools.ttLib.tables._c_m_a_p',
        'fontTools.ttLib.tables._f_p_g_m',
        'fontTools.ttLib.tables._h_e_a_d',
        'fontTools.ttLib.tables._h_h_e_a',
        'fontTools.ttLib.tables._h_m_t_x',
        'fontTools.ttLib.tables._k_e_r_n',
        'fontTools.ttLib.tables._m_a_x_p',
        'fontTools.ttLib.tables._n_a_m_e',
        'fontTools.ttLib.tables._p_o_s_t',
        'fontTools.ttLib.tables._g_l_y_f',
        'fontTools.ttLib.tables._l_o_c_a',
        'fontTools.ttLib.tables._f_v_a_r',
        'fontTools.ttLib.tables._g_v_a_r',
        'fontTools.ttLib.tables.S_T_A_T_',
        'fontTools.ttLib.tables.H_V_A_R_',
        'fontTools.ttLib.tables.C_F_F_',
        'fontTools.ttLib.tables.C_F_F__2',
        'fontTools.ttLib.tables.O_S_2f_2',
        'fontTools.ttLib.tables.otBase',
        'fontTools.ttLib.tables.otConverters',
        'fontTools.ttLib.tables.otData',
        'fontTools.ttLib.tables.otTables',
        'fontTools.ttLib.tables.otTraverse',
        'fontTools.cffLib',
        'fontTools.cffLib.specializer',
        'fontTools.cffLib.width',
        'fontTools.misc.psCharStrings',
        'fontTools.misc.roundTools',
        'fontTools.pens.boundsPen',
        'fontTools.pens.t2CharStringPen',
        'fontTools.pens.pointPen',
        'fontTools.pens.recordingPen',
        'fontTools.feaLib.ast',
        'fontTools.feaLib.builder',
        'fontTools.feaLib.error',
        'fontTools.feaLib.lexer',
        'fontTools.feaLib.parser',
        'fontTools.ufoLib',
        'fontTools.ufoLib.glifLib',
        'fontTools.unicodedata',
        'fontTools.designspaceLib',
        'fontTools.varLib',
        'fontTools.varLib.models',
        'fontTools.varLib.cff',
        'fontTools.varLib.merger',
        'fontTools.varLib.builder',
        'fontTools.varLib.featureVars',
        'fontTools.varLib.hvar',
        'fontTools.varLib.mvar',
        'fontTools.varLib.stat',
        'fontTools.varLib.varStore',
        'fontTools.varLib.iup',
        'fontTools.varLib.errors',
        'fontTools.cu2qu',
        'fontTools.cu2qu.ufo',
        'fontTools.cu2qu.pens',
        'fontTools.otlLib.builder',
        'fontMath',
        'fontMath.mathGlyph',
        'fontMath.mathInfo',
        'fontMath.mathKerning',
        'fontMath.mathFunctions',
        'fontMath.mathTransform',
        'ufoProcessor',
        'ufoProcessor.ufoOperator',
        'ufoProcessor.varModels',
        'ufoProcessor.rules',
        'defcon',
        'defcon.objects.font',
        'defcon.objects.layer',
        'defcon.objects.glyph',
        'defcon.objects.contour',
        'defcon.objects.point',
        'defcon.objects.component',
        'defcon.objects.kerning',
        'defcon.objects.groups',
        'defcon.objects.info',
        'defcon.objects.lib',
        'defcon.objects.features',
        'defcon.tools',
        'fontParts',
        'ufo2ft',
        'ufo2ft.compile',
        'ufo2ft.featureCompiler',
        'ufo2ft.featureWriters.kernFeatureWriter',
        'ufo2ft.featureWriters.markFeatureWriter',
        'ufo2ft.filters',
        'ufo2ft.filters.decomposeComponents',
        'ufo2ft.filters.removeOverlaps',
        'ufo2ft.outlineCompiler',
        'ufo2ft.postProcessor',
        'ufoLib2',
        'ufoLib2.objects',
        'ufoLib2.ufoLib',
        'defusedxml.ElementTree',
        'defusedxml.common',
        'cffsubr',
        'var_compile'
    )

    $PyInstallerArgs = [System.Collections.Generic.List[string]]::new()
    foreach ($arg in @(
        '--noconfirm', '--clean', '--onedir', '--noupx', '--console',
        '--name', 'scctlm-font-compiler',
        '--distpath', $DistDir,
        '--workpath', $WorkDir,
        '--specpath', $SpecDir,
        '--paths', $CompilerDir
    )) { $PyInstallerArgs.Add($arg) }
    foreach ($hidden in $HiddenImports) {
        $PyInstallerArgs.Add('--hidden-import')
        $PyInstallerArgs.Add($hidden)
    }
    $PyInstallerArgs.Add((Join-Path $CompilerDir 'cli.py'))

    Write-Host '==> pyinstaller --onedir --noupx (no UPX)'
    & uv run --frozen pyinstaller @PyInstallerArgs
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed with exit code $LASTEXITCODE" }

    $BuiltDir = Join-Path $DistDir 'scctlm-font-compiler'
    $BuiltExe = Join-Path $BuiltDir 'scctlm-font-compiler.exe'
    if (-not (Test-Path $BuiltExe)) { throw "PyInstaller did not produce $BuiltExe" }

    if (Test-Path $TargetDir) { Remove-Item $TargetDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
    Copy-Item -Path (Join-Path $BuiltDir '*') -Destination $TargetDir -Recurse -Force

    $TargetExe = Join-Path $TargetDir 'scctlm-font-compiler.exe'
    if (-not (Test-Path $TargetExe)) { throw "Sidecar copy failed: $TargetExe missing" }
    Write-Host "Built standalone compiler sidecar: $TargetExe"
}
finally {
    Pop-Location
}
