#!/usr/bin/env bash
# Registers the Chrome MV3 Native Messaging Host (`com.roseos.tab_group_sweeper`) on macOS & Linux.
# Usage: ./install-host.sh <32-char-chrome-extension-id>

set -euo pipefail

HOST_NAME="com.roseos.tab_group_sweeper"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_ID="${1:-}"

if [[ -z "$EXT_ID" || ${#EXT_ID} -ne 32 ]]; then
  echo "Usage: ./install-host.sh <32-char-extension-id>"
  echo "Tip: Open Tab Group Sweeper -> Saved Bar (⊞) tab to copy your exact install command."
  exit 1
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "Error: node executable not found in PATH."
  exit 1
fi

LAUNCHER_PATH="$SCRIPT_DIR/host.sh"
cat > "$LAUNCHER_PATH" <<EOF
#!/usr/bin/env bash
exec "$NODE_BIN" "$SCRIPT_DIR/host.js" "\$@"
EOF
chmod +x "$LAUNCHER_PATH" "$SCRIPT_DIR/host.js"

if [[ "$(uname -s)" == "Darwin" ]]; then
  TARGET_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
else
  TARGET_DIR="$HOME/.config/google-chrome/NativeMessagingHosts"
fi

mkdir -p "$TARGET_DIR"
MANIFEST_PATH="$TARGET_DIR/$HOST_NAME.json"

cat > "$MANIFEST_PATH" <<EOF
{
  "name": "$HOST_NAME",
  "description": "Tab Group Sweeper Native LevelDB Companion Host",
  "path": "$LAUNCHER_PATH",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://$EXT_ID/"
  ]
}
EOF

echo "Registered Native Messaging Host: $HOST_NAME"
echo "Manifest: $MANIFEST_PATH"
