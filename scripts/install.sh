#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/Uniseem/sjtu-canvas-mcp.git"
INSTALL_DIR="${SJTU_CANVAS_INSTALL_DIR:-$HOME/.sjtu-canvas/repo}"
BIN_DIR="$HOME/.local/bin"
SKILL_DIR_CAMPUS="$HOME/.agents/skills/sjtu-campus"
SKILL_DIR_CANVAS="$HOME/.agents/skills/sjtu-canvas"

echo "==> Installing sjtu-campus (sjtu-canvas-mcp) into $INSTALL_DIR"
mkdir -p "$(dirname "$INSTALL_DIR")" "$BIN_DIR" "$SKILL_DIR_CAMPUS" "$SKILL_DIR_CANVAS"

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
ln -sf "$INSTALL_DIR/dist/cli/index.js" "$BIN_DIR/sjtu"
ln -sf "$INSTALL_DIR/dist/mcp/server.js" "$BIN_DIR/sjtu-mcp"
ln -sf "$INSTALL_DIR/dist/cli/index.js" "$BIN_DIR/sjtu-canvas"
ln -sf "$INSTALL_DIR/dist/mcp/server.js" "$BIN_DIR/sjtu-canvas-mcp"
cp "$INSTALL_DIR/skills/sjtu-campus/SKILL.md" "$SKILL_DIR_CAMPUS/SKILL.md"
cp "$INSTALL_DIR/skills/sjtu-canvas/SKILL.md" "$SKILL_DIR_CANVAS/SKILL.md"

# Auto-register MCP in Codex CLI if available
if command -v codex >/dev/null 2>&1; then
  echo "==> Detected Codex CLI, registering MCP server 'sjtu-campus'..."
  codex mcp remove sjtu-canvas >/dev/null 2>&1 || true
  codex mcp remove sjtu-campus >/dev/null 2>&1 || true
  codex mcp add sjtu-campus -- node "$INSTALL_DIR/dist/mcp/server.js" || true
fi

# Auto-register MCP in Claude Code CLI if available
if command -v claude >/dev/null 2>&1; then
  echo "==> Detected Claude Code CLI, registering MCP server 'sjtu-campus'..."
  claude mcp remove sjtu-canvas >/dev/null 2>&1 || true
  claude mcp remove sjtu-campus >/dev/null 2>&1 || true
  claude mcp add sjtu-campus -- node "$INSTALL_DIR/dist/mcp/server.js" || true
fi

echo ""
echo "✅ sjtu-campus installed!"
echo "   CLI:   $BIN_DIR/sjtu (alias: sjtu-canvas)"
echo "   MCP:   node $INSTALL_DIR/dist/mcp/server.js"
echo "   Skill: $SKILL_DIR_CAMPUS/SKILL.md"
echo ""
echo "Next step (one-time jAccount QR login):"
echo "   $BIN_DIR/sjtu login"
