@echo off
chcp 65001 >nul
setlocal

set "TARGET_DIR=%USERPROFILE%\.gemini\config\plugins\model-usage"

echo ==================================================
echo   Antigravity Model Usage 插件移除程式 (Windows)
echo ==================================================
echo.

if not exist "%TARGET_DIR%" (
  echo 目前沒有安裝 Model Usage 插件。
  echo.
  pause
  exit /b 0
)

set /p "CONFIRM=確定要移除 Model Usage 插件嗎？輸入 Y 後按 Enter 確認（直接按 Enter 取消）: "
if /I not "%CONFIRM%"=="Y" (
  echo 已取消移除。
  echo.
  pause
  exit /b 0
)

rmdir /S /Q "%TARGET_DIR%"
echo [OK] 已完整移除 Model Usage 插件！重新開啟 Antigravity 後就會消失。
echo.
pause
