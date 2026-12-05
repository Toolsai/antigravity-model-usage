@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

echo ==================================================
echo   Antigravity Model Usage 插件安裝程式 (Windows)
echo ==================================================
echo.

set "SCRIPT_DIR=%~dp0"
set "SOURCE_PLUGIN=%SCRIPT_DIR%plugin"
set "TARGET_DIR=%USERPROFILE%\.gemini\config\plugins\model-usage"

if not exist "%SOURCE_PLUGIN%\dist\server.cjs" (
  echo [錯誤] 找不到完整的 plugin 檔案。請先「解壓縮整個 ZIP」後再雙擊安裝！
  echo.
  if /I not "%~1"=="--silent" pause
  exit /b 1
)

echo 1^) 檢查 Node.js 環境...
where node >nul 2>nul
if errorlevel 1 (
  echo [錯誤] 找不到 Node.js！
  echo 請先前往 https://nodejs.org/ 下載並安裝 LTS 版本後，再雙擊一次本安裝程式。
  echo.
  if /I not "%~1"=="--silent" pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set "NODE_VER=%%v"
for /f "tokens=*" %%n in ('where node') do if not defined NODE_BIN set "NODE_BIN=%%n"
echo    [OK] 已偵測到 Node.js: !NODE_VER! (!NODE_BIN!)

echo.
echo 2^) 複製插件檔案到：%TARGET_DIR%
if not exist "%TARGET_DIR%\assets" mkdir "%TARGET_DIR%\assets"
if not exist "%TARGET_DIR%\bin" mkdir "%TARGET_DIR%\bin"
if not exist "%TARGET_DIR%\dist" mkdir "%TARGET_DIR%\dist"
if not exist "%TARGET_DIR%\skills\model-usage-setup" mkdir "%TARGET_DIR%\skills\model-usage-setup"

copy /Y "%SOURCE_PLUGIN%\plugin.json" "%TARGET_DIR%\plugin.json" >nul
set "NODE_JSON=!NODE_BIN:\=\\!"
(
  echo {
  echo   "mcpServers": {
  echo     "model-usage": {
  echo       "command": "!NODE_JSON!",
  echo       "args": ["${PLUGIN_ROOT}/dist/server.cjs"]
  echo     }
  echo   }
  echo }
) > "%TARGET_DIR%\mcp_config.json"
copy /Y "%SOURCE_PLUGIN%\README.md" "%TARGET_DIR%\README.md" >nul
copy /Y "%SOURCE_PLUGIN%\assets\logo.svg" "%TARGET_DIR%\assets\logo.svg" >nul
copy /Y "%SOURCE_PLUGIN%\dist\server.cjs" "%TARGET_DIR%\dist\server.cjs" >nul
copy /Y "%SOURCE_PLUGIN%\dist\app.html" "%TARGET_DIR%\dist\app.html" >nul
if exist "%SOURCE_PLUGIN%\dist\hud.html" copy /Y "%SOURCE_PLUGIN%\dist\hud.html" "%TARGET_DIR%\dist\hud.html" >nul
if exist "%SOURCE_PLUGIN%\bin\verify.mjs" copy /Y "%SOURCE_PLUGIN%\bin\verify.mjs" "%TARGET_DIR%\bin\verify.mjs" >nul
if exist "%SOURCE_PLUGIN%\skills\model-usage-setup\SKILL.md" copy /Y "%SOURCE_PLUGIN%\skills\model-usage-setup\SKILL.md" "%TARGET_DIR%\skills\model-usage-setup\SKILL.md" >nul
echo    [OK] 檔案與內建 Skill 複製完成！

echo.
echo 3^) 執行插件啟動自我檢測...
echo {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"installer","version":"1.0"}}} | node "%TARGET_DIR%\dist\server.cjs" | findstr /C:"serverInfo" >nul
if errorlevel 1 (
  echo [錯誤] 插件自我檢測未通過，請確認 Node.js 為 18 以上版本。
  echo.
  if /I not "%~1"=="--silent" pause
  exit /b 1
)
echo    [OK] 插件伺服器自我檢測通過！

where agy >nul 2>nul
if not errorlevel 1 (
  agy plugin enable model-usage >nul 2>nul
) else if exist "%LOCALAPPDATA%\agy\bin\agy.exe" (
  "%LOCALAPPDATA%\agy\bin\agy.exe" plugin enable model-usage >nul 2>nul
)

echo.
if exist "%TARGET_DIR%\bin\verify.mjs" (
  node "%TARGET_DIR%\bin\verify.mjs"
)

echo.
echo ==================================================
echo   安裝成功！現在就可以使用 Model Usage 了！
echo ==================================================
echo.
echo 怎麼打開介面？
echo   * 邊對話邊看：打開 Antigravity，點擊右側邊欄上方的「+」-^> 選「Model Usage」
echo   * 全頁儀表板：直接點擊左側邊欄的「Model Usage」
echo.
echo （若沒立刻看到，請重新開啟一次 Antigravity 即可）
echo.
if /I not "%~1"=="--silent" pause
