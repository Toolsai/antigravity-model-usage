# ⚡ VEKTOR // AI Agent 用量監控中心

> 專為 **Antigravity 2.0** 與重度 AI 開發者打造的**多 Agent 額度監控儀表板 ＋ macOS 桌面懸浮小窗**。
> 不用再每次翻進設定頁查額度，一眼掌握所有 AI 工具的剩餘容量、重置倒數與背景任務狀態！

[![Version](https://img.shields.io/badge/version-v2.7.0-5ef2b6?style=flat-square&labelColor=0f0e14)](https://github.com/Toolsai/antigravity-model-usage/releases/latest)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-60a5fa?style=flat-square&labelColor=0f0e14)](#三種超簡單安裝方式)
[![Zero Dependency](https://img.shields.io/badge/install-Zero%20npm%20install-c084fc?style=flat-square&labelColor=0f0e14)](#三種超簡單安裝方式)

👉 **[點此直接下載最新版 v2.7.0 安裝壓縮檔（GitHub Releases）](https://github.com/Toolsai/antigravity-model-usage/releases/latest)**

![VEKTOR AI Agent 用量監控中心總覽](docs/images/hero-preview.png)

---

## 🎯 這個工具能幫你解決什麼問題？

* **不用再反覆點開設定查額度**：把 **Antigravity（Gemini / Claude & GPT）**、**OpenAI Codex**、**Claude Code**、**Gemini CLI**、**Grok CLI** 整合在同一個畫面，點擊上方卡片即可雙向同步篩選下方模型與對話數據。
* **算清你真正用掉多少等價 API 成本（🆕 v2.7.0）**：依據各模型公開 API 單價（區分**新輸入 / 快取命中折扣價 / 輸出與思考**），自動算出**每個平台、每個模型、每場對話**的等價 API 費用與 **Cache 快取幫你省下的金額**，並內建 **HKD / USD / TWD / CNY / JPY** 一鍵即時匯率換算！
* **直連官方真實數據，不再靠猜**：搭配官方 **Antigravity CLI（`agy`）** 與 **Codex 官方紀錄**，直接顯示綠色 **`OFFICIAL LIVE`** 官方真實剩餘額度（沒裝 `agy` 也會自動切換本機日誌演算法，完全不報錯）。
* **多開任務不漏接**：桌面懸浮小窗即時顯示各個 Agent 有幾個任務**正在跑（`▶`）**、幾個**剛完成未讀（`●`）**，滑鼠移過去就能一鍵標記已讀或摺疊隱藏。
* **三個入口同步聯動**：**Antigravity 左側邊欄獨立圖示**、**macOS 桌面懸浮小窗**、**頂部 Menu Bar** 共用同一份設定，開關 Agent 或刷新數據三邊同步！

---

## 🖥️ 介面與小工具展示

### 1. 完整 VEKTOR 互動儀表板（內建於 Antigravity 左側「Plugins」下方）

![完整 VEKTOR 用量儀表板](docs/images/dashboard-ui.png)

* **6 大平台額度與成本卡片**：弧形海報帶 / 方格檢視自由切換，每張卡直接顯示該平台的等價 API 金額，點擊任意卡片同步篩選下方數據，再點一次展開模型詳情。
* **逐模型成本拆解 & 平台對比條**：支援切換 `5H / 24H / 7D / 30D / ALL`、`HKD / USD / TWD / CNY / JPY` 匯率換算與 `BY COST / BY TOKENS` 排序，一目了然每個模型花掉多少等價美金／港幣與快取省費。
* **內建 `RATES` / `DIAG` / `AGENTS` / `CALIBRATE`**：點 `RATES` 隨時查閱所有模型 API 單價與計價公式，遇到環境問題點 `DIAG` 一眼找出原因。

---

### 2. macOS 桌面懸浮小窗 & 頂部選單列（Menu Bar）

![桌面懸浮小窗與選單列展示](docs/images/floating-hud.png)

* **全局滑鼠懸浮感應**：無論你正在瀏覽器、終端機或剪片，不用切換視窗，滑鼠移過膠囊立刻展開詳情，移開自動收合。
* **隨時一鍵強刷（`↻`）**：剛跑完大任務想看這一秒最新餘額？點一下小窗上的 `↻` 立即向官方重新同步。
* **極度輕巧不干擾**：可任意拖曳貼齊螢幕左右角落，選單列也支援「**只在開啟 AI 工具時顯示**」與「**開機自動啟動**」。

---

## 🚀 三種超簡單安裝方式

> **前置需求**：只需要電腦已安裝 **Node.js 18+**（[nodejs.org](https://nodejs.org/) 下載 LTS 即可），**完全不需要 `npm install`**！

### 方式一：交給你的 Antigravity 自動裝好（最推薦 ⭐）

1. 到 **[Releases 最新版本](https://github.com/Toolsai/antigravity-model-usage/releases/latest)** 下載 **`antigravity-model-usage-v2.7.0.zip`**。
2. 直接把 ZIP 拖進 **Antigravity 2.0** 對話框，貼上以下指令即可：

```text
請幫我完整安裝我上傳的 VEKTOR Model Usage（v2.7.0）監控套件：
1. 請先完整解壓縮 ZIP，並閱讀裡面的 `plugin/skills/model-usage-setup/SKILL.md`，嚴格按裡面全部 4 個階段執行。
2. 請在沙盒外執行安裝腳本（Mac/Linux 執行 `install.sh`，Windows 執行 `Install-Windows.bat --silent`）。
3. 請引導我安裝並登入官方 Antigravity CLI（`agy`），讓儀表板能直連官方真實剩餘額度。
4. 請透過 `agy plugin enable model-usage` 及呼叫 `GetAllPlugins '{}'` + `RefreshMcpServers '{}'` 註冊 Antigravity 左側「Plugins」下方的 `Model Usage` 圖示。
5. 最後請執行 `node ~/.gemini/config/plugins/model-usage/bin/verify.mjs` 並把 8 點驗收報告貼給我確認。
```

> 套件內建了專用的 **`model-usage-setup` 安裝 Skill** 與 **`verify.mjs` 8 點驗收腳本**，會自動確保側邊欄入口與官方 CLI 直連都確實裝好！

---

### 方式二：下載解壓後，雙擊一鍵安裝

* **macOS**：解壓 ZIP 後雙擊 **`Install-Mac.command`**（若 macOS 提示未驗證開發者，請右鍵 →「打開」）。會自動安裝 Antigravity 插件與 `~/Applications/AI Usage HUD.app` 並立刻啟動懸浮小窗！
* **Windows**：解壓 ZIP 後雙擊 **`Install-Windows.bat`**（自動安裝 Antigravity 插件並綁定本機 Node 路徑）。

---

### 方式三：終端機一行安裝（macOS / Linux）

```bash
git clone https://github.com/Toolsai/antigravity-model-usage.git && sh antigravity-model-usage/install.sh
```

---

## ❓ 常見問題

<details>
<summary><b>1. 如何啟用 Google 官方「OFFICIAL LIVE」真實剩餘額度？</b></summary>

安裝官方 **Antigravity CLI（`agy`）** 並在終端機登入一次與 Antigravity 2.0 **同一個 Google 帳號**即可自動生效：

```bash
# macOS / Linux 安裝官方 agy CLI
curl -fsSL https://antigravity.google/cli/install.sh | bash

# 打開並完成 Google 登入（登入後按兩次 Ctrl+D 退出即可）
agy
```

> Windows 可在 PowerShell 執行：`irm https://antigravity.google/cli/install.ps1 | iex`

</details>

<details>
<summary><b>2. 安裝後左側邊欄「Plugins」下方還沒看到 Model Usage 圖示？</b></summary>

全新電腦第一次安裝時，請將 Antigravity **完全退出（Mac 按 `Cmd + Q`）後重新開啟一次**，左側邊欄就會顯示獨立的 **Model Usage** 圖示；右側輔助欄按 **`+`** 也能開啟。

</details>

<details>
<summary><b>3. 如何完整移除？</b></summary>

* **macOS**：雙擊 **`Uninstall-Mac.command`**（或執行 `sh uninstall.sh`）
* **Windows**：雙擊 **`Uninstall-Windows.bat`**

</details>
