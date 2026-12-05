import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';

/**
 * 重要可調參數設定區（新手調整指南）
 * ------------------------------------------------------------
 * 1. AGY_OFFICIAL_TTL_MS（官方額度背景自動同步間隔，預設 60000 毫秒 = 60 秒）：
 *    用途：避免每 8 秒輪詢懸浮窗時重複呼叫 Google 伺服器，確保介面 0 延遲又不浪費資源。
 *    加減影響：調小（如 30000）自動同步更頻繁；調大（如 120000）更省電。
 *    註：手動按懸浮窗或儀表板的「↻ 刷新」按鈕會無視此間隔，立刻抓取最新官方數值！
 *
 * 2. AGY_MAX_STALE_MS（離線暫存有效上限，預設 15 分鐘）：
 *    用途：若電腦暫時斷網導致本次呼叫失敗，15 分鐘內先沿用最近一次官方數據，超過則平滑退回本機日誌演算法。
 *
 * 3. AGY_CMD_TIMEOUT_MS（單次執行 `agy usage --json` 最長等待時間，預設 30 秒）：
 *    用途：實測 `agy usage --json` 啟動認證並向 Google 伺服器查詢約需 15～20 秒，
 *    設為 30 秒可避免誤殺仍在連線中的子程序，同時又在異常卡死時能安全回收。
 */
const AGY_OFFICIAL_TTL_MS = 60_000;
const AGY_AUTH_RETRY_MS = 30_000;
const AGY_MAX_STALE_MS = 15 * 60_000;
const AGY_CMD_TIMEOUT_MS = 30_000;
const AGY_FIRST_WAIT_MS = 4_500;

const HOME = os.homedir();
const CACHE_PATH = path.join(HOME, '.gemini', 'config', 'model-usage-agy-cache.json');

let memoryCache = null;
let inFlightPromise = null;

/**
 * 跨平台尋找官方 Antigravity CLI（agy）執行檔絕對路徑。
 * 為什麼不能只寫 `execFile('agy', ...)`？
 * 因為 macOS 桌面 App（包含 AI Usage HUD 與 Antigravity MCP）啟動時的環境變數 PATH
 * 通常不包含 `~/.local/bin` 或 `/opt/homebrew/bin`，直接給絕對路徑才能 100% 穩定執行！
 */
export function findAgyBinary() {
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
      path.join(HOME, 'Library', 'Application Support', 'Antigravity', 'bin', 'agy'),
      '/usr/bin/agy'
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
    } catch {
      // 該路徑不存在或不可執行，嘗試下一個候選位置
    }
  }
  return null;
}

function normalizeResetTime(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const ms = Date.parse(raw);
  // Google 伺服器在額度 100% 滿格時會回傳 1970-01-01T00:00:00Z（Unix 紀元 0），代表目前無重置倒數
  if (!Number.isFinite(ms) || ms <= 86_400_000) return null;
  return new Date(ms).toISOString();
}

function parseAgyUsageJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;

  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
      payload = JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  const groups = payload?.command?.data?.groups;
  if (!Array.isArray(groups) || groups.length === 0) return null;

  const buckets = {
    gemini5h: null,
    gemini7d: null,
    claude5h: null,
    claude7d: null,
  };

  for (const grp of groups) {
    const gName = String(grp?.name || '').toLowerCase();
    const isGeminiGroup = gName.includes('gemini');
    const isThirdPartyGroup =
      gName.includes('claude') || gName.includes('gpt') || gName.includes('3p');

    for (const b of grp?.buckets || []) {
      const id = String(b?.id || '').toLowerCase();
      const win = String(b?.window || '').toLowerCase();
      const frac = Number(b?.remaining_fraction);
      if (!Number.isFinite(frac)) continue;

      const parsedBucket = {
        id: b.id || '',
        remainingFraction: Math.max(0, Math.min(1, frac)),
        resetTime: normalizeResetTime(b.reset_time),
        description: typeof b.description === 'string' ? b.description : null,
      };

      if (id === 'gemini-5h' || (isGeminiGroup && win === '5h')) {
        buckets.gemini5h = parsedBucket;
      } else if (id === 'gemini-weekly' || (isGeminiGroup && (win === 'weekly' || win === '7d'))) {
        buckets.gemini7d = parsedBucket;
      } else if (id === '3p-5h' || (isThirdPartyGroup && win === '5h')) {
        buckets.claude5h = parsedBucket;
      } else if (
        id === '3p-weekly' ||
        (isThirdPartyGroup && (win === 'weekly' || win === '7d'))
      ) {
        buckets.claude7d = parsedBucket;
      }
    }
  }

  const hasAny = Boolean(
    buckets.gemini5h || buckets.gemini7d || buckets.claude5h || buckets.claude7d
  );
  if (!hasAny) return null;

  return {
    buckets,
    groups: groups.map((g) => ({
      name: g.name || '',
      description: g.description || '',
    })),
  };
}

function readDiskCache() {
  try {
    if (!fs.existsSync(CACHE_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object' || !Number.isFinite(Number(raw.fetchedAt))) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

function writeDiskCache(record) {
  try {
    fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
    const tmpPath = `${CACHE_PATH}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2), 'utf8');
    fs.renameSync(tmpPath, CACHE_PATH);
  } catch {
    // 磁碟快取寫入失敗不影響主流程（仍保留記憶體快取）
  }
}

function runAgyUsageProcess(agyBin) {
  return new Promise((resolve) => {
    const now = Date.now();
    // 補齊常見工具路徑與 HOME，確保從 GUI 啟動時也能存取系統鑰匙圈憑證
    const extraPath = [
      path.dirname(agyBin),
      path.join(HOME, '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
    ].join(path.delimiter);
    const env = {
      ...process.env,
      HOME,
      PATH: process.env.PATH ? `${extraPath}${path.delimiter}${process.env.PATH}` : extraPath,
    };

    execFile(
      agyBin,
      ['usage', '--json'],
      { timeout: AGY_CMD_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, env },
      (err, stdout, stderr) => {
        const combinedErr = `${stderr || ''} ${stdout || ''} ${err?.message || ''}`;
        const parsed = parseAgyUsageJson(stdout);
        if (parsed) {
          const rec = {
            installed: true,
            path: agyBin,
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

        const isNotSignedIn =
          combinedErr.toLowerCase().includes('please sign in') ||
          combinedErr.toLowerCase().includes('not authenticated') ||
          combinedErr.toLowerCase().includes('unauthorized');

        const prevValid = memoryCache?.state === 'live' ? memoryCache : readDiskCache();
        if (
          !isNotSignedIn &&
          prevValid?.state === 'live' &&
          now - prevValid.fetchedAt < AGY_MAX_STALE_MS
        ) {
          // 暫時性網路抖動時保留 15 分鐘內的最後一份官方數據，避免畫面突然跳回推算值
          memoryCache = {
            ...prevValid,
            lastError: combinedErr.trim().slice(0, 160),
          };
          resolve(memoryCache);
          return;
        }

        const failRec = {
          installed: true,
          path: agyBin,
          state: isNotSignedIn ? 'not_signed_in' : 'error',
          fetchedAt: Date.now(),
          updatedAt: new Date().toISOString(),
          error: isNotSignedIn
            ? '尚未登入 agy CLI（請在終端機執行一次 agy 完成 Google 登入）'
            : combinedErr.trim().slice(0, 160) || '無法讀取官方額度',
          data: null,
        };
        memoryCache = failRec;
        writeDiskCache(failRec);
        resolve(failRec);
      }
    );
  });
}

function triggerRefresh(agyBin) {
  if (!inFlightPromise) {
    inFlightPromise = runAgyUsageProcess(agyBin).finally(() => {
      inFlightPromise = null;
    });
  }
  return inFlightPromise;
}

/**
 * 取得官方 Antigravity CLI（`agy usage --json`）真實額度。
 * 採用 Stale-While-Revalidate + 跨程序磁碟共享快取：
 * - 一般輪詢：0ms 回傳快取，超過 60 秒才在背景靜默更新，介面永遠絲滑不卡頓。
 * - 手動強制刷新（force = true）：等待本次官方查詢完成，立刻回傳 Google 最新實時百分比！
 */
export async function getOfficialAntigravityQuota({ force = false } = {}) {
  const agyBin = findAgyBinary();
  if (!agyBin) {
    return {
      installed: false,
      path: null,
      state: 'not_installed',
      updatedAt: null,
      error: null,
      data: null,
    };
  }

  // 同步讀取跨程序共享磁碟快取（例如懸浮窗剛刷新完，Antigravity 插件直接零延遲复用）
  const disk = readDiskCache();
  if (disk && (!memoryCache || disk.fetchedAt > memoryCache.fetchedAt)) {
    memoryCache = disk;
  }

  const now = Date.now();
  const cached = memoryCache;
  const age = cached ? now - cached.fetchedAt : Infinity;
  const ttl = cached?.state === 'live' ? AGY_OFFICIAL_TTL_MS : AGY_AUTH_RETRY_MS;

  if (force) {
    return await triggerRefresh(agyBin);
  }

  if (cached && age < ttl) {
    return { ...cached, installed: true, path: agyBin };
  }

  // 有尚未過期的舊官方快取時：立刻回傳（0ms），同時背景觸發靜默更新
  if (cached && cached.state === 'live' && age < AGY_MAX_STALE_MS) {
    triggerRefresh(agyBin);
    return { ...cached, installed: true, path: agyBin };
  }

  // 首次冷啟動還沒有快取時：最多等 4.5 秒拿到第一份官方真實數據，超時則先回傳並由背景繼續完成
  const fetchP = triggerRefresh(agyBin);
  const timeoutP = new Promise((resolve) =>
    setTimeout(
      () =>
        resolve(
          cached || {
            installed: true,
            path: agyBin,
            state: 'loading',
            updatedAt: null,
            error: null,
            data: null,
          }
        ),
      AGY_FIRST_WAIT_MS
    )
  );
  return await Promise.race([fetchP, timeoutP]);
}
