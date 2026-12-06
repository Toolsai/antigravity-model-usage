import {
  loadConfig,
  saveConfig,
  DEFAULT_CONFIG,
  TOKEN_WEIGHTS,
} from './config.mjs';
import {
  scanAntigravity,
  scanCodex,
  scanClaudeCode,
  scanGeminiCli,
  scanGrok,
  flushScanCache,
} from './scanners.mjs';
import { getOfficialAntigravityQuota } from './agy-quota.mjs';
import { getOfficialGrokQuota } from './grok-quota.mjs';
import {
  CURRENCIES,
  calculateTokenCost,
  convertUsd,
  formatCurrencyValue,
  getCurrencyInfo,
  roundUsd,
} from './pricing.mjs';

const MAX_CONVERSATIONS_IN_RANKING = 12;
export const DEFAULT_RANGE = '24h';

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const RANGE_MS = {
  '5h': FIVE_HOURS_MS,
  '24h': 24 * 60 * 60 * 1000,
  '7d': SEVEN_DAYS_MS,
  '30d': 30 * 24 * 60 * 60 * 1000,
  all: null,
};

export const AGENT_META = {
  antigravity: { id: 'antigravity', name: 'Antigravity', short: 'AG', color: '#3B82F6' },
  codex: { id: 'codex', name: 'OpenAI Codex', short: 'Codex', color: '#10B981' },
  claudeCode: { id: 'claudeCode', name: 'Claude Code', short: 'CC', color: '#F59E0B' },
  geminiCli: { id: 'geminiCli', name: 'Gemini CLI', short: 'G-CLI', color: '#8B5CF6' },
  grok: { id: 'grok', name: 'Grok CLI', short: 'Grok', color: '#EC4899' },
};

export function formatModelName(rawModel) {
  if (!rawModel || typeof rawModel !== 'string') return 'Unknown Model';
  return rawModel
    .split('-')
    .map((part) => {
      if (/^\d+(\.\d+)?$/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

function classifyAntigravityPool(rawModel) {
  if (!rawModel || typeof rawModel !== 'string' || rawModel === 'unknown') {
    return null;
  }
  return rawModel.toLowerCase().includes('gemini')
    ? 'antigravityGemini'
    : 'antigravityClaude';
}

function computeEventUnits(ev, countMode) {
  const freshIn = (ev.inputTokens || 0) + (ev.cacheWriteTokens || 0);
  if (countMode === 'total') {
    return freshIn + ev.cacheReadTokens + ev.outputTokens;
  }
  if (countMode === 'non_cache') {
    return freshIn + ev.outputTokens;
  }
  return (
    freshIn * TOKEN_WEIGHTS.input +
    ev.cacheReadTokens * TOKEN_WEIGHTS.cacheRead +
    ev.outputTokens * TOKEN_WEIGHTS.output
  );
}

function getBucketKey(date, useHourly) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  if (useHourly) {
    const h = String(date.getHours()).padStart(2, '0');
    return `${m}/${d} ${h}:00`;
  }
  return `${y}-${m}-${d}`;
}

function statusFromPct(remainingPercent) {
  if (remainingPercent <= 15) return 'danger';
  if (remainingPercent <= 40) return 'warning';
  return 'ok';
}

/**
 * 固定週期完全重置演算法（Fixed-Cycle Full Refresh）：
 * 為什麼不能直接用「過去 5 小時滑動視窗（now - 5h）」？
 * 因為 Antigravity 的官方規則是從第一筆呼叫起算 5 小時（或 7 天）後「整批完全歸零重算（Fully Refresh）」。
 * 若用滑動視窗，舊週期結束後仍會把舊週期後半段的大量消耗算進來，導致明明已經重置成 100% 卻卡在 4%！
 * 本函式依時間順序推演週期：遇到超過 cycleStart + windowMs 的事件即開啟全新週期；
 * 若目前時間已超過最後一個週期結束點，代表已重置滿格（回傳空事件陣列，剩餘 100%）。
 */
function extractActiveCycle(events, windowMs, now) {
  if (!events || events.length === 0) {
    return { cycleStart: null, refreshAt: null, events: [] };
  }
  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  let cycleStart = null;
  let cycleEvents = [];

  for (const ev of sorted) {
    if (cycleStart === null || ev.ts >= cycleStart + windowMs) {
      cycleStart = ev.ts;
      cycleEvents = [ev];
    } else {
      cycleEvents.push(ev);
    }
  }

  if (cycleStart === null || now >= cycleStart + windowMs) {
    return { cycleStart: null, refreshAt: null, events: [] };
  }
  return {
    cycleStart,
    refreshAt: cycleStart + windowMs,
    events: cycleEvents,
  };
}

/**
 * 計算單一估算型額度視窗（Antigravity Gemini / Claude & GPT / Claude Code）。
 * 採用固定週期完全重置邏輯 + 支援官方 % 校準錨點（anchor）。
 */
function buildEstimatedWindow(allEvents, windowMs, limitM, anchor, countMode, now) {
  const cycle = extractActiveCycle(allEvents, windowMs, now);
  const events = cycle.events;
  const limitUnits = Math.round(limitM * 1_000_000);
  let calls = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let weightedUnits = 0;

  for (const ev of events) {
    calls += 1;
    inputTokens += ev.inputTokens + (ev.cacheWriteTokens || 0);
    cacheReadTokens += ev.cacheReadTokens;
    outputTokens += ev.outputTokens;
    weightedUnits += computeEventUnits(ev, 'weighted');
  }

  const totalTokens = inputTokens + cacheReadTokens + outputTokens;
  const nonCacheTokens = inputTokens + outputTokens;
  const usedUnits =
    countMode === 'total'
      ? totalTokens
      : countMode === 'non_cache'
        ? nonCacheTokens
        : Math.round(weightedUnits);

  const oldestTs = cycle.cycleStart;
  const refreshAtMs = cycle.refreshAt;
  const refreshAt = refreshAtMs !== null ? new Date(refreshAtMs).toISOString() : null;
  const refreshInMs = refreshAtMs !== null ? Math.max(0, refreshAtMs - now) : null;

  let isCalibratedActive = false;
  let remainingPercent;
  let usedPercent;

  if (anchor && anchor.countMode === countMode) {
    const anchorRefreshMs = anchor.refreshAt ? Date.parse(anchor.refreshAt) : null;
    const anchorCalMs = Date.parse(anchor.calibratedAt);
    const notExpired =
      anchorRefreshMs !== null
        ? now < anchorRefreshMs
        : Number.isFinite(anchorCalMs) && now - anchorCalMs < windowMs;

    if (notExpired) {
      isCalibratedActive = true;
      const deltaUnits = Math.max(0, usedUnits - anchor.usedAtCalibration);
      const deltaPct = limitUnits > 0 ? (deltaUnits / limitUnits) * 100 : 0;
      remainingPercent = Math.max(
        0,
        Math.min(100, Math.round((anchor.officialRemainingPct - deltaPct) * 10) / 10)
      );
      usedPercent = Math.max(0, Math.min(100, Math.round((100 - remainingPercent) * 10) / 10));
    }
  }

  if (!isCalibratedActive) {
    const rawUsedPct = limitUnits > 0 ? (usedUnits / limitUnits) * 100 : 0;
    usedPercent = Math.min(100, Math.round(rawUsedPct * 10) / 10);
    remainingPercent = Math.max(0, Math.round((100 - usedPercent) * 10) / 10);
  }

  return {
    windowMs,
    calls,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens,
    nonCacheTokens,
    weightedUnits: Math.round(weightedUnits),
    usedUnits,
    limitUnits,
    limitM,
    usedPercent,
    remainingPercent,
    isHitLimit: remainingPercent <= 0,
    isCalibrated: isCalibratedActive,
    isOfficial: false,
    status: statusFromPct(remainingPercent),
    oldestEventAt: oldestTs !== null ? new Date(oldestTs).toISOString() : null,
    refreshAt,
    refreshInMs,
  };
}

/**
 * 解析 Codex 官方直接寫在本機 session 中的 rate_limits（完全真實官方剩餘 % 與重置時間）。
 * 若 resets_at 已經過去，代表官方視窗已重置回 100%。
 */
function parseCodexOfficialWindow(slot, now) {
  if (!slot || typeof slot !== 'object') return null;
  const resetMs = Number.isFinite(Number(slot.resets_at))
    ? Number(slot.resets_at) * 1000
    : null;
  const expired = resetMs !== null && now >= resetMs;
  const usedPercent = expired
    ? 0
    : Math.max(0, Math.min(100, Number(slot.used_percent) || 0));
  const remainingPercent = Math.max(0, Math.round((100 - usedPercent) * 10) / 10);
  const windowMinutes = Number(slot.window_minutes) || 0;

  return {
    windowMinutes,
    label:
      windowMinutes >= 1440
        ? `每週剩餘額度（${Math.round(windowMinutes / 1440)} 天）`
        : windowMinutes >= 60
          ? `${Math.round(windowMinutes / 60)} 小時剩餘額度`
          : '即時額度',
    usedPercent,
    remainingPercent,
    isHitLimit: remainingPercent <= 0,
    isOfficial: true,
    status: statusFromPct(remainingPercent),
    refreshAt: !expired && resetMs ? new Date(resetMs).toISOString() : null,
    refreshInMs: !expired && resetMs ? Math.max(0, resetMs - now) : null,
  };
}

/**
 * 將官方 Antigravity CLI（agy usage --json）回傳的真實額度覆蓋至估算視窗：
 * - 保留原本本機掃描得到的 calls / tokens 明細供下方分析使用；
 * - 剩餘百分比與重置倒數直接採用 Google 官方伺服器數值，標記 isOfficial: true；
 * - 若官方重置時間已過（例如跨過重置點但快取尚未背景更新），自動顯示 100% 滿格。
 */
function applyOfficialAntigravityBucket(estimatedWin, officialBucket, now) {
  if (!officialBucket || typeof officialBucket !== 'object') {
    return estimatedWin;
  }
  const resetMs = officialBucket.resetTime ? Date.parse(officialBucket.resetTime) : null;
  const expired = resetMs !== null && Number.isFinite(resetMs) && now >= resetMs;
  const remainingPercent = expired
    ? 100
    : Math.max(0, Math.min(100, Math.round(officialBucket.remainingFraction * 1000) / 10));
  const usedPercent = Math.max(0, Math.min(100, Math.round((100 - remainingPercent) * 10) / 10));

  return {
    ...estimatedWin,
    usedPercent,
    remainingPercent,
    isHitLimit: remainingPercent <= 0,
    isCalibrated: false,
    isOfficial: true,
    status: statusFromPct(remainingPercent),
    refreshAt: !expired && resetMs ? new Date(resetMs).toISOString() : null,
    refreshInMs: !expired && resetMs ? Math.max(0, resetMs - now) : null,
    officialDescription: officialBucket.description || null,
  };
}

/**
 * 掃描所有已偵測與啟用的 AI Agent，並產生：
 * - 各 Agent 偵測狀態與獨立額度池（含 Antigravity 官方 CLI 與 Codex 官方真實限額）
 * - 精簡狀態膠囊（pills）與 macOS 頂部選單列文字（menuBarText）
 * - 可按單一 Agent 或全部 Agent 篩選的詳細 Token、趨勢與對話排行
 */
export async function collectUsageStats(
  range = DEFAULT_RANGE,
  agentFilter = 'all',
  overrideConfig = null,
  options = {}
) {
  const validRange = Object.prototype.hasOwnProperty.call(RANGE_MS, range)
    ? range
    : DEFAULT_RANGE;
  const config = overrideConfig || loadConfig();
  const now = Date.now();
  const rangeCutoffMs = RANGE_MS[validRange] ? now - RANGE_MS[validRange] : null;
  const cutoff5hMs = now - FIVE_HOURS_MS;
  const cutoff7dMs = now - SEVEN_DAYS_MS;

  // 為了計算推算型 7 天額度池（Antigravity / Claude Code），掃描截止時間取目前頁籤與 7 天中較早者；
  // 而 OpenAI Codex 已由最新檔直接讀取官方 rate_limits，只需掃描「目前頁籤與 5h 中較早者」，
  // 可避免重度 Codex 使用者在預設 24H 畫面冷啟動時白掃上 GB 的舊紀錄檔！
  const scanCutoffMs =
    rangeCutoffMs === null ? null : Math.min(rangeCutoffMs, cutoff7dMs);
  const codexCutoffMs =
    rangeCutoffMs === null ? null : Math.min(rangeCutoffMs, cutoff5hMs);
  const useHourly = validRange === '5h' || validRange === '24h';

  // 平行掃描五個本機 AI Agent + 官方 agy / grok CLI 即時額度（互不阻塞，速度快）
  const [agRes, cxRes, ccRes, gcRes, gkRes, agyOfficial, grokOfficial] = await Promise.all([
    scanAntigravity(scanCutoffMs),
    scanCodex(codexCutoffMs),
    scanClaudeCode(scanCutoffMs),
    scanGeminiCli(scanCutoffMs),
    scanGrok(scanCutoffMs),
    getOfficialAntigravityQuota({ force: Boolean(options?.force) }),
    getOfficialGrokQuota({ force: Boolean(options?.force) }),
  ]);
  flushScanCache();

  const rawByAgent = {
    antigravity: agRes,
    codex: cxRes,
    claudeCode: ccRes,
    geminiCli: gcRes,
    grok: gkRes,
  };

  // 建立各 Agent 的額度池事件（傳入 7 天內完整事件，由 buildEstimatedWindow 的固定週期演算法切出正確的當前 5h / 7d 週期）
  const agGemini7d = [];
  const agClaude7d = [];

  for (const ev of agRes.events) {
    if (ev.ts < cutoff7dMs) continue;
    const pool = classifyAntigravityPool(ev.model);
    if (pool === 'antigravityGemini') {
      agGemini7d.push(ev);
    } else if (pool === 'antigravityClaude') {
      agClaude7d.push(ev);
    }
  }

  const cc7d = ccRes.events.filter((e) => e.ts >= cutoff7dMs);

  const pools = config.pools;
  const officialBuckets = agyOfficial?.state === 'live' ? agyOfficial?.data?.buckets : null;
  const agHasOfficial = Boolean(officialBuckets);
  const agEffectiveInstalled = agRes.installed || agHasOfficial;

  const agGeminiQuota = {
    window5h: applyOfficialAntigravityBucket(
      buildEstimatedWindow(
        agGemini7d,
        FIVE_HOURS_MS,
        pools.antigravityGemini.limit5hM,
        pools.antigravityGemini.anchor5h,
        config.countMode,
        now
      ),
      officialBuckets?.gemini5h,
      now
    ),
    window7d: applyOfficialAntigravityBucket(
      buildEstimatedWindow(
        agGemini7d,
        SEVEN_DAYS_MS,
        pools.antigravityGemini.limit7dM,
        pools.antigravityGemini.anchor7d,
        config.countMode,
        now
      ),
      officialBuckets?.gemini7d,
      now
    ),
  };

  const agClaudeQuota = {
    window5h: applyOfficialAntigravityBucket(
      buildEstimatedWindow(
        agClaude7d,
        FIVE_HOURS_MS,
        pools.antigravityClaude.limit5hM,
        pools.antigravityClaude.anchor5h,
        config.countMode,
        now
      ),
      officialBuckets?.claude5h,
      now
    ),
    window7d: applyOfficialAntigravityBucket(
      buildEstimatedWindow(
        agClaude7d,
        SEVEN_DAYS_MS,
        pools.antigravityClaude.limit7dM,
        pools.antigravityClaude.anchor7d,
        config.countMode,
        now
      ),
      officialBuckets?.claude7d,
      now
    ),
  };

  const claudeCodeQuota = {
    window5h: buildEstimatedWindow(
      cc7d,
      FIVE_HOURS_MS,
      pools.claudeCode.limit5hM,
      pools.claudeCode.anchor5h,
      config.countMode,
      now
    ),
    window7d: buildEstimatedWindow(
      cc7d,
      SEVEN_DAYS_MS,
      pools.claudeCode.limit7dM,
      pools.claudeCode.anchor7d,
      config.countMode,
      now
    ),
  };

  const codexPrimary = parseCodexOfficialWindow(cxRes.officialRateLimits?.primary, now);
  const codexSecondary = parseCodexOfficialWindow(cxRes.officialRateLimits?.secondary, now);
  const codexQuota = {
    hasOfficial: Boolean(codexPrimary || codexSecondary),
    updatedAt: cxRes.officialRateLimits?.updatedAt || null,
    planType: cxRes.officialRateLimits?.planType || null,
    creditsBalance: cxRes.officialRateLimits?.credits?.balance
      ? Math.round(Number(cxRes.officialRateLimits.credits.balance) * 100) / 100
      : null,
    primary: codexPrimary,
    secondary: codexSecondary,
    calls5h: cxRes.events.filter((e) => e.ts >= cutoff5hMs).length,
    calls7d: cxRes.events.filter((e) => e.ts >= cutoff7dMs).length,
    tokens7d: cxRes.events
      .filter((e) => e.ts >= cutoff7dMs)
      .reduce((acc, e) => acc + e.inputTokens + (e.cacheWriteTokens || 0) + e.cacheReadTokens + e.outputTokens, 0),
  };

  // 建立簡約懸浮膠囊（pills）與頂部 Menu Bar 顯示項目（只列出「已偵測到且使用者有開啟」的 Agent）
  const pills = [];
  const menuParts = [];

  if (config.enabledAgents.antigravity && agEffectiveInstalled) {
    // 若已透過官方 agy CLI 取得真實額度，就算本機尚未有 2.0 文字日誌也能完整顯示真實百分比
    const noV2Logs =
      !agHasOfficial && (agRes.brainFolderCount || 0) > 0 && (agRes.transcriptCount || 0) === 0;
    const g5 = agGeminiQuota.window5h;
    const g7 = agGeminiQuota.window7d;
    pills.push({
      id: 'ag-gemini',
      agent: 'antigravity',
      short: 'G',
      name: 'Antigravity · Gemini',
      pct: Math.round(g5.remainingPercent),
      secondaryPct: Math.round(g7.remainingPercent),
      primaryLabel: '5h',
      secondaryLabel: '週',
      status: noV2Logs ? 'warning' : g5.status,
      isOfficial: Boolean(g5.isOfficial),
      noV2Logs,
      refreshInMs: g5.refreshInMs,
      refreshAt: g5.refreshAt,
      weeklyRefreshInMs: g7.refreshInMs,
      calls5h: g5.calls,
    });
    menuParts.push(noV2Logs ? 'G:--' : `G:${Math.round(g5.remainingPercent)}%`);

    const c5 = agClaudeQuota.window5h;
    const c7 = agClaudeQuota.window7d;
    pills.push({
      id: 'ag-claude',
      agent: 'antigravity',
      short: 'C',
      name: 'Antigravity · Claude/GPT',
      pct: Math.round(c5.remainingPercent),
      secondaryPct: Math.round(c7.remainingPercent),
      primaryLabel: '5h',
      secondaryLabel: '週',
      status: noV2Logs ? 'warning' : c5.status,
      isOfficial: Boolean(c5.isOfficial),
      noV2Logs,
      refreshInMs: c5.refreshInMs,
      refreshAt: c5.refreshAt,
      weeklyRefreshInMs: c7.refreshInMs,
      calls5h: c5.calls,
    });
    menuParts.push(noV2Logs ? 'C:--' : `C:${Math.round(c5.remainingPercent)}%`);
  }

  if (config.enabledAgents.codex && cxRes.installed && codexQuota.hasOfficial) {
    const mainWin = codexQuota.primary || codexQuota.secondary;
    const subWin = codexQuota.primary && codexQuota.secondary ? codexQuota.secondary : null;
    pills.push({
      id: 'codex',
      agent: 'codex',
      short: 'X',
      name: 'OpenAI Codex',
      pct: Math.round(mainWin.remainingPercent),
      secondaryPct: subWin ? Math.round(subWin.remainingPercent) : null,
      primaryLabel: mainWin.windowMinutes >= 1440 ? '週' : '5h',
      secondaryLabel: subWin ? (subWin.windowMinutes >= 1440 ? '週' : '5h') : null,
      status: mainWin.status,
      isOfficial: true,
      refreshInMs: mainWin.refreshInMs,
      refreshAt: mainWin.refreshAt,
      weeklyRefreshInMs: subWin?.refreshInMs ?? null,
      calls5h: codexQuota.calls5h,
    });
    menuParts.push(`X:${Math.round(mainWin.remainingPercent)}%`);
  }

  if (
    config.enabledAgents.claudeCode &&
    ccRes.installed &&
    (claudeCodeQuota.window7d.calls > 0 || claudeCodeQuota.window7d.isCalibrated)
  ) {
    const cc5 = claudeCodeQuota.window5h;
    const cc7 = claudeCodeQuota.window7d;
    pills.push({
      id: 'claude-code',
      agent: 'claudeCode',
      short: 'CC',
      name: 'Claude Code',
      pct: Math.round(cc5.remainingPercent),
      secondaryPct: Math.round(cc7.remainingPercent),
      primaryLabel: '5h',
      secondaryLabel: '週',
      status: cc5.status,
      isOfficial: false,
      refreshInMs: cc5.refreshInMs,
      refreshAt: cc5.refreshAt,
      weeklyRefreshInMs: cc7.refreshInMs,
      calls5h: cc5.calls,
    });
    menuParts.push(`CC:${Math.round(cc5.remainingPercent)}%`);
  }

  const grokOfficialLive = Boolean(grokOfficial?.state === 'live' && grokOfficial?.data);
  const grokResetMs = grokOfficialLive && grokOfficial.data.resetTime
    ? Date.parse(grokOfficial.data.resetTime)
    : null;
  const grokExpired = grokResetMs !== null && Number.isFinite(grokResetMs) && now >= grokResetMs;
  const grokQuota = {
    hasOfficial: grokOfficialLive,
    updatedAt: grokOfficial?.updatedAt || null,
    planType: grokOfficial?.data?.planType || null,
    remainingPercent: grokOfficialLive
      ? grokExpired
        ? 100
        : grokOfficial.data.remainingPercent
      : null,
    status: grokOfficialLive
      ? statusFromPct(grokExpired ? 100 : grokOfficial.data.remainingPercent)
      : 'ok',
    refreshAt: grokOfficialLive && !grokExpired && grokResetMs ? new Date(grokResetMs).toISOString() : null,
    refreshInMs: grokOfficialLive && !grokExpired && grokResetMs ? Math.max(0, grokResetMs - now) : null,
    calls5h: gkRes.events.filter((e) => e.ts >= cutoff5hMs).length,
    calls7d: gkRes.events.filter((e) => e.ts >= cutoff7dMs).length,
    tokens7d: gkRes.events
      .filter((e) => e.ts >= cutoff7dMs)
      .reduce((acc, e) => acc + e.inputTokens + e.cacheReadTokens + e.outputTokens, 0),
  };

  if (config.enabledAgents.grok && (gkRes.installed || grokOfficialLive) && grokOfficialLive) {
    pills.push({
      id: 'grok',
      agent: 'grok',
      short: 'GK',
      name: 'Grok CLI',
      pct: Math.round(grokQuota.remainingPercent),
      secondaryPct: null,
      primaryLabel: '週',
      secondaryLabel: null,
      status: grokQuota.status,
      isOfficial: true,
      refreshInMs: grokQuota.refreshInMs,
      refreshAt: grokQuota.refreshAt,
      weeklyRefreshInMs: null,
      calls5h: grokQuota.calls5h,
    });
    menuParts.push(`GK:${Math.round(grokQuota.remainingPercent)}%`);
  }

  // 彙整各 Agent 摘要資訊（含該區間的等價 API 成本與快取省下金額，方便前端顯示各平台花費）
  const agents = Object.keys(AGENT_META).map((id) => {
    const res = rawByAgent[id];
    const inRange = res.events.filter(
      (e) => rangeCutoffMs === null || e.ts >= rangeCutoffMs
    );
    let inp = 0;
    let cac = 0;
    let out = 0;
    let costUsd = 0;
    let inputCostUsd = 0;
    let cacheCostUsd = 0;
    let outputCostUsd = 0;
    let cacheSavedUsd = 0;
    for (const e of inRange) {
      const cw = e.cacheWriteTokens || 0;
      inp += e.inputTokens + cw;
      cac += e.cacheReadTokens;
      out += e.outputTokens;
      const c = calculateTokenCost(e.model, e.inputTokens, e.cacheReadTokens, e.outputTokens, id, cw);
      costUsd += c.totalCostUsd;
      inputCostUsd += c.inputCostUsd;
      cacheCostUsd += c.cacheCostUsd;
      outputCostUsd += c.outputCostUsd;
      cacheSavedUsd += c.cacheSavedUsd;
    }
    return {
      ...AGENT_META[id],
      installed:
        id === 'antigravity'
          ? agEffectiveInstalled
          : id === 'grok'
            ? Boolean(res.installed || grokOfficial?.installed)
            : res.installed,
      binaryInstalled: id === 'geminiCli' ? Boolean(res.binaryInstalled) : undefined,
      enabled: Boolean(config.enabledAgents[id]),
      calls: inRange.length,
      inputTokens: inp,
      cacheReadTokens: cac,
      outputTokens: out,
      totalTokens: inp + cac + out,
      costUsd: roundUsd(costUsd, 4),
      inputCostUsd: roundUsd(inputCostUsd, 4),
      cacheCostUsd: roundUsd(cacheCostUsd, 4),
      outputCostUsd: roundUsd(outputCostUsd, 4),
      cacheSavedUsd: roundUsd(cacheSavedUsd, 4),
    };
  });

  // 細分至 6 大平台／額度池的等價 API 成本清單（將 Antigravity 拆為 Gemini 與 Claude/GPT 兩個獨立池）
  const platformDefs = [
    { id: 'ag-gemini', agentId: 'antigravity', name: 'Antigravity · Gemini', short: 'AG·GEM', color: '#38BDF8' },
    { id: 'ag-claude', agentId: 'antigravity', name: 'Antigravity · Claude/GPT', short: 'AG·CLD', color: '#F472B6' },
    { id: 'codex', agentId: 'codex', name: 'OpenAI Codex', short: 'CODEX', color: '#5EF2B6' },
    { id: 'claudeCode', agentId: 'claudeCode', name: 'Claude Code', short: 'CC·CLI', color: '#F7C948' },
    { id: 'geminiCli', agentId: 'geminiCli', name: 'Gemini CLI', short: 'G·CLI', color: '#A78BFA' },
    { id: 'grok', agentId: 'grok', name: 'Grok CLI', short: 'GROK', color: '#EC4899' },
  ];
  const platformAcc = Object.fromEntries(
    platformDefs.map((d) => [
      d.id,
      {
        ...d,
        enabled: Boolean(config.enabledAgents[d.agentId]),
        calls: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        inputCostUsd: 0,
        cacheCostUsd: 0,
        outputCostUsd: 0,
        cacheSavedUsd: 0,
      },
    ])
  );
  for (const [agentId, res] of Object.entries(rawByAgent)) {
    if (!config.enabledAgents[agentId]) continue;
    for (const ev of res.events) {
      if (rangeCutoffMs !== null && ev.ts < rangeCutoffMs) continue;
      let pKey = agentId;
      if (agentId === 'antigravity') {
        const pool = classifyAntigravityPool(ev.model);
        pKey = pool === 'antigravityClaude' ? 'ag-claude' : 'ag-gemini';
      }
      const p = platformAcc[pKey];
      if (!p) continue;
      const cw = ev.cacheWriteTokens || 0;
      const c = calculateTokenCost(ev.model, ev.inputTokens, ev.cacheReadTokens, ev.outputTokens, agentId, cw);
      p.calls += 1;
      p.inputTokens += ev.inputTokens + cw;
      p.cacheReadTokens += ev.cacheReadTokens;
      p.outputTokens += ev.outputTokens;
      p.totalTokens += ev.inputTokens + cw + ev.cacheReadTokens + ev.outputTokens;
      p.costUsd += c.totalCostUsd;
      p.inputCostUsd += c.inputCostUsd;
      p.cacheCostUsd += c.cacheCostUsd;
      p.outputCostUsd += c.outputCostUsd;
      p.cacheSavedUsd += c.cacheSavedUsd;
    }
  }
  const allPlatformsUsd = Object.values(platformAcc).reduce((s, p) => s + p.costUsd, 0);
  const platformCosts = Object.values(platformAcc).map((p) => ({
    ...p,
    costUsd: roundUsd(p.costUsd, 4),
    inputCostUsd: roundUsd(p.inputCostUsd, 4),
    cacheCostUsd: roundUsd(p.cacheCostUsd, 4),
    outputCostUsd: roundUsd(p.outputCostUsd, 4),
    cacheSavedUsd: roundUsd(p.cacheSavedUsd, 4),
    sharePct: allPlatformsUsd > 0 ? Math.round((p.costUsd / allPlatformsUsd) * 1000) / 10 : 0,
  }));

  // 根據目前選擇的 agentFilter 彙整下方詳細分析（同時支援 ag-gemini / ag-claude 細分池同步）
  const validFilter =
    agentFilter === 'all' ||
    agentFilter === 'ag-gemini' ||
    agentFilter === 'ag-claude' ||
    Object.prototype.hasOwnProperty.call(AGENT_META, agentFilter)
      ? agentFilter
      : 'all';

  let totalCalls = 0;
  let totalConversations = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let totalCostUsd = 0;
  let inputCostUsd = 0;
  let cacheCostUsd = 0;
  let outputCostUsd = 0;
  let cacheSavedUsd = 0;
  let withoutCacheCostUsd = 0;

  const modelMap = new Map();
  const bucketMap = new Map();
  const convTotals = [];

  for (const [agentId, res] of Object.entries(rawByAgent)) {
    if (!config.enabledAgents[agentId]) continue;
    const isAgSubFilter = validFilter === 'ag-gemini' || validFilter === 'ag-claude';
    if (isAgSubFilter) {
      if (agentId !== 'antigravity') continue;
    } else if (validFilter !== 'all' && validFilter !== agentId) {
      continue;
    }

    for (const conv of res.conversations) {
      let convCalls = 0;
      let convInp = 0;
      let convCac = 0;
      let convOut = 0;
      let convCostUsd = 0;
      let convSavedUsd = 0;
      let convLastTs = 0;
      const convModels = new Set();

      for (const ev of conv.events) {
        if (rangeCutoffMs !== null && ev.ts < rangeCutoffMs) continue;
        // 點選上方 AG·GEMINI 或 AG·CLAUDE 卡片時，下方精準只顯示該模型池的數據與對話
        if (validFilter === 'ag-gemini' && classifyAntigravityPool(ev.model) !== 'antigravityGemini') {
          continue;
        }
        if (validFilter === 'ag-claude' && classifyAntigravityPool(ev.model) !== 'antigravityClaude') {
          continue;
        }
        const cw = ev.cacheWriteTokens || 0;
        const evFreshIn = ev.inputTokens + cw;
        const evTot = evFreshIn + ev.cacheReadTokens + ev.outputTokens;
        const evCost = calculateTokenCost(
          ev.model,
          ev.inputTokens,
          ev.cacheReadTokens,
          ev.outputTokens,
          agentId,
          cw
        );

        totalCalls += 1;
        inputTokens += evFreshIn;
        cacheReadTokens += ev.cacheReadTokens;
        outputTokens += ev.outputTokens;
        totalTokens += evTot;
        totalCostUsd += evCost.totalCostUsd;
        inputCostUsd += evCost.inputCostUsd;
        cacheCostUsd += evCost.cacheCostUsd;
        outputCostUsd += evCost.outputCostUsd;
        cacheSavedUsd += evCost.cacheSavedUsd;
        withoutCacheCostUsd += evCost.withoutCacheCostUsd;

        convCalls += 1;
        convInp += evFreshIn;
        convCac += ev.cacheReadTokens;
        convOut += ev.outputTokens;
        convCostUsd += evCost.totalCostUsd;
        convSavedUsd += evCost.cacheSavedUsd;
        if (ev.ts > convLastTs) convLastTs = ev.ts;
        convModels.add(formatModelName(ev.model));

        const mKey = `${agentId}::${ev.model}`;
        if (!modelMap.has(mKey)) {
          modelMap.set(mKey, {
            id: ev.model,
            agent: agentId,
            agentName: AGENT_META[agentId].name,
            name: formatModelName(ev.model),
            calls: 0,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            costUsd: 0,
            inputCostUsd: 0,
            cacheCostUsd: 0,
            outputCostUsd: 0,
            cacheSavedUsd: 0,
            rate: evCost.rate,
          });
        }
        const m = modelMap.get(mKey);
        m.calls += 1;
        m.inputTokens += evFreshIn;
        m.cacheReadTokens += ev.cacheReadTokens;
        m.outputTokens += ev.outputTokens;
        m.totalTokens += evTot;
        m.costUsd += evCost.totalCostUsd;
        m.inputCostUsd += evCost.inputCostUsd;
        m.cacheCostUsd += evCost.cacheCostUsd;
        m.outputCostUsd += evCost.outputCostUsd;
        m.cacheSavedUsd += evCost.cacheSavedUsd;

        const bKey = getBucketKey(new Date(ev.ts), useHourly);
        if (!bucketMap.has(bKey)) {
          bucketMap.set(bKey, {
            label: bKey,
            sortTs: ev.ts,
            totalTokens: 0,
            costUsd: 0,
            calls: 0,
          });
        }
        const b = bucketMap.get(bKey);
        b.totalTokens += evTot;
        b.costUsd += evCost.totalCostUsd;
        b.calls += 1;
      }

      if (convCalls > 0) {
        totalConversations += 1;
        convTotals.push({
          id: conv.id,
          agent: agentId,
          agentName: AGENT_META[agentId].short,
          title: conv.title,
          calls: convCalls,
          totalTokens: convInp + convCac + convOut,
          costUsd: roundUsd(convCostUsd, 4),
          cacheSavedUsd: roundUsd(convSavedUsd, 4),
          models: Array.from(convModels),
          lastActiveAt: new Date(convLastTs).toISOString(),
        });
      }
    }
  }

  const currInfo = getCurrencyInfo(config.currency);
  const costSummary = {
    currency: currInfo.code,
    symbol: currInfo.symbol,
    currencyName: currInfo.name,
    rateFromUsd: currInfo.rateFromUsd,
    decimals: currInfo.decimals,
    totalUsd: roundUsd(totalCostUsd, 4),
    inputUsd: roundUsd(inputCostUsd, 4),
    cacheUsd: roundUsd(cacheCostUsd, 4),
    outputUsd: roundUsd(outputCostUsd, 4),
    cacheSavedUsd: roundUsd(cacheSavedUsd, 4),
    withoutCacheUsd: roundUsd(withoutCacheCostUsd, 4),
    totalConverted: roundUsd(convertUsd(totalCostUsd, currInfo.code), 2),
    cacheSavedConverted: roundUsd(convertUsd(cacheSavedUsd, currInfo.code), 2),
    formattedTotal: formatCurrencyValue(totalCostUsd, currInfo.code),
    formattedUsd: formatCurrencyValue(totalCostUsd, 'USD'),
    formattedCacheSaved: formatCurrencyValue(cacheSavedUsd, currInfo.code),
    currencies: CURRENCIES,
  };

  const modelsOut = Array.from(modelMap.values())
    .map((m) => ({
      ...m,
      costUsd: roundUsd(m.costUsd, 4),
      inputCostUsd: roundUsd(m.inputCostUsd, 4),
      cacheCostUsd: roundUsd(m.cacheCostUsd, 4),
      outputCostUsd: roundUsd(m.outputCostUsd, 4),
      cacheSavedUsd: roundUsd(m.cacheSavedUsd, 4),
      costSharePct: totalCostUsd > 0 ? Math.round((m.costUsd / totalCostUsd) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

  const timelineOut = Array.from(bucketMap.values())
    .map((b) => ({ ...b, costUsd: roundUsd(b.costUsd, 4) }))
    .sort((a, b) => a.sortTs - b.sortTs)
    .slice(-24);

  const totalPrompt = inputTokens + cacheReadTokens;
  const cacheHitRate =
    totalPrompt > 0
      ? Math.round((cacheReadTokens / totalPrompt) * 1000) / 10
      : 0;

  // 彙整跨 Agent 最新任務狀態（執行中 / 未讀 / 最近完成），供懸浮窗與儀表板即時顯示
  const readUpToTs = Number(config.taskRead?.readUpToTs) || 0;
  const readByTaskId = config.taskRead?.byTaskId || {};
  // 首次安裝尚未按過「全部已讀」時，僅將過去 60 分鐘內剛完成的任務標為未讀，避免舊紀錄洗版
  const initialUnreadCutoff = readUpToTs > 0 ? readUpToTs : now - 60 * 60 * 1000;
  const recentWindowMs = 24 * 60 * 60 * 1000;
  const allTasks = [];

  for (const [agentId, res] of Object.entries(rawByAgent)) {
    if (!config.enabledAgents[agentId]) continue;
    for (const conv of res.conversations) {
      const updatedAt = conv.lastUpdatedAt || 0;
      const completedAt = conv.lastCompletedAt || 0;
      const isRunning = conv.taskState === 'running';
      if (!isRunning && now - Math.max(updatedAt, completedAt) > recentWindowMs) {
        continue;
      }
      const perTaskRead = Number(readByTaskId[conv.id]) || 0;
      const effectiveRead = Math.max(initialUnreadCutoff, perTaskRead);
      const isUnread = !isRunning && completedAt > effectiveRead;

      allTasks.push({
        id: conv.id,
        agent: agentId,
        agentName: AGENT_META[agentId].name,
        agentShort: AGENT_META[agentId].short,
        agentColor: AGENT_META[agentId].color,
        title: conv.title,
        status: isRunning ? 'running' : isUnread ? 'unread' : 'done',
        isRunning,
        isUnread,
        updatedAt: updatedAt ? new Date(updatedAt).toISOString() : null,
        completedAt: completedAt ? new Date(completedAt).toISOString() : null,
        sortTs: Math.max(updatedAt, completedAt),
      });
    }
  }

  // 排序權重：執行中（0）> 未讀（1）> 最近完成（2），同類按最新時間降冪排列
  const statusRank = { running: 0, unread: 1, done: 2 };
  allTasks.sort((a, b) => {
    const r = statusRank[a.status] - statusRank[b.status];
    if (r !== 0) return r;
    return b.sortTs - a.sortTs;
  });

  const runningCount = allTasks.filter((t) => t.isRunning).length;
  const unreadCount = allTasks.filter((t) => t.isUnread).length;
  const tasks = {
    showInHud: config.hud?.showTasksInHud !== false,
    collapsed: Boolean(config.hud?.tasksCollapsed),
    runningCount,
    unreadCount,
    items: allTasks.slice(0, 8),
  };

  if (tasks.showInHud && runningCount > 0) {
    menuParts.push(`▶${runningCount}`);
  }

  return {
    version: '2.7.2',
    range: validRange,
    agentFilter: validFilter,
    generatedAt: new Date(now).toISOString(),
    diagnostics: {
      brainDirs: agRes.brainDirs || [],
      brainFolderCount: agRes.brainFolderCount || 0,
      transcriptCount: agRes.transcriptCount || 0,
      antigravityEvents: agRes.events.length,
      pluginDirExists: Boolean(agRes.pluginDirExists),
      mcpRegistered: Boolean(agRes.mcpRegistered),
      nodeExecPath: process.execPath,
      nodeVersion: process.version,
      agyCli: {
        installed: Boolean(agyOfficial?.installed),
        path: agyOfficial?.path || null,
        state: agyOfficial?.state || 'not_installed',
        updatedAt: agyOfficial?.updatedAt || null,
        error: agyOfficial?.error || null,
      },
      grokCli: {
        installed: Boolean(grokOfficial?.installed),
        path: grokOfficial?.path || null,
        state: grokOfficial?.state || 'not_installed',
        updatedAt: grokOfficial?.updatedAt || null,
        error: grokOfficial?.error || null,
      },
    },
    config,
    agents,
    pills,
    tasks,
    menuBarText: menuParts.length > 0 ? menuParts.join(' ') : 'AI Usage',
    totalCalls,
    totalConversations,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens,
    cacheHitRate,
    costSummary,
    platformCosts,
    models: modelsOut,
    timeline: timelineOut,
    topConversations: convTotals
      .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens)
      .slice(0, MAX_CONVERSATIONS_IN_RANKING),
    quotas: {
      countMode: config.countMode,
      weights: TOKEN_WEIGHTS,
      antigravityGemini: agGeminiQuota,
      antigravityClaude: agClaudeQuota,
      codex: codexQuota,
      claudeCode: claudeCodeQuota,
      grok: grokQuota,
    },
  };
}

/**
 * 一鍵對齊系統官方百分比：支援同時校準 Antigravity（Gemini / Claude）與 Claude Code。
 */
export async function calibrateFromOfficialPct(input = {}) {
  const cfg = loadConfig();
  const range = input.range || DEFAULT_RANGE;
  const agentFilter = input.agentFilter || 'all';
  const currentStats = await collectUsageStats(range, agentFilter, cfg);
  const nowIso = new Date().toISOString();

  function applyCal(poolKey, windowKey, limitField, anchorField, rawPct) {
    if (rawPct === undefined || rawPct === null || rawPct === '') return;
    const pct = Number(rawPct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return;

    const win = currentStats.quotas[poolKey][windowKey];
    const poolCfg = cfg.pools[poolKey];
    const usedFraction = (100 - pct) / 100;

    if (win.usedUnits > 0 && usedFraction >= 0.01) {
      const inferredM = (win.usedUnits / usedFraction) / 1_000_000;
      poolCfg[limitField] = Math.max(0.05, Math.round(inferredM * 100) / 100);
    }

    poolCfg[anchorField] = {
      calibratedAt: nowIso,
      officialRemainingPct: Math.round(pct * 10) / 10,
      usedAtCalibration: win.usedUnits,
      refreshAt: win.refreshAt,
      countMode: cfg.countMode,
    };
  }

  applyCal('antigravityGemini', 'window5h', 'limit5hM', 'anchor5h', input.gemini5hPct);
  applyCal('antigravityGemini', 'window7d', 'limit7dM', 'anchor7d', input.gemini7dPct);
  applyCal('antigravityClaude', 'window5h', 'limit5hM', 'anchor5h', input.claude5hPct);
  applyCal('antigravityClaude', 'window7d', 'limit7dM', 'anchor7d', input.claude7dPct);
  applyCal('claudeCode', 'window5h', 'limit5hM', 'anchor5h', input.claudeCode5hPct);
  applyCal('claudeCode', 'window7d', 'limit7dM', 'anchor7d', input.claudeCode7dPct);

  const saved = saveConfig(cfg);
  return collectUsageStats(range, agentFilter, saved);
}

export async function updateSettings(input = {}) {
  const prev = loadConfig();
  const modeChanged = input.countMode && input.countMode !== prev.countMode;
  const clearAnchors = Boolean(input.clearAnchors || modeChanged);

  const next = {
    version: 3,
    countMode: input.countMode || prev.countMode,
    currency: input.currency || prev.currency,
    enabledAgents: {
      ...prev.enabledAgents,
      ...(input.enabledAgents || {}),
    },
    hud: {
      ...prev.hud,
      ...(input.hud || {}),
    },
    taskRead: prev.taskRead,
    pools: {
      antigravityGemini: {
        limit5hM: input.gemini5hM ?? prev.pools.antigravityGemini.limit5hM,
        limit7dM: input.gemini7dM ?? prev.pools.antigravityGemini.limit7dM,
        anchor5h: clearAnchors ? null : prev.pools.antigravityGemini.anchor5h,
        anchor7d: clearAnchors ? null : prev.pools.antigravityGemini.anchor7d,
      },
      antigravityClaude: {
        limit5hM: input.claude5hM ?? prev.pools.antigravityClaude.limit5hM,
        limit7dM: input.claude7dM ?? prev.pools.antigravityClaude.limit7dM,
        anchor5h: clearAnchors ? null : prev.pools.antigravityClaude.anchor5h,
        anchor7d: clearAnchors ? null : prev.pools.antigravityClaude.anchor7d,
      },
      claudeCode: {
        limit5hM: input.claudeCode5hM ?? prev.pools.claudeCode.limit5hM,
        limit7dM: input.claudeCode7dM ?? prev.pools.claudeCode.limit7dM,
        anchor5h: clearAnchors ? null : prev.pools.claudeCode.anchor5h,
        anchor7d: clearAnchors ? null : prev.pools.claudeCode.anchor7d,
      },
    },
  };

  const saved = saveConfig(next);
  return collectUsageStats(
    input.range || DEFAULT_RANGE,
    input.agentFilter || 'all',
    saved
  );
}

export async function markTasksRead(input = {}) {
  const cfg = loadConfig();
  const now = Date.now();
  const prevRead = cfg.taskRead || { readUpToTs: 0, byTaskId: {} };

  if (input.all) {
    cfg.taskRead = {
      readUpToTs: now,
      byTaskId: {},
    };
  } else if (typeof input.taskId === 'string' && input.taskId.trim()) {
    // 自動清理超過 7 天的舊已讀紀錄，避免設定檔無限膨脹
    const weekAgo = now - SEVEN_DAYS_MS;
    const pruned = {};
    for (const [k, v] of Object.entries(prevRead.byTaskId || {})) {
      if (Number(v) >= weekAgo) pruned[k] = Number(v);
    }
    pruned[input.taskId.trim()] = now;
    cfg.taskRead = {
      readUpToTs: prevRead.readUpToTs || 0,
      byTaskId: pruned,
    };
  }

  const saved = saveConfig(cfg);
  return collectUsageStats(
    input.range || DEFAULT_RANGE,
    input.agentFilter || 'all',
    saved
  );
}

export async function resetAllSettings(range = DEFAULT_RANGE, agentFilter = 'all') {
  const saved = saveConfig(structuredClone(DEFAULT_CONFIG));
  return collectUsageStats(range, agentFilter, saved);
}
