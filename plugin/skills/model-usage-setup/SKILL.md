---
name: model-usage-setup
description: >-
  Install, configure, verify, and repair the VEKTOR AI Agent Model Usage monitor
  for Antigravity 2.0, including installing and signing into the official
  Antigravity CLI (agy) for live official quota sync, registering the left
  sidebar "Model Usage" icon under Plugins, and running the 8-point automated
  verification script. Use when the user uploads the antigravity-model-usage ZIP,
  asks to install or fix Model Usage, asks why Antigravity quota does not sync,
  or reports that the Model Usage icon is missing below Plugins in the sidebar.
---

# VEKTOR Model Usage 安裝、官方 CLI 直連與側邊欄入口驗收技能（v2.5.0）

本 Skill 專為**全新電腦零失誤安裝**設計。請以「資深工程師陪新手一步步完成」的態度，**嚴格依照以下 4 個階段順序執行**。

> [!IMPORTANT]
> **三條不可違反的安裝鐵則（防止過去新電腦漏裝）**：
> 1. **禁止只裝桌面懸浮小窗就收工**：必須同時完成「① Antigravity 插件安裝 + 左側 `Plugins` 下方 `Model Usage` 圖示註冊」、「② 引導安裝並登入官方 Antigravity CLI（`agy`）實現 Google 官方實時數據直連」、「③ 執行 8 點驗收腳本 `verify.mjs`」。
> 2. **寫入系統目錄、安裝 `agy`、查詢 `agy usage --json` 與通知本機 `localhost` 必須在沙盒外執行**：若遇到沙盒擋下，請走正規權限詢問流程請使用者按「允許」，**不可略過或假裝成功**。
> 3. **未跑完 `verify.mjs` 並核對結果前，禁止向使用者宣稱「已安裝完成」**。

---

## 階段 1：解壓與安裝插件（零依賴，完全不需 `npm install`）

1. **若使用者提供的是 `.zip` 壓縮檔，先完整解壓到暫存資料夾**：
   - **macOS / Linux**：
     ```sh
     rm -rf /tmp/ag-model-usage-install && mkdir -p /tmp/ag-model-usage-install
     unzip -q "<使用者上傳的zip完整路徑>" -d /tmp/ag-model-usage-install
     ```
     套件根目錄為 `/tmp/ag-model-usage-install/antigravity-model-usage`。
   - **Windows (PowerShell)**：
     ```powershell
     Remove-Item -Recurse -Force "$env:TEMP\ag-model-usage-install" -ErrorAction SilentlyContinue
     Expand-Archive -Path "<使用者上傳的zip完整路徑>" -DestinationPath "$env:TEMP\ag-model-usage-install" -Force
     ```
     套件根目錄為 `$env:TEMP\ag-model-usage-install\antigravity-model-usage`。

2. **在沙盒外執行一鍵安裝腳本**（會自動綁定本機 Node.js 絕對路徑至 `mcp_config.json`、清除 macOS `quarantine` 隔離屬性、安裝 `~/Applications/AI Usage HUD.app` 並安裝內建 Skill 與驗收腳本）：
   - **macOS / Linux**：
     ```sh
     sh "<套件根目錄>/install.sh"
     ```
   - **Windows**：
     ```cmd
     "<套件根目錄>\Install-Windows.bat" --silent
     ```

---

## 階段 2：引導安裝並登入官方 Antigravity CLI（`agy`），解鎖 Google 官方真實額度（核心步驟！）

> **為什麼一定要做這一步？**
> 透過官方 **`agy usage --json`**，儀表板能**直接向 Google 官方伺服器讀取 100% 真實的 Gemini / Claude / GPT 剩餘百分比與精確重置倒數**（標示綠色 `OFFICIAL LIVE`），就算電腦沒有 2.0 `transcript.jsonl` 也能精準同步！

1. **檢查本機是否已安裝 `agy` CLI**：
   - **macOS / Linux**：檢查 `~/.local/bin/agy`、`/opt/homebrew/bin/agy`、`/usr/local/bin/agy` 或 `command -v agy`。
   - **Windows**：檢查 `%LOCALAPPDATA%\agy\bin\agy.exe` 或 `where agy`。

2. **若尚未安裝 `agy` CLI，先簡短向使用者說明好處，並在沙盒外執行官方安裝腳本**：
   - **macOS / Linux**（建議先下載再執行，安全清晰）：
     ```sh
     curl -fsSL https://antigravity.google/cli/install.sh -o /tmp/agy-install.sh
     bash /tmp/agy-install.sh
     rm -f /tmp/agy-install.sh
     ```
   - **Windows (PowerShell)**：
     ```powershell
     irm https://antigravity.google/cli/install.ps1 | iex
     ```
   - 驗證版本：`~/.local/bin/agy --version`（或 `agy --version`）。

3. **在沙盒外測試官方額度讀取**：
   ```sh
   ~/.local/bin/agy usage --json
   ```
   （若 `agy` 在其他路徑，請改用該絕對路徑。）

4. **判斷回傳結果（關鍵分支！）**：
   - **情況 A：回傳包含 `"status":"SUCCESS"` 與 `gemini-5h` / `3p-5h`**：
     太好了！官方直連已就緒，直接進入階段 3！
   - **情況 B：回傳 `Please sign in to view account usage`**：
     **請立即暫停並用親切清楚的 3 步驟引導使用者完成一次性登入**：
     > 1. 請打開電腦的 **「終端機（Terminal）」**（Windows 為 PowerShell）。
     > 2. 輸入 **`agy`** 並按 Enter，畫面會打開瀏覽器。
     > 3. 請使用與 **Antigravity 2.0 桌面版同一個 Google 帳號**完成登入，看到 `agy` 互動畫面後按兩次 **`Ctrl + D`** 退出，然後回來跟我說「**登入好了**」！
     - 待使用者回覆「登入好了」後，**務必重新執行** `agy usage --json` 確認回傳 `"status":"SUCCESS"`！
   - **情況 C：使用者明確表示暫時不想安裝或登入 `agy`**：
     尊重使用者意願，明確告知「目前已自動降級為本機日誌加權推算模式，未來隨時安裝登入 `agy` 即可無痛升級官方直連」，然後繼續階段 3。

---

## 階段 3：註冊並驗證 Antigravity 左側邊欄「Plugins」下方 `Model Usage` 入口（絕不可略過！）

1. **用官方 `agy` CLI 嚴格驗證並強制啟用 `model-usage` 插件**（若已安裝 `agy`）：
   ```sh
   ~/.local/bin/agy plugin validate ~/.gemini/config/plugins/model-usage --strict --json
   ~/.local/bin/agy plugin enable model-usage
   ~/.local/bin/agy plugin list --json
   ```
   確認 `findings` 為 `[]` 且 `model-usage` 狀態為 `"enabled": true`。

2. **在沙盒外通知執行中的 Antigravity 重新探索全新插件與重載 MCP 伺服器**：
   > 注意：請求體**必須為 `'{}'`**，絕對不可只填 `{"serverName":"model-usage_model-usage"}`，否則剛安裝好的新插件不會被探索到！
   ```sh
   LS_ADDR="${ANTIGRAVITY_LS_ADDRESS:-localhost:5387}"
   curl -sf -X POST "http://${LS_ADDR}/exa.language_server_pb.LanguageServerService/GetAllPlugins" \
     -H "Content-Type: application/json" \
     -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
     -d '{}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(JSON.stringify((d.plugins||[]).filter(p=>p.name==='model-usage').map(p=>({name:p.name,version:p.version,disabled:Boolean(p.disabled),mcp:(p.mcpServers||[]).map(m=>m.name)})),null,2))"

   curl -sf -X POST "http://${LS_ADDR}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" \
     -H "Content-Type: application/json" \
     -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
     -d '{}'
   sleep 2
   ```
   同時刪除暫存解壓資料夾：`rm -rf /tmp/ag-model-usage-install`。

3. **在沙盒外執行 8 點自動化驗收腳本（最終把關！）**：
   ```sh
   node ~/.gemini/config/plugins/model-usage/bin/verify.mjs
   ```
   * 若有任何一項為 **`FAIL`**：請直接依照腳本印出的 `👉 處理方式` 當場修好，並再跑一次 `verify.mjs` 直到沒有 `FAIL`！
   * 若 `agy_cli_official_quota` 為 **`ACTION_NEEDED`**：回到階段 2 引導使用者完成 `agy` 登入。
   * 若 `antigravity_sidebar_registered` 為 **`ACTION_NEEDED`**：確認是否已於沙盒外執行步驟 2 的兩個 RPC，並在回報中明確提醒使用者按 **`Cmd+Q`**（Windows 為完全結束程式）重開一次 Antigravity 2.0！

---

## 階段 4：向使用者回報驗收結果與最終確認

請用繁體中文簡潔回覆使用者，並**必須包含以下 4 項內容**：

1. **8 點驗收摘要**（明確列出：插件檔案與 Node 綁定、MCP 側邊欄入口宣告、`quarantine` 清除、`agy` 官方直連是否為 `OFFICIAL LIVE`、Antigravity 側邊欄註冊狀態、macOS 桌面懸浮小窗狀態）。
2. **官方插件管理連結**：`[Model Usage](customization://model-usage)`（注意：必須用 `customization://model-usage`，不可用 `plugin://`）。
3. **兩個明確的桌面／側邊欄確認點**：
   - 請查看 **Antigravity 2.0 左側邊欄「Plugins」正下方** 是否已出現獨立的 **`Model Usage`** 圖示？（註：全新電腦第一次安裝時，Electron 左側邊欄有時需要按 **`Cmd+Q` 完全退出並重開一次 Antigravity 2.0** 才會刷新出來！）
   - 請把滑鼠移到右上角懸浮小窗，確認 Gemini / Claude/GPT 是否已顯示綠色 **`OFFICIAL`** 標籤與真實剩餘百分比（若要立即強刷最新官方值，點小窗上的 **`↻`** 即可）。
4. **若使用者有任何異常**：提醒可點開儀表板右上角 **`DIAG` → `COPY REPORT`** 貼上診斷報告，10 秒就能精準定位！
