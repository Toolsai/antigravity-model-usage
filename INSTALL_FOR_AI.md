# Antigravity AI 自動安裝指令書（VEKTOR // AI Agent 用量監控中心 v2.7.0）

> **對象**：接收本套件的 Antigravity Agent。
> 本套件內附正式的自動化安裝技能 **`plugin/skills/model-usage-setup/SKILL.md`** 與 8 點驗收腳本 **`verify.mjs`**。
> **請務必先完整閱讀並嚴格執行 `plugin/skills/model-usage-setup/SKILL.md` 中的全部 4 個階段**，未跑過 `verify.mjs` 驗收前不可宣稱安裝完成！

## 快速流程總覽（詳細規定與分支判斷請見 `plugin/skills/model-usage-setup/SKILL.md`）

1. **階段 1（解壓與安裝・沙盒外執行・零依賴免 `npm install`）**：
   - macOS / Linux：`sh "<套件根目錄>/install.sh"`
   - Windows：`"<套件根目錄>\Install-Windows.bat" --silent`
2. **階段 2（引導安裝並登入官方 Antigravity CLI `agy`・沙盒外執行）**：
   - 若本機無 `agy`：執行官方安裝腳本（Mac/Linux：`curl -fsSL https://antigravity.google/cli/install.sh -o /tmp/agy-install.sh && bash /tmp/agy-install.sh && rm -f /tmp/agy-install.sh`；Windows：`irm https://antigravity.google/cli/install.ps1 | iex`）。
   - 執行 `agy usage --json`：若提示 `Please sign in`，**立刻暫停並引導使用者打開終端機執行 `agy` 完成與 Antigravity 同一個 Google 帳號的登入**，登入完成後重新驗證回傳 `"status":"SUCCESS"`！
3. **階段 3（確保左側「Plugins」下方出現 `Model Usage` 圖示・沙盒外執行）**：
   - 若有 `agy`：執行 `agy plugin validate ~/.gemini/config/plugins/model-usage --strict --json` 與 `agy plugin enable model-usage`。
   - 依序用 **`'{}'`**（不可指定單一 serverName）呼叫 `GetAllPlugins` 與 `RefreshMcpServers`，等待 2 秒。
   - 執行 8 點驗收腳本：`node ~/.gemini/config/plugins/model-usage/bin/verify.mjs`（必須確認 `mcp_sidebar_entrypoints`、`agy_cli_official_quota`、`antigravity_sidebar_registered` 等項目狀態！）。
4. **階段 4（回報與使用者確認）**：
   - 貼出 `verify.mjs` 驗收結果與管理連結 `[Model Usage](customization://model-usage)`。
   - 明確請使用者檢查 Antigravity 左側 **「Plugins」下方**是否有 **`Model Usage`** 圖示（首次安裝若側邊欄還沒刷出，請按 **`Cmd+Q` 完全重開一次 Antigravity 2.0**）以及懸浮小窗是否亮起綠色 **`OFFICIAL`** 標籤！
