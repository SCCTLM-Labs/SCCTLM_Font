#!/bin/bash
# Removes the SCCTLM Font dev extension from ~/Library/Application Support/Adobe/CEP/extensions.
# The built dist/ folder is not touched. PlayerDebugMode preferences are left in place because
# other development panels may rely on them.
set -euo pipefail

EXT_ID="com.scctlm.font"
EXT_DIR="$HOME/Library/Application Support/Adobe/CEP/extensions/$EXT_ID"

if [ -L "$EXT_DIR" ]; then
  rm -f "$EXT_DIR"
  echo "Removed link $EXT_DIR"
elif [ -d "$EXT_DIR" ]; then
  rm -rf "$EXT_DIR"
  echo "Removed $EXT_DIR"
else
  echo "Not installed: $EXT_DIR"
fi

echo "Restart Illustrator. PlayerDebugMode preferences were kept."
