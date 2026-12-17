#!/bin/bash
# SCCTLM Font dev installer for macOS (runs as the current user, no sudo).
# DEV ONLY: enables CEP PlayerDebugMode and symlinks dist/ into
# ~/Library/Application Support/Adobe/CEP/extensions/com.scctlm.font.
set -euo pipefail

EXT_ID="com.scctlm.font"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"

[ -f "$DIST/CSXS/manifest.xml" ] && [ -f "$DIST/index.html" ] || {
  echo "Error: dist/ is not built. Run 'npm run build' first." >&2
  exit 1
}

# Let Illustrator load unsigned CEP panels (dev only).
for n in 9 10 11 12 13 14; do
  defaults write "com.adobe.CSXS.$n" PlayerDebugMode 1
done
killall cfprefsd >/dev/null 2>&1 || true
echo "Enabled CEP PlayerDebugMode for CSXS.9-14 (dev only; production uses a signed ZXP)."

EXT_ROOT="$HOME/Library/Application Support/Adobe/CEP/extensions"
EXT_DIR="$EXT_ROOT/$EXT_ID"
mkdir -p "$EXT_ROOT"

if [ -L "$EXT_DIR" ]; then
  rm -f "$EXT_DIR"
elif [ -d "$EXT_DIR" ]; then
  rm -rf "$EXT_DIR"
fi

ln -s "$DIST" "$EXT_DIR"
echo "Installed dev extension: $EXT_DIR -> $DIST"
echo "Restart Illustrator, then open Window > Extensions > SCCTLM Font."
