import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';

/**
 * 重要可調參數設定區（新手調整指南）
 * ------------------------------------------------------------
 * 1. GROK_OFFICIAL_TTL_MS（官方 `grok usage --json` 檢查間隔，預設 120 秒）：
 *    用途：Grok CLI v1.0.104+ 已新增 `grok usage --json` 指令；若該帳號與背景服務已支援
 *    回傳官方方案剩餘額度，本模組會自動升級 Grok 卡片為 OFFICIAL LIVE；
 *    若目前回傳尚未開放，則靜默快取並改用本機 session 日誌統計，完全不卡頓。
 *    加減影響：調小（如 60000）更即時；調大（如 300000）更省電。
 */
const GROK_OFFICIAL_TTL_MS = 120_000;
const GROK_UNSUPPORTED_TTL_MS = 10 * 60_000;
const GROK_CMD_TIMEOUT_MS = 10_000;

const HOME = os.homedir();
const CACHE_PATH = path.join(HOME, '.gemini', 'config', 'model-usage-grok-cache.json');

let memoryCache = null;
let inFlight = null;

export function findGrokBinary() {
  const candidates = [];
  if (process.env.GROK_BIN) candidates.push(process.env.GROK_BIN);
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
    candidates.push(
      path.join(HOME, '.grok', 'bin', 'grok.exe'),
      path.join(localApp, 'grok', 'bin', 'grok.exe')
    );
  } else {
    candidates.push(
      path.join(HOME, '.grok', 'bin', 'grok'),
      path.join(HOME, '.local', 'bin', 'grok'),
      '/opt/homebrew/bin/grok',
      '/usr/local/bin/grok'
    );
  }
  for (const cand of candidates) {
    if (!cand) continue;
    try {
      if (process.platform === 'win32') {
        if (fs.existsSync(cand)) return cand;
      } else {
        fs.accessSync(cand, fs.constants.X_OK);
        return cand;
      }
    } catch {}
  }
  return null;
}

/**
 * 彈性解析 `grok usage --json` 回傳的官方額度 JSON：
 * 由於 Grok Build CLI 持續迭代中，同時相容 remaining_fraction / remaining_percent / used_percent 等常見結構。
 */
function parseGrokUsageJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    const s = text.indexOf('{');
    const e = text.lastIndexOf('}');
    if (s === -1 || e <= s) return null;
    try {
      obj = JSON.parse(text.slice(s, e + 1));
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;

  const extractPct = (node) => {
    if (!node || typeof node !== 'object') return null;
    if (Number.isFinite(Number(node.remaining_fraction))) {
      return Math.max(0, Math.min(100, Math.round(Number(node.remaining_fraction) * 1000) / 10));
    }
    if (Number.isFinite(Number(node.remaining_percent ?? node.percent_remaining))) {
      return Math.max(
        0,
        Math.min(100, Math.round(Number(node.remaining_percent ?? node.percent_remaining) * 10) / 10)
      );
    }
    if (Number.isFinite(Number(node.used_percent ?? node.used_percentage))) {
      const used = Number(node.used_percent ?? node.used_percentage);
      return Math.max(0, Math.min(100, Math.round((100 - used) * 10) / 10));
    }
    return null;
  };

  const primaryNode = obj.weekly || obj.primary || obj.plan || obj.limit || obj;
  const remainingPercent = extractPct(primaryNode);
  if (remainingPercent === null) return null;

  const rawReset = primaryNode.reset_time || primaryNode.resets_at || obj.reset_time || null;
  let resetTime = null;
  if (typeof rawReset === 'number' && rawReset > 1_000_000_000) {
    resetTime = new Date(rawReset < 1e12 ? rawReset * 1000 : rawReset).toISOString();
  } else if (typeof rawReset === 'string') {
    const ms = Date.parse(rawReset);
    if (Number.isFinite(ms) && ms > 86_400_000) resetTime = new Date(ms).toISOString();
  }

  return {
    remainingPercent,
    resetTime,
    planType: obj.plan_type || obj.tier || obj.plan?.name || null,
  };
}

function readDiskCache() {
  try {
    if (!fs.existsSync(CACHE_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
    return raw && Number.isFinite(Number(raw.fetchedAt)) ? raw : null;
  } catch {
    return null;
  }
}

function writeDiskCache(rec) {
  try {
    fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
    const tmp = `${CACHE_PATH}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2), 'utf8');
    fs.renameSync(tmp, CACHE_PATH);
  } catch {}
}

function runGrokUsage(grokBin) {
  return new Promise((resolve) => {
    execFile(
      grokBin,
      ['usage', '--json'],
      { timeout: GROK_CMD_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const parsed = parseGrokUsageJson(stdout);
        if (parsed) {
          const rec = {
            installed: true,
            path: grokBin,
            state: 'live',
            fetchedAt: Date.now(),
            updatedAt: new Date().toISOString(),
            error: null,
            data: parsed,
          };
          memoryCache = rec;
          writeDiskCache(rec);
          resolve(rec);
          return;
        }
        const msg = `${stderr || ''} ${stdout || ''} ${err?.message || ''}`.trim();
        const rec = {
          installed: true,
          path: grokBin,
          state: 'unavailable',
          fetchedAt: Date.now(),
          updatedAt: new Date().toISOString(),
          error: msg.slice(0, 160) || 'Grok CLI 尚未回傳方案額度（請在 grok 內執行 /usage）',
          data: null,
        };
        memoryCache = rec;
        writeDiskCache(rec);
        resolve(rec);
      }
    );
  });
}

export async function getOfficialGrokQuota({ force = false } = {}) {
  const grokBin = findGrokBinary();
  if (!grokBin) {
    return {
      installed: false,
      path: null,
      state: 'not_installed',
      updatedAt: null,
      error: null,
      data: null,
    };
  }

  const disk = readDiskCache();
  if (disk && (!memoryCache || disk.fetchedAt > memoryCache.fetchedAt)) {
    memoryCache = disk;
  }

  const now = Date.now();
  const cached = memoryCache;
  const age = cached ? now - cached.fetchedAt : Infinity;
  const ttl = cached?.state === 'live' ? GROK_OFFICIAL_TTL_MS : GROK_UNSUPPORTED_TTL_MS;

  if (!force && cached && age < ttl) {
    return { ...cached, installed: true, path: grokBin };
  }

  if (!inFlight) {
    inFlight = runGrokUsage(grokBin).finally(() => {
      inFlight = null;
    });
  }

  if (force || !cached) {
    return await Promise.race([
      inFlight,
      new Promise((resolve) =>
        setTimeout(
          () =>
            resolve(
              cached || {
                installed: true,
                path: grokBin,
                state: 'unavailable',
                updatedAt: null,
                error: null,
                data: null,
              }
            ),
          2500
        )
      ),
    ]);
  }

  return { ...cached, installed: true, path: grokBin };
}
