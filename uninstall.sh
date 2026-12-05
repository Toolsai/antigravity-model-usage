#!/bin/sh
# VEKTOR // AI Agent 用量監控中心 一鍵移除腳本（macOS / Linux）

set -e

TARGET_ROOT="${ANTIGRAVITY_PLUGINS_DIR:-$HOME/.gemini/config/plugins}"
TARGET_DIR="${TARGET_ROOT}/model-usage"
APPS_DIR="${HUD_APPS_DIR:-$HOME/Applications}"
TARGET_HUD_APP="${APPS_DIR}/AI Usage HUD.app"
LAUNCH_AGENT="${HOME}/Library/LaunchAgents/com.vektor.ai-usage-hud.plist"

echo "========================================================"
echo "  VEKTOR // AI Agent 用量監控中心 移除程式"
echo "========================================================"
echo ""

pkill -x AIUsageHUD >/dev/null 2>&1 || true
pkill -f "model-usage/dist/server.cjs --hud-server" >/dev/null 2>&1 || true
[ -f "${LAUNCH_AGENT}" ] && rm -f "${LAUNCH_AGENT}" && echo "✅ 已移除開機自動啟動設定"
[ -d "${TARGET_HUD_APP}" ] && rm -rf "${TARGET_HUD_APP}" && echo "✅ 已移除 ${TARGET_HUD_APP}"
[ -d "${TARGET_DIR}" ] && rm -rf "${TARGET_DIR}" && echo "✅ 已移除 ${TARGET_DIR}"

echo ""
echo "移除完成！重新開啟 Antigravity 後插件即會消失。（個人校準檔 ~/.gemini/config/model-usage-settings.json 已保留，若需一併清除可手動刪除）"
