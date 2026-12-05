#!/bin/sh
# macOS Finder 雙擊一鍵移除入口：先確認再刪除，避免誤觸。
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
printf "確定要移除 Antigravity Model Usage 插件嗎？輸入 y 後按 Enter 確認（直接按 Enter 取消）："
read -r CONFIRM
if [ "${CONFIRM}" = "y" ] || [ "${CONFIRM}" = "Y" ]; then
  sh "${SCRIPT_DIR}/uninstall.sh"
else
  echo "已取消移除。"
fi
echo ""
printf "按 Enter 鍵即可關閉此視窗..."
read -r _
