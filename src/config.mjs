import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { DEFAULT_CURRENCY, VALID_CURRENCY_CODES } from './pricing.mjs';

/**
 * 重要可調參數設定區（新手調整指南）
 * ------------------------------------------------------------
 * 1. TOKEN_WEIGHTS（實測驗證最貼近即時消耗的 API 加權比例）：
 *    用途：將不同類型 Token 換算成有效加權單位。
 *      - input（新輸入）：1.0 倍
 *      - cacheRead（快取讀取）：0.1 倍
 *      - output（模型輸出／思考）：5.0 倍
 *    加減影響：
 *      - 調高 cacheRead：長對話高快取時進度條掉得更快。
 *      - 調高 output：長回覆對額度的影響更大。
 *
 * 2. DEFAULT_CONFIG.currency（等價 API 成本顯示幣別）：
 *    用途：控制儀表板與懸浮小窗將 API 美元成本換算成哪一種貨幣顯示（預設 HKD 港幣）。
 *    可選值：'HKD' | 'USD' | 'TWD' | 'CNY' | 'JPY'（也可在儀表板一鍵即時切換）。
 *
 * 3. DEFAULT_CONFIG.pools（各額度池預設滿格容量，單位：百萬加權單位 / M）：
 *    - antigravityGemini：5 小時 10.4M / 每週 36.5M
 *    - antigravityClaude：5 小時 0.76M / 每週 1.51M
 *    - claudeCode：5 小時 1.5M / 每週 10.0M
 *    若你的訂閱方案不同，點右上角「CALIBRATE」對齊一次即永久自動記憶。
 */
export const TOKEN_WEIGHTS = {
  input: 1.0,
  cacheRead: 0.1,
  output: 5.0,
};

export const DEFAULT_CONFIG = {
  version: 3,
  countMode: 'weighted', // 'weighted' | 'non_cache' | 'total'
  currency: DEFAULT_CURRENCY, // 'HKD' | 'USD' | 'TWD' | 'CNY' | 'JPY'
  enabledAgents: {
    antigravity: true,
    codex: true,
    claudeCode: true,
    geminiCli: true,
    grok: true,
  },
  hud: {
    showFloatingPill: true,
    onlyWhenAgentActive: false,
    compactModeInPlugin: false,
    tasksCollapsed: false,
    showTasksInHud: true,
  },
  taskRead: {
    readUpToTs: 0,
    byTaskId: {},
  },
  pools: {
    antigravityGemini: {
      limit5hM: 10.4,
      limit7dM: 36.5,
      anchor5h: null,
      anchor7d: null,
    },
    antigravityClaude: {
      limit5hM: 0.76,
      limit7dM: 1.51,
      anchor5h: null,
      anchor7d: null,
    },
    claudeCode: {
      limit5hM: 1.5,
      limit7dM: 10.0,
      anchor5h: null,
      anchor7d: null,
    },
  },
};

function resolveSettingsFilePath() {
  const arg = process.argv.find((a) => a.startsWith('--data_dir='));
  if (arg) {
    const val = arg.slice('--data_dir='.length).trim();
    if (val) return path.join(val, 'model-usage-settings.json');
  }
  if (process.env.MODEL_USAGE_DATA_DIR) {
    return path.join(process.env.MODEL_USAGE_DATA_DIR, 'model-usage-settings.json');
  }
  return path.join(os.homedir(), '.gemini', 'config', 'model-usage-settings.json');
}

export function getSettingsFilePath() {
  return resolveSettingsFilePath();
}

function clampPositive(val, fallback, minVal = 0.05) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < minVal) return fallback;
  return Math.round(num * 100) / 100;
}

function sanitizeAnchor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pct = Number(raw.officialRemainingPct);
  const used = Number(raw.usedAtCalibration);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;
  if (!Number.isFinite(used) || used < 0) return null;
  return {
    calibratedAt:
      typeof raw.calibratedAt === 'string'
        ? raw.calibratedAt
        : new Date().toISOString(),
    officialRemainingPct: Math.round(pct * 10) / 10,
    usedAtCalibration: used,
    refreshAt: typeof raw.refreshAt === 'string' ? raw.refreshAt : null,
    countMode: typeof raw.countMode === 'string' ? raw.countMode : 'weighted',
  };
}

function sanitizePool(raw, defaults) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    limit5hM: clampPositive(src.limit5hM, defaults.limit5hM, 0.05),
    limit7dM: clampPositive(src.limit7dM, defaults.limit7dM, 0.1),
    anchor5h: sanitizeAnchor(src.anchor5h),
    anchor7d: sanitizeAnchor(src.anchor7d),
  };
}

export function sanitizeConfig(raw = {}) {
  const validModes = ['weighted', 'non_cache', 'total'];
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_CONFIG);
  }

  const agentsSrc =
    raw.enabledAgents && typeof raw.enabledAgents === 'object'
      ? raw.enabledAgents
      : {};
  const hudSrc = raw.hud && typeof raw.hud === 'object' ? raw.hud : {};
  const countMode = validModes.includes(raw.countMode)
    ? raw.countMode
    : DEFAULT_CONFIG.countMode;
  const rawCurr = String(raw.currency || DEFAULT_CONFIG.currency).toUpperCase();
  const currency = VALID_CURRENCY_CODES.includes(rawCurr)
    ? rawCurr
    : DEFAULT_CONFIG.currency;

  const oldGemini = raw.pools?.antigravityGemini || raw.pools?.gemini;
  const oldClaude = raw.pools?.antigravityClaude || raw.pools?.claudeGpt;
  const oldClaudeCode = raw.pools?.claudeCode;

  return {
    version: 3,
    countMode,
    currency,
    enabledAgents: {
      antigravity: agentsSrc.antigravity !== false,
      codex: agentsSrc.codex !== false,
      claudeCode: agentsSrc.claudeCode !== false,
      geminiCli: agentsSrc.geminiCli !== false,
      grok: agentsSrc.grok !== false,
    },
    hud: {
      showFloatingPill: hudSrc.showFloatingPill !== false,
      onlyWhenAgentActive: Boolean(hudSrc.onlyWhenAgentActive),
      compactModeInPlugin: Boolean(hudSrc.compactModeInPlugin),
      tasksCollapsed: Boolean(hudSrc.tasksCollapsed),
      showTasksInHud: hudSrc.showTasksInHud !== false,
    },
    taskRead: {
      readUpToTs: Number.isFinite(Number(raw.taskRead?.readUpToTs))
        ? Number(raw.taskRead.readUpToTs)
        : 0,
      byTaskId:
        raw.taskRead?.byTaskId && typeof raw.taskRead.byTaskId === 'object'
          ? raw.taskRead.byTaskId
          : {},
    },
    pools: {
      antigravityGemini: sanitizePool(oldGemini, DEFAULT_CONFIG.pools.antigravityGemini),
      antigravityClaude: sanitizePool(oldClaude, DEFAULT_CONFIG.pools.antigravityClaude),
      claudeCode: sanitizePool(oldClaudeCode, DEFAULT_CONFIG.pools.claudeCode),
    },
  };
}

export function loadConfig() {
  const filePath = getSettingsFilePath();
  if (!fs.existsSync(filePath)) {
    return structuredClone(DEFAULT_CONFIG);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return sanitizeConfig(parsed);
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function saveConfig(nextConfig) {
  const cleaned = sanitizeConfig({ ...nextConfig, version: 3 });
  const filePath = getSettingsFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(cleaned, null, 2), 'utf8');
  return cleaned;
}
