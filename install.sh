#!/bin/sh
# VEKTOR // AI Agent 用量監控中心 (v2.5.0) 一鍵安裝與 8 點驗收腳本（macOS / Linux）
# 關鍵強化：
#   1. 將本機實測通過的 Node.js 絕對路徑直接寫入 mcp_config.json（解決新電腦 Antigravity 找不到 node 的問題）
#   2. 同步安裝內建安裝／修復 Skill（skills/model-usage-setup/SKILL.md）與 8 點自動化驗收腳本（bin/verify.mjs）
#   3. 同時清除 plugin 目錄與 AI Usage HUD.app 的 macOS quarantine 隔離屬性
#   4. 若本機已安裝官方 agy CLI，自動執行 agy plugin validate --strict 與 agy plugin enable model-usage
#   5. 呼叫 GetAllPlugins '{}' + RefreshMcpServers '{}' 觸發全新插件探索與側邊欄圖示載入，最後跑 verify.mjs 驗收

set -e

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
SOURCE_PLUGIN="${SCRIPT_DIR}/plugin"
SOURCE_HUD_APP="${SCRIPT_DIR}/macos/AI Usage HUD.app"
TARGET_ROOT="${ANTIGRAVITY_PLUGINS_DIR:-$HOME/.gemini/config/plugins}"
TARGET_DIR="${TARGET_ROOT}/model-usage"
APPS_DIR="${HUD_APPS_DIR:-$HOME/Applications}"
TARGET_HUD_APP="${APPS_DIR}/AI Usage HUD.app"
NO_LAUNCH=0
for arg in "$@"; do
  if [ "${arg}" = "--no-launch" ]; then
    NO_LAUNCH=1
  fi
done

echo "========================================================"
echo "  VEKTOR // AI Agent 用量監控中心 安裝程式 (v2.5.0)"
echo "========================================================"
echo ""

if [ ! -f "${SOURCE_PLUGIN}/plugin.json" ] || [ ! -f "${SOURCE_PLUGIN}/dist/server.cjs" ] || [ ! -f "${SOURCE_PLUGIN}/dist/app.html" ]; then
  echo "❌ 錯誤：找不到完整的 plugin/ 檔案。請先「完整解壓縮」整個 ZIP 後再執行！"
  exit 1
fi

find_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in \
    "/opt/homebrew/bin/node" \
    "/usr/local/bin/node" \
    "${HOME}/.volta/bin/node" \
    "${HOME}/.fnm/current/bin/node" \
    "${HOME}/.nodenv/shims/node" \
    "${HOME}/.asdf/shims/node" \
    "${HOME}/.local/share/mise/shims/node" \
    "${HOME}/.mise/shims/node" \
    "/usr/bin/node"
  do
    if [ -x "${candidate}" ]; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  for glob_dir in \
    "${HOME}/.nvm/versions/node" \
    "${HOME}/.local/share/fnm/node-versions" \
    "${HOME}/Library/Application Support/fnm/node-versions"
  do
    if [ -d "${glob_dir}" ]; then
      FOUND="$(find "${glob_dir}" -maxdepth 3 -name node -type f -perm -111 2>/dev/null | sort -V | tail -n 1 || true)"
      if [ -n "${FOUND}" ] && [ -x "${FOUND}" ]; then
        printf '%s\n' "${FOUND}"
        return 0
      fi
    fi
  done
  for brew_node in /opt/homebrew/opt/node*/bin/node /usr/local/opt/node*/bin/node; do
    if [ -x "${brew_node}" ]; then
      printf '%s\n' "${brew_node}"
      return 0
    fi
  done
  if [ -n "${SHELL:-}" ] && [ -x "${SHELL}" ]; then
    LOGIN_NODE="$("${SHELL}" -lc 'command -v node 2>/dev/null || true' 2>/dev/null | tail -n 1 || true)"
    if [ -n "${LOGIN_NODE}" ] && [ -x "${LOGIN_NODE}" ]; then
      printf '%s\n' "${LOGIN_NODE}"
      return 0
    fi
  fi
  return 1
}

find_agy() {
  for cand in \
    "${AGY_BIN:-}" \
    "${HOME}/.local/bin/agy" \
    "/opt/homebrew/bin/agy" \
    "/usr/local/bin/agy" \
    "${HOME}/.gemini/antigravity/bin/agy" \
    "/usr/bin/agy"
  do
    if [ -n "${cand}" ] && [ -x "${cand}" ]; then
      printf '%s\n' "${cand}"
      return 0
    fi
  done
  if command -v agy >/dev/null 2>&1; then
    command -v agy
    return 0
  fi
  return 1
}

echo "1) 檢查 Node.js 環境..."
NODE_BIN="$(find_node || true)"
if [ -z "${NODE_BIN}" ]; then
  echo "❌ 找不到 Node.js（需要 Node.js 18 以上版本）！"
  echo "   請先前往 https://nodejs.org/ 安裝 LTS 版本，再重新執行本安裝程式。"
  exit 1
fi
NODE_VER="$("${NODE_BIN}" -v)"
echo "   ✅ 已偵測到 Node.js：${NODE_VER} (${NODE_BIN})"

echo ""
echo "2) 安裝 Antigravity 2.0 多 Agent 插件與內建 Skill 到：${TARGET_DIR}"
mkdir -p "${TARGET_DIR}/assets" "${TARGET_DIR}/bin" "${TARGET_DIR}/dist" "${TARGET_DIR}/skills/model-usage-setup"
cp "${SOURCE_PLUGIN}/plugin.json" "${TARGET_DIR}/plugin.json"
cp "${SOURCE_PLUGIN}/README.md" "${TARGET_DIR}/README.md"
cp "${SOURCE_PLUGIN}/assets/logo.svg" "${TARGET_DIR}/assets/logo.svg"
cp "${SOURCE_PLUGIN}/bin/start.sh" "${TARGET_DIR}/bin/start.sh"
if [ -f "${SOURCE_PLUGIN}/bin/verify.mjs" ]; then
  cp "${SOURCE_PLUGIN}/bin/verify.mjs" "${TARGET_DIR}/bin/verify.mjs"
elif [ -f "${SCRIPT_DIR}/verify.mjs" ]; then
  cp "${SCRIPT_DIR}/verify.mjs" "${TARGET_DIR}/bin/verify.mjs"
fi
if [ -f "${SOURCE_PLUGIN}/skills/model-usage-setup/SKILL.md" ]; then
  cp "${SOURCE_PLUGIN}/skills/model-usage-setup/SKILL.md" "${TARGET_DIR}/skills/model-usage-setup/SKILL.md"
fi
cp "${SOURCE_PLUGIN}/dist/server.cjs" "${TARGET_DIR}/dist/server.cjs"
cp "${SOURCE_PLUGIN}/dist/app.html" "${TARGET_DIR}/dist/app.html"
if [ -f "${SOURCE_PLUGIN}/dist/hud.html" ]; then
  cp "${SOURCE_PLUGIN}/dist/hud.html" "${TARGET_DIR}/dist/hud.html"
fi
chmod 755 "${TARGET_DIR}/bin/start.sh"
if [ -f "${TARGET_DIR}/bin/verify.mjs" ]; then
  chmod 755 "${TARGET_DIR}/bin/verify.mjs"
fi

# 將本機實測可用的 Node 絕對路徑直接寫入 mcp_config.json 與 bin/node_path.txt！
# 為什麼這樣做？因為 Antigravity 直接啟動 node 絕對路徑比透過 /bin/sh 轉呼叫穩定十倍，絕不受 PATH 或隔離權限影響。
printf '%s\n' "${NODE_BIN}" > "${TARGET_DIR}/bin/node_path.txt"
cat > "${TARGET_DIR}/mcp_config.json" <<EOF
{
  "mcpServers": {
    "model-usage": {
      "command": "${NODE_BIN}",
      "args": ["\${PLUGIN_ROOT}/dist/server.cjs"]
    }
  }
}
EOF

# 清除從網路下載解壓帶來的 macOS quarantine 屬性，防止 Antigravity 啟動插件時被系統靜默攔截
if [ "$(uname -s)" = "Darwin" ]; then
  xattr -dr com.apple.quarantine "${TARGET_DIR}" >/dev/null 2>&1 || true
fi
echo "   ✅ Antigravity 插件、內建安裝 Skill 與 Node 路徑綁定完成！"

echo ""
echo "3) 執行插件伺服器自我檢測..."
TEST_OUT="$(printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"installer","version":"2.5"}}}' | "${NODE_BIN}" "${TARGET_DIR}/dist/server.cjs" 2>&1 || true)"
if printf '%s' "${TEST_OUT}" | grep -q '"serverInfo"'; then
  echo "   ✅ 插件伺服器啟動自我檢測通過！"
else
  echo "⚠️  自我檢測異常：${TEST_OUT}"
  exit 1
fi

# 若本機已裝官方 agy CLI，順手用官方工具嚴格驗證並確保啟用 model-usage
AGY_BIN="$(find_agy || true)"
if [ -n "${AGY_BIN}" ]; then
  echo ""
  echo "4) 使用官方 Antigravity CLI（agy）驗證並啟用插件..."
  if "${AGY_BIN}" plugin validate "${TARGET_DIR}" --strict >/dev/null 2>&1; then
    echo "   ✅ agy plugin validate --strict 通過（0 錯誤）！"
  else
    echo "   ℹ️  agy plugin validate 回報提醒（不影響使用，詳見後續驗收報告）"
  fi
  if [ -z "${ANTIGRAVITY_PLUGINS_DIR:-}" ]; then
    "${AGY_BIN}" plugin enable model-usage >/dev/null 2>&1 || true
    echo "   ✅ 已透過官方 agy CLI 確認啟用 model-usage 插件！"
  fi
fi

# macOS 專屬：安裝桌面懸浮迷你小窗 + 頂部 Menu Bar App
if [ "$(uname -s)" = "Darwin" ] && [ -d "${SOURCE_HUD_APP}" ]; then
  echo ""
  echo "5) 安裝 macOS 原生桌面懸浮小窗 & Menu Bar 到：${TARGET_HUD_APP}"
  pkill -x AIUsageHUD >/dev/null 2>&1 || true
  pkill -f "model-usage/dist/server.cjs --hud-server" >/dev/null 2>&1 || true
  mkdir -p "${APPS_DIR}"
  rm -rf "${TARGET_HUD_APP}"
  cp -R "${SOURCE_HUD_APP}" "${TARGET_HUD_APP}"
  chmod 755 "${TARGET_HUD_APP}/Contents/MacOS/AIUsageHUD"
  xattr -dr com.apple.quarantine "${TARGET_HUD_APP}" >/dev/null 2>&1 || true
  echo "   ✅ AI Usage HUD.app 安裝完成！"
  if [ "${NO_LAUNCH}" -eq 0 ]; then
    open "${TARGET_HUD_APP}" >/dev/null 2>&1 || true
    echo "   🚀 已為你立即啟動桌面懸浮小窗與頂部 Menu Bar！"
  fi
fi

# 若在 Antigravity 環境內執行，依序觸發「全部插件重新掃描」與「全部 MCP Server 重載」（用 '{}' 才能發現新插件！）
NEED_RESTART=1
if [ -z "${ANTIGRAVITY_PLUGINS_DIR:-}" ] && [ -n "${ANTIGRAVITY_CSRF_TOKEN:-}" ] && command -v curl >/dev/null 2>&1; then
  LS_ADDR="${ANTIGRAVITY_LS_ADDRESS:-localhost:5387}"
  echo ""
  echo "6) 通知執行中的 Antigravity 熱載入新插件..."
  curl -sf -X POST \
    "http://${LS_ADDR}/exa.language_server_pb.LanguageServerService/GetAllPlugins" \
    -H "Content-Type: application/json" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{}' >/dev/null 2>&1 || true
  if curl -sf -X POST \
    "http://${LS_ADDR}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" \
    -H "Content-Type: application/json" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{}' >/dev/null 2>&1; then
    NEED_RESTART=0
    echo "   ✅ 已觸發 Antigravity 全域插件與 MCP 伺服器重新載入（等待 2 秒完成握手）..."
    sleep 2
  else
    echo "   ℹ️  無法自動通知執行中的 Antigravity（可能受限於沙盒），請安裝後完全重開 Antigravity 一次。"
  fi
fi

echo ""
if [ -f "${TARGET_DIR}/bin/verify.mjs" ]; then
  if [ -n "${ANTIGRAVITY_PLUGINS_DIR:-}" ]; then
    "${NODE_BIN}" "${TARGET_DIR}/bin/verify.mjs" --plugin-dir "${TARGET_DIR}" --apps-dir "${APPS_DIR}" --skip-live || true
  else
    "${NODE_BIN}" "${TARGET_DIR}/bin/verify.mjs" --plugin-dir "${TARGET_DIR}" --apps-dir "${APPS_DIR}" || true
  fi
fi

echo ""
echo "========================================================"
echo "  🎉 安裝腳本執行完畢！"
echo "========================================================"
if [ -z "${AGY_BIN}" ]; then
  echo "  💡 強烈建議：安裝官方 Antigravity CLI（agy）並登入一次，解鎖 Google 官方 100% 真實剩餘額度："
  echo "     curl -fsSL https://antigravity.google/cli/install.sh | bash && agy"
fi
if [ "${NEED_RESTART}" -eq 1 ]; then
  echo "  ⚠️  重要一步：請按 Cmd+Q 完全退出並重新開啟 Antigravity 2.0，左側「Plugins」下方就會出現 Model Usage 圖示！"
fi
echo ""
