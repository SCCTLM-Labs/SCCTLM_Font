#!/usr/bin/env bash
# Builds the standalone macOS compiler sidecar with PyInstaller --onedir (no UPX).
# Output: <repo>/bin/compiler/scctlm-font-compiler (+ _internal/ runtime files)
# Requires: uv (https://docs.astral.sh/uv/), network access for uv sync/pip-audit.
set -euo pipefail

COMPILER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$COMPILER_DIR/.." && pwd)"
TARGET_DIR="$REPO_ROOT/bin/compiler"

cd "$COMPILER_DIR"

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is required to build the sidecar (https://docs.astral.sh/uv/). Install it and re-run." >&2
  exit 1
fi

echo "==> uv sync --frozen"
uv sync --frozen

echo "==> pip-audit"
uv run --frozen pip-audit

BUILD_ROOT="$COMPILER_DIR/build/pyinstaller"
DIST_DIR="$BUILD_ROOT/dist"
WORK_DIR="$BUILD_ROOT/work"
SPEC_DIR="$BUILD_ROOT/spec"
rm -rf "$BUILD_ROOT"
mkdir -p "$DIST_DIR" "$WORK_DIR" "$SPEC_DIR"

HIDDEN_IMPORTS=(
  fontTools.ttLib.ttFont
  fontTools.ttLib.tables._c_m_a_p
  fontTools.ttLib.tables._f_p_g_m
  fontTools.ttLib.tables._h_e_a_d
  fontTools.ttLib.tables._h_h_e_a
  fontTools.ttLib.tables._h_m_t_x
  fontTools.ttLib.tables._k_e_r_n
  fontTools.ttLib.tables._m_a_x_p
  fontTools.ttLib.tables._n_a_m_e
  fontTools.ttLib.tables._p_o_s_t
  fontTools.ttLib.tables._g_l_y_f
  fontTools.ttLib.tables._l_o_c_a
  fontTools.ttLib.tables._f_v_a_r
  fontTools.ttLib.tables._g_v_a_r
  fontTools.ttLib.tables.S_T_A_T_
  fontTools.ttLib.tables.H_V_A_R_
  fontTools.ttLib.tables.C_F_F_
  fontTools.ttLib.tables.C_F_F__2
  fontTools.ttLib.tables.O_S_2f_2
  fontTools.ttLib.tables.otBase
  fontTools.ttLib.tables.otConverters
  fontTools.ttLib.tables.otData
  fontTools.ttLib.tables.otTables
  fontTools.ttLib.tables.otTraverse
  fontTools.cffLib
  fontTools.cffLib.specializer
  fontTools.cffLib.width
  fontTools.misc.psCharStrings
  fontTools.misc.roundTools
  fontTools.pens.boundsPen
  fontTools.pens.t2CharStringPen
  fontTools.pens.pointPen
  fontTools.pens.recordingPen
  fontTools.feaLib.ast
  fontTools.feaLib.builder
  fontTools.feaLib.error
  fontTools.feaLib.lexer
  fontTools.feaLib.parser
  fontTools.ufoLib
  fontTools.ufoLib.glifLib
  fontTools.unicodedata
  fontTools.designspaceLib
  fontTools.varLib
  fontTools.varLib.models
  fontTools.varLib.cff
  fontTools.varLib.merger
  fontTools.varLib.builder
  fontTools.varLib.featureVars
  fontTools.varLib.hvar
  fontTools.varLib.mvar
  fontTools.varLib.stat
  fontTools.varLib.varStore
  fontTools.varLib.iup
  fontTools.varLib.errors
  fontTools.cu2qu
  fontTools.cu2qu.ufo
  fontTools.cu2qu.pens
  fontTools.otlLib.builder
  fontMath
  fontMath.mathGlyph
  fontMath.mathInfo
  fontMath.mathKerning
  fontMath.mathFunctions
  fontMath.mathTransform
  ufoProcessor
  ufoProcessor.ufoOperator
  ufoProcessor.varModels
  ufoProcessor.rules
  defcon
  defcon.objects.font
  defcon.objects.layer
  defcon.objects.glyph
  defcon.objects.contour
  defcon.objects.point
  defcon.objects.component
  defcon.objects.kerning
  defcon.objects.groups
  defcon.objects.info
  defcon.objects.lib
  defcon.objects.features
  defcon.tools
  fontParts
  ufo2ft
  ufo2ft.compile
  ufo2ft.featureCompiler
  ufo2ft.featureWriters.kernFeatureWriter
  ufo2ft.featureWriters.markFeatureWriter
  ufo2ft.filters
  ufo2ft.filters.decomposeComponents
  ufo2ft.filters.removeOverlaps
  ufo2ft.outlineCompiler
  ufo2ft.postProcessor
  ufoLib2
  ufoLib2.objects
  ufoLib2.ufoLib
  defusedxml.ElementTree
  defusedxml.common
  cffsubr
  var_compile
)

PYINSTALLER_ARGS=(
  --noconfirm --clean --onedir --noupx --console
  --name scctlm-font-compiler
  --distpath "$DIST_DIR"
  --workpath "$WORK_DIR"
  --specpath "$SPEC_DIR"
  --paths "$COMPILER_DIR"
)
for hidden in "${HIDDEN_IMPORTS[@]}"; do
  PYINSTALLER_ARGS+=(--hidden-import "$hidden")
done
PYINSTALLER_ARGS+=("$COMPILER_DIR/cli.py")

echo "==> pyinstaller --onedir --noupx (no UPX)"
uv run --frozen pyinstaller "${PYINSTALLER_ARGS[@]}"

BUILT_DIR="$DIST_DIR/scctlm-font-compiler"
if [ ! -x "$BUILT_DIR/scctlm-font-compiler" ] && [ ! -f "$BUILT_DIR/scctlm-font-compiler" ]; then
  echo "PyInstaller did not produce $BUILT_DIR/scctlm-font-compiler" >&2
  exit 1
fi

rm -rf "$TARGET_DIR"
mkdir -p "$TARGET_DIR"
cp -R "$BUILT_DIR"/. "$TARGET_DIR"/
chmod +x "$TARGET_DIR/scctlm-font-compiler"
echo "Built standalone compiler sidecar: $TARGET_DIR/scctlm-font-compiler"
