#!/bin/sh
# macOS Finder 雙擊一鍵安裝入口：執行完後停留畫面，讓新手清楚看到結果再關閉視窗。
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
sh "${SCRIPT_DIR}/install.sh"
STATUS=$?
echo ""
if [ "${STATUS}" -ne 0 ]; then
  echo "安裝過程發生錯誤（錯誤碼：${STATUS}），請查看上方提示。"
fi
printf "按 Enter 鍵即可關閉此視窗..."
read -r _
exit "${STATUS}"
