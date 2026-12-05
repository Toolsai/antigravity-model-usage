#!/usr/bin/env node
/**
 * VEKTOR // AI Agent 用量監控中心（v2.5.0）自動化 8 點安裝驗收腳本
 * ------------------------------------------------------------------
 * 為什麼需要這個腳本？
 * 過去 AI 幫朋友安裝完常常漏掉某個環節（例如沒清 quarantine、沒綁定 node 絕對路徑、
 * 沒觸發 Antigravity 註冊側邊欄入口、或沒登入 agy CLI），卻直接回報「安裝完成」。
 * 本腳本用機器客觀檢查全部 8 個關鍵條件，讓 AI 無法偷懶，任何缺漏都會精準指出修復步驟！
 *
 * 使用方式：
 *   node verify.mjs                        # 標準本機完整驗收
 *   node verify.mjs --json                 # 輸出 JSON 供程式或測試腳本判讀
 *   node verify.mjs --plugin-dir <路徑>    # 指定測試用插件目錄（Clean-room 測試用）
 *   node verify.mjs --skip-live            # 跳過本機 Antigravity 活體註冊與 agy 登入檢查（沙盒測試用）
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn, spawnSync } from 'node:child_process';

const HOME = os.homedir();
const argv = process.argv.slice(2);

function getFlag(name, fallback = null) {
  const idx = argv.indexOf(name);
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) {
    return argv[idx + 1];
  }
  return fallback;
}

const jsonMode = argv.includes('--json');
const skipLive = argv.includes('--skip-live');
const pluginDir = path.resolve(
  getFlag('--plugin-dir') || path.join(HOME, '.gemini', 'config', 'plugins', 'model-usage')
);
const appsDir = path.resolve(getFlag('--apps-dir') || path.join(HOME, 'Applications'));
const hudAppPath = path.join(appsDir, 'AI Usage HUD.app');

const results = [];

function addResult(id, label, status, detail, fix = '') {
  results.push({ id, label, status, detail, fix });
}

function findAgyBin() {
  const candidates = [];
  if (process.env.AGY_BIN) candidates.push(process.env.AGY_BIN);
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
    candidates.push(
      path.join(localApp, 'agy', 'bin', 'agy.exe'),
      path.join(localApp, 'antigravity', 'agy.exe'),
      path.join(HOME, '.local', 'bin', 'agy.exe')
    );
  } else {
    candidates.push(
      path.join(HOME, '.local', 'bin', 'agy'),
      '/opt/homebrew/bin/agy',
      '/usr/local/bin/agy',
      path.join(HOME, '.gemini', 'antigravity', 'bin', 'agy'),
      '/usr/bin/agy'
    );
  }
  for (const c of candidates) {
    if (!c) continue;
    try {
      if (process.platform === 'win32') {
        if (fs.existsSync(c)) return c;
      } else {
        fs.accessSync(c, fs.constants.X_OK);
        return c;
      }
    } catch {}
  }
  return null;
}

function isExecutable(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  if (process.platform === 'win32') return true;
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// 檢查 1：plugin.json、logo 與內建 Skill 完整度
let manifest = null;
try {
  const pPath = path.join(pluginDir, 'plugin.json');
  if (!fs.existsSync(pPath)) {
    addResult(
      'plugin_manifest',
      '插件清單與檔案完整度',
      'FAIL',
      `找不到 ${pPath}`,
      '請在沙盒外重新執行 install.sh（或 Install-Windows.bat）。'
    );
  } else {
    manifest = JSON.parse(fs.readFileSync(pPath, 'utf8'));
    const hasLogo = fs.existsSync(path.join(pluginDir, 'assets', 'logo.svg'));
    const hasSkill = fs.existsSync(
      path.join(pluginDir, 'skills', 'model-usage-setup', 'SKILL.md')
    );
    if (manifest.name === 'model-usage' && hasLogo && hasSkill) {
      addResult(
        'plugin_manifest',
        '插件清單與檔案完整度',
        'PASS',
        `model-usage v${manifest.version || '未知'}（logo.svg ✓、內建安裝 Skill ✓）`
      );
    } else {
      addResult(
        'plugin_manifest',
        '插件清單與檔案完整度',
        'FAIL',
        `檔案不完整（name=${manifest.name}, logo=${hasLogo}, skill=${hasSkill}）`,
        '請重新完整解壓最新版 ZIP 並在沙盒外執行 install.sh。'
      );
    }
  }
} catch (err) {
  addResult(
    'plugin_manifest',
    '插件清單與檔案完整度',
    'FAIL',
    `無法解析 plugin.json：${err.message}`,
    '請重新執行 install.sh 覆蓋安裝。'
  );
}

// 檢查 2：mcp_config.json 是否已綁定實測可用的 Node.js 絕對路徑（非 /bin/sh）與 dist 檔案
let nodeCommand = null;
const serverFile = path.join(pluginDir, 'dist', 'server.cjs');
const appHtml = path.join(pluginDir, 'dist', 'app.html');
const hudHtml = path.join(pluginDir, 'dist', 'hud.html');
try {
  const mcpPath = path.join(pluginDir, 'mcp_config.json');
  if (!fs.existsSync(mcpPath)) {
    addResult(
      'mcp_config_node',
      'MCP 設定與 Node.js 絕對路徑綁定',
      'FAIL',
      `找不到 ${mcpPath}`,
      '請在沙盒外執行 install.sh 產生 mcp_config.json。'
    );
  } else {
    const mcpCfg = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
    const srv = mcpCfg?.mcpServers?.['model-usage'];
    nodeCommand = srv?.command || null;
    const isDirectNode =
      Boolean(nodeCommand) &&
      path.isAbsolute(nodeCommand) &&
      !nodeCommand.endsWith('/sh') &&
      !nodeCommand.endsWith('/bash') &&
      isExecutable(nodeCommand);
    const hasDist =
      fs.existsSync(serverFile) && fs.existsSync(appHtml) && fs.existsSync(hudHtml);

    if (isDirectNode && hasDist) {
      addResult(
        'mcp_config_node',
        'MCP 設定與 Node.js 絕對路徑綁定',
        'PASS',
        `直接綁定 Node：${nodeCommand}（server.cjs / app.html / hud.html ✓）`
      );
    } else {
      addResult(
        'mcp_config_node',
        'MCP 設定與 Node.js 絕對路徑綁定',
        'FAIL',
        `command=${nodeCommand}（isDirectNode=${isDirectNode}, hasDist=${hasDist}）`,
        'mcp_config.json 必須直接綁定本機可執行的 Node.js 絕對路徑，請在沙盒外重新執行 install.sh。'
      );
    }
  }
} catch (err) {
  addResult(
    'mcp_config_node',
    'MCP 設定與 Node.js 絕對路徑綁定',
    'FAIL',
    `讀取 mcp_config.json 失敗：${err.message}`,
    '請重新執行 install.sh。'
  );
}

// 檢查 3：實際啟動 server.cjs 進行 MCP stdio 握手，驗證左側邊欄（global）與右側欄（aux_pane）入口宣告
if (nodeCommand && isExecutable(nodeCommand) && fs.existsSync(serverFile)) {
  const reqPayload =
    [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'verify-script', version: '2.5.0' },
        },
      }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    ].join('\n') + '\n';

  const res = spawnSync(nodeCommand, [serverFile], {
    input: reqPayload,
    encoding: 'utf8',
    timeout: 10_000,
  });

  const lines = String(res.stdout || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  let toolsResp = null;
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj.id === 2 && obj.result?.tools) toolsResp = obj.result.tools;
    } catch {}
  }

  const openTool = Array.isArray(toolsResp)
    ? toolsResp.find((t) => t.name === 'open_model_usage')
    : null;
  const entrypoints = openTool?._meta?.['com.google.antigravity/ui']?.entrypoints || [];
  const hasGlobal = entrypoints.some((e) => e.type === 'global' && e.title === 'Model Usage');
  const hasAux = entrypoints.some((e) => e.type === 'aux_pane' && e.title === 'Model Usage');
  const hasUiUri = openTool?._meta?.ui?.resourceUri === 'ui://model-usage/app.html';

  if (hasGlobal && hasAux && hasUiUri) {
    addResult(
      'mcp_sidebar_entrypoints',
      'MCP 伺服器握手與左側邊欄入口宣告',
      'PASS',
      '已驗證 open_model_usage 宣告 global（左側「Plugins」下方）+ aux_pane（右側「+」選單）入口'
    );
  } else {
    addResult(
      'mcp_sidebar_entrypoints',
      'MCP 伺服器握手與左側邊欄入口宣告',
      'FAIL',
      `握手異常（hasGlobal=${hasGlobal}, hasAux=${hasAux}, hasUiUri=${hasUiUri}）`,
      '請確認 Node.js >= 18 且 dist/server.cjs 未損毀，重新執行 install.sh。'
    );
  }
} else {
  addResult(
    'mcp_sidebar_entrypoints',
    'MCP 伺服器握手與左側邊欄入口宣告',
    'FAIL',
    '缺少可執行的 Node.js 或 server.cjs，無法測試 MCP 握手',
    '請先修復 MCP 設定與 Node.js 路徑。'
  );
}

// 檢查 4：macOS quarantine 隔離屬性是否已徹底清除
if (process.platform === 'darwin') {
  try {
    const qPlugin = execFileSync('xattr', ['-r', pluginDir], { encoding: 'utf8' });
    const hasQPlugin = qPlugin.includes('com.apple.quarantine');
    let hasQHud = false;
    if (fs.existsSync(hudAppPath)) {
      const qHud = execFileSync('xattr', ['-r', hudAppPath], { encoding: 'utf8' });
      hasQHud = qHud.includes('com.apple.quarantine');
    }
    if (!hasQPlugin && !hasQHud) {
      addResult(
        'macos_quarantine',
        'macOS 隔離鎖（Quarantine）清除狀態',
        'PASS',
        '插件目錄與 AI Usage HUD.app 皆已解除 macOS 隔離屬性'
      );
    } else {
      addResult(
        'macos_quarantine',
        'macOS 隔離鎖（Quarantine）清除狀態',
        'FAIL',
        `仍殘留 quarantine（plugin=${hasQPlugin}, hud=${hasQHud}）`,
        `請執行：xattr -dr com.apple.quarantine "${pluginDir}" "${hudAppPath}"`
      );
    }
  } catch (err) {
    addResult(
      'macos_quarantine',
      'macOS 隔離鎖（Quarantine）清除狀態',
      'WARN',
      `無法讀取 xattr：${err.message}`
    );
  }
} else {
  addResult(
    'macos_quarantine',
    'macOS 隔離鎖（Quarantine）清除狀態',
    'PASS',
    '非 macOS 環境，無需處理'
  );
}

// 檢查 5：官方 Antigravity CLI（agy）安裝與官方嚴格驗證
const agyBin = findAgyBin();
if (!agyBin) {
  addResult(
    'agy_cli_installed',
    'Antigravity CLI（agy）安裝與官方插件驗證',
    skipLive ? 'WARN' : 'ACTION_NEEDED',
    '尚未偵測到 agy CLI（無法直連 Google 官方真實額度）',
    process.platform === 'win32'
      ? '請於 PowerShell 執行：irm https://antigravity.google/cli/install.ps1 | iex'
      : '請於沙盒外執行：curl -fsSL https://antigravity.google/cli/install.sh | bash'
  );
} else {
  let agyVer = '未知';
  try {
    agyVer = execFileSync(agyBin, ['--version'], { encoding: 'utf8', timeout: 8000 }).trim();
  } catch {}

  let strictFindings = null;
  try {
    const vOut = execFileSync(agyBin, ['plugin', 'validate', pluginDir, '--strict', '--json'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    const vJson = JSON.parse(vOut);
    strictFindings = Array.isArray(vJson.findings) ? vJson.findings.length : 0;
  } catch {
    strictFindings = -1;
  }

  let enabledInList = true;
  if (!skipLive) {
    try {
      const lOut = execFileSync(agyBin, ['plugin', 'list', '--json'], {
        encoding: 'utf8',
        timeout: 10_000,
      });
      const list = JSON.parse(lOut);
      const item = Array.isArray(list) ? list.find((p) => p.name === 'model-usage') : null;
      enabledInList = Boolean(item && item.enabled !== false);
    } catch {
      enabledInList = false;
    }
  }

  if (strictFindings === 0 && enabledInList) {
    addResult(
      'agy_cli_installed',
      'Antigravity CLI（agy）安裝與官方插件驗證',
      'PASS',
      `agy v${agyVer} (${agyBin}) · strict 驗證 0 錯誤 · 插件已啟用`
    );
  } else if (strictFindings === 0 && !enabledInList) {
    addResult(
      'agy_cli_installed',
      'Antigravity CLI（agy）安裝與官方插件驗證',
      'FAIL',
      `agy v${agyVer} 已安裝，但 model-usage 尚未在插件清單啟用`,
      `請執行：${agyBin} plugin enable model-usage`
    );
  } else {
    addResult(
      'agy_cli_installed',
      'Antigravity CLI（agy）安裝與官方插件驗證',
      'WARN',
      `agy v${agyVer} (${agyBin}) · validate 回傳狀態=${strictFindings}`,
      `請執行 ${agyBin} plugin validate "${pluginDir}" --strict 檢查細節。`
    );
  }
}

function callMcpServerTool(nodeBin, srvFile, toolName, toolArgs, timeoutMs = 35_000) {
  return new Promise((resolve) => {
    const child = spawn(nodeBin, [srvFile], { stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {}
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed);
          if (obj.id === 3) {
            finish(obj.result || null);
            return;
          }
        } catch {}
      }
    });
    child.on('error', () => finish(null));
    child.on('close', () => finish(null));

    const reqs = [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'verify-e2e', version: '2.5.0' },
        },
      }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: toolName, arguments: toolArgs },
      }),
    ];
    // 保持 stdin 開啟直到收到 id=3 的非同步回覆，避免 MCP StdioServerTransport 提早因 EOF 關閉
    child.stdin.write(reqs.join('\n') + '\n');
  });
}

// 檢查 6：agy usage --json 官方真實額度直連 + 端對端驗證儀表板是否成功讀取官方數據
if (skipLive) {
  addResult(
    'agy_cli_official_quota',
    '官方即時額度直連（agy usage --json）',
    'PASS',
    '（Clean-room 模式已略過活體登入驗證）'
  );
} else if (!agyBin) {
  addResult(
    'agy_cli_official_quota',
    '官方即時額度直連（agy usage --json）',
    'ACTION_NEEDED',
    '尚未安裝 agy CLI，目前僅能以本機日誌推算',
    '請先安裝 agy CLI 並在終端機執行 agy 完成登入。'
  );
} else {
  const uRes = spawnSync(agyBin, ['usage', '--json'], {
    encoding: 'utf8',
    timeout: 32_000,
  });
  const rawOut = `${uRes.stdout || ''}`;
  const rawErr = `${uRes.stderr || ''}`;
  let uJson = null;
  try {
    uJson = JSON.parse(rawOut.trim());
  } catch {}

  const groups = uJson?.command?.data?.groups;
  if (uJson?.status === 'SUCCESS' && Array.isArray(groups) && groups.length > 0) {
    const summaryParts = [];
    for (const g of groups) {
      for (const b of g.buckets || []) {
        if (b.id === 'gemini-5h') {
          summaryParts.push(`Gemini 5h=${Math.round(b.remaining_fraction * 100)}%`);
        } else if (b.id === '3p-5h') {
          summaryParts.push(`Claude/GPT 5h=${Math.round(b.remaining_fraction * 100)}%`);
        }
      }
    }

    // 進一步用 server.cjs 非同步實跑一次 get_usage_data(force: true)，100% 證明端對端成功讀取官方數據！
    let e2eOfficial = false;
    if (nodeCommand && fs.existsSync(serverFile)) {
      const toolRes = await callMcpServerTool(
        nodeCommand,
        serverFile,
        'get_usage_data',
        { range: '24h', force: true },
        35_000
      );
      e2eOfficial = Boolean(
        toolRes?.structuredContent?.quotas?.antigravityGemini?.window5h?.isOfficial
      );
    }

    if (e2eOfficial) {
      addResult(
        'agy_cli_official_quota',
        '官方即時額度直連（agy usage --json）',
        'PASS',
        `端對端驗證成功！儀表板已直連 OFFICIAL LIVE（${summaryParts.join(' · ')}）`
      );
    } else {
      addResult(
        'agy_cli_official_quota',
        '官方即時額度直連（agy usage --json）',
        'WARN',
        `agy 本身可讀（${summaryParts.join(' · ')}），但 server.cjs 端對端測試未回傳 isOfficial=true`,
        '請檢查 server.cjs 版本是否為 v2.5.0 並重新執行 install.sh。'
      );
    }
  } else if (`${rawOut} ${rawErr}`.toLowerCase().includes('please sign in')) {
    addResult(
      'agy_cli_official_quota',
      '官方即時額度直連（agy usage --json）',
      'ACTION_NEEDED',
      'agy CLI 已安裝，但尚未登入 Google 帳號（或在沙盒內無法存取鑰匙圈）',
      '請引導使用者打開終端機執行 `agy`，登入與 Antigravity 同一個 Google 帳號後按 Ctrl+D 退出，再重新驗證。'
    );
  } else {
    addResult(
      'agy_cli_official_quota',
      '官方即時額度直連（agy usage --json）',
      'FAIL',
      `無法取得官方額度：${(rawErr || rawOut || '未知錯誤').trim().slice(0, 140)}`,
      '請確認在沙盒外執行，並檢查網路連線與 agy 登入狀態。'
    );
  }
}

// 檢查 7：Antigravity 2.0 桌面 App 版本與左側邊欄 MCP 註冊狀態（open_model_usage.json）
if (skipLive) {
  addResult(
    'antigravity_sidebar_registered',
    'Antigravity 左側邊欄插件註冊狀態',
    'PASS',
    '（Clean-room 模式已略過活體註冊檢查）'
  );
} else {
  let appVer = null;
  if (process.platform === 'darwin' && fs.existsSync('/Applications/Antigravity.app/Contents/Info.plist')) {
    try {
      appVer = execFileSync(
        'defaults',
        ['read', '/Applications/Antigravity.app/Contents/Info.plist', 'CFBundleShortVersionString'],
        { encoding: 'utf8' }
      ).trim();
    } catch {}
  }

  const mcpRegFile = path.join(
    HOME,
    '.gemini',
    'antigravity',
    'mcp',
    'model-usage_model-usage',
    'open_model_usage.json'
  );
  const regExists =
    fs.existsSync(mcpRegFile) &&
    fs.readFileSync(mcpRegFile, 'utf8').includes('open_model_usage');

  if (regExists) {
    addResult(
      'antigravity_sidebar_registered',
      'Antigravity 左側邊欄插件註冊狀態',
      'PASS',
      `已由 Antigravity 成功載入註冊（App 版本：${appVer || '已偵測'} · open_model_usage.json ✓）`
    );
  } else {
    const isOldV1 = appVer && appVer.startsWith('1.');
    addResult(
      'antigravity_sidebar_registered',
      'Antigravity 左側邊欄插件註冊狀態',
      isOldV1 ? 'FAIL' : 'ACTION_NEEDED',
      isOldV1
        ? `偵測到舊版 Antigravity (${appVer})，舊版不支援 2.0 左側邊欄獨立插件入口`
        : `尚未找到 ${mcpRegFile}（Antigravity 尚未載入新插件）`,
      isOldV1
        ? '請升級至 Antigravity 2.0 桌面 App。'
        : '請在沙盒外依序呼叫 GetAllPlugins \'{}\' 與 RefreshMcpServers \'{}\'，若仍未出現請按 Cmd+Q 完全退出並重開 Antigravity 2.0！'
    );
  }
}

// 檢查 8：macOS 桌面懸浮小窗 App（AI Usage HUD.app）
if (process.platform === 'darwin') {
  const hudBin = path.join(hudAppPath, 'Contents', 'MacOS', 'AIUsageHUD');
  if (isExecutable(hudBin)) {
    addResult(
      'macos_hud_app',
      'macOS 桌面懸浮小窗 & Menu Bar',
      'PASS',
      `已安裝於 ${hudAppPath}`
    );
  } else {
    addResult(
      'macos_hud_app',
      'macOS 桌面懸浮小窗 & Menu Bar',
      'FAIL',
      `找不到可執行的 ${hudBin}`,
      '請確認 ZIP 內含 macos/AI Usage HUD.app 並在沙盒外重新執行 install.sh。'
    );
  }
} else {
  addResult(
    'macos_hud_app',
    'macOS 桌面懸浮小窗 & Menu Bar',
    'PASS',
    '非 macOS 環境，使用 Antigravity 內建儀表板即可'
  );
}

const hasFail = results.some((r) => r.status === 'FAIL');
const hasAction = results.some((r) => r.status === 'ACTION_NEEDED');
const overall = hasFail ? 'FAIL' : hasAction ? 'ACTION_NEEDED' : 'PASS';

if (jsonMode) {
  console.log(JSON.stringify({ version: '2.5.0', overall, pluginDir, results }, null, 2));
} else {
  console.log('========================================================');
  console.log('  🩺 VEKTOR Model Usage v2.5.0 嚴格 8 點驗收報告');
  console.log('========================================================');
  for (const r of results) {
    const icon =
      r.status === 'PASS'
        ? '✅'
        : r.status === 'ACTION_NEEDED'
          ? '⏳'
          : r.status === 'WARN'
            ? '⚠️ '
            : '❌';
    console.log(`${icon} [${r.status}] ${r.label}`);
    console.log(`   └─ ${r.detail}`);
    if (r.fix) {
      console.log(`   👉 處理方式：${r.fix}`);
    }
  }
  console.log('--------------------------------------------------------');
  console.log(`總結狀態：${overall}`);
  console.log('========================================================');
}

process.exit(overall === 'PASS' ? 0 : overall === 'ACTION_NEEDED' ? 2 : 1);
