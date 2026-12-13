#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/Uniseem/sjtu-canvas-mcp.git"
INSTALL_DIR="${SJTU_CANVAS_INSTALL_DIR:-$HOME/.sjtu-canvas/repo}"
BIN_DIR="$HOME/.local/bin"
SKILL_DIR="$HOME/.agents/skills/sjtu-canvas"

echo "==> Installing sjtu-canvas-mcp into $INSTALL_DIR"
mkdir -p "$(dirname "$INSTALL_DIR")" "$BIN_DIR" "$SKILL_DIR"

if [ -d "$INSTALL_DIR/.git" ]; then
  git -C "$INSTALL_DIR" pull --ff-only
else
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

cd "$INSTALL_DIR"
if command -v pnpm >/dev/null 2>&1; then
  pnpm install
  pnpm build
else
  npm install
  npm run build
fi

chmod +x "$INSTALL_DIR/dist/cli/index.js" "$INSTALL_DIR/dist/mcp/server.js"
ln -sf "$INSTALL_DIR/dist/cli/index.js" "$BIN_DIR/sjtu-canvas"
ln -sf "$INSTALL_DIR/dist/mcp/server.js" "$BIN_DIR/sjtu-canvas-mcp"
cp "$INSTALL_DIR/skills/sjtu-canvas/SKILL.md" "$SKILL_DIR/SKILL.md"

# Auto-register MCP in Codex CLI if available
if command -v codex >/dev/null 2>&1; then
  echo "==> Detected Codex CLI, registering MCP server 'sjtu-canvas'..."
  codex mcp remove sjtu-canvas >/dev/null 2>&1 || true
  codex mcp add sjtu-canvas -- node "$INSTALL_DIR/dist/mcp/server.js" || true
fi

# Auto-register MCP in Claude Code CLI if available
if command -v claude >/dev/null 2>&1; then
  echo "==> Detected Claude Code CLI, registering MCP server 'sjtu-canvas'..."
  claude mcp remove sjtu-canvas >/dev/null 2>&1 || true
  claude mcp add sjtu-canvas -- node "$INSTALL_DIR/dist/mcp/server.js" || true
fi

echo ""
echo "✅ sjtu-canvas-mcp installed!"
echo "   CLI:   $BIN_DIR/sjtu-canvas"
echo "   MCP:   node $INSTALL_DIR/dist/mcp/server.js"
echo "   Skill: $SKILL_DIR/SKILL.md"
echo ""
echo "Next step (one-time jAccount QR login):"
echo "   $BIN_DIR/sjtu-canvas login"
