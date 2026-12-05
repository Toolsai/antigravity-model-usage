#!/bin/sh
# 通用啟動腳本（主要供 macOS AI Usage HUD.app 呼叫）：
# 優先讀取 install.sh 預先驗證寫入的 bin/node_path.txt，避免不同電腦因 nvm/fnm/volta/Homebrew PATH 差異找不到 Node.js。

set -e

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
PLUGIN_ROOT="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
SERVER_FILE="${PLUGIN_ROOT}/dist/server.cjs"
SAVED_NODE_FILE="${SCRIPT_DIR}/node_path.txt"

find_node() {
  # 0. 最優先：使用安裝程式已實測通過的絕對路徑
  if [ -f "${SAVED_NODE_FILE}" ]; then
    SAVED="$(head -n 1 "${SAVED_NODE_FILE}" 2>/dev/null || true)"
    if [ -n "${SAVED}" ] && [ -x "${SAVED}" ]; then
      printf '%s\n' "${SAVED}"
      return 0
    fi
  fi

  # 1. 目前環境 PATH
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi

  # 2. 常見 macOS / Linux 套件管理與版本工具路徑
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

  # 3. 檢查 nvm / fnm / Homebrew 指定版本資料夾（挑最新版本）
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

  return 1
}

NODE_BIN="$(find_node || true)"
if [ -z "${NODE_BIN}" ]; then
  echo "[model-usage] 找不到 Node.js（需要 Node.js 18 以上版本），請先至 https://nodejs.org/ 安裝。" >&2
  exit 1
fi

exec "${NODE_BIN}" "${SERVER_FILE}" "$@"
