import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

/**
 * 重要可調參數設定區（新手調整指南）
 * ------------------------------------------------------------
 * 1. AUTO_REFRESH_INTERVAL_MS：
 *    用途：背景自動刷新本機各 Agent 用量的間隔（毫秒）。
 *    加減影響：調小（如 10000）更即時；調大（如 60000）更省電。
 *
 * 2. PALETTES（VEKTOR LAB 五組底色盤）：
 *    用途：右下角 BLACK / RED / GREEN / YELLOW / BLUE 切換時的 WebGL 基底 RGB 顏色。
 *    加減影響：微調這三個 0~1 的小數即可改變整個畫面的暗場色調。
 */
const AUTO_REFRESH_INTERVAL_MS = 30_000;

const PALETTES = {
  BLACK: [0.055, 0.055, 0.065],
  RED: [0.085, 0.05, 0.06],
  GREEN: [0.059, 0.055, 0.078],
  YELLOW: [0.08, 0.075, 0.05],
  BLUE: [0.05, 0.06, 0.09],
};

const PALETTE_NAMES = ['BLACK', 'RED', 'GREEN', 'YELLOW', 'BLUE'];

const RANGES = [
  { id: '5h', label: '5H' },
  { id: '24h', label: '24H' },
  { id: '7d', label: '7D' },
  { id: '30d', label: '30D' },
  { id: 'all', label: 'ALL' },
];

const SCRAMBLE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

// 判斷執行環境：帶 ?token= 代表由 macOS 原生 HUD App 開啟，否則為 Antigravity MCP App
const urlParams = new URLSearchParams(window.location.search);
const httpToken = urlParams.get('token');
const isHttpMode = Boolean(httpToken);

let currentRange = '24h';
let currentAgent = 'all';
let currentData = null;
let selectedCurrency = null; // null 表示跟隨後端設定（預設 HKD），切換後立即生效並同步儲存
let modelSortBy = 'cost'; // 'cost'（按 API 成本高到低） | 'tokens'（按 Token 數高到低）
let isLoading = false;
let isBusyAction = false;
let isMiniMode = false;
let viewMode = 'strip'; // 'strip'（微笑弧線帶） | 'grid'（方格總覽）
let activeCardIdx = 0;
let hoveredPillId = null;
let detailCardId = null;
let drawerMode = null; // null | 'calibrate' | 'agents' | 'advanced' | 'diag' | 'rates'
let feedbackMsg = '';
let feedbackIsError = false;
let toastMsg = '';
let toastTimer = null;
let sfxOn = false;
let activePalette = 'GREEN';
let autoRefresh = true;
let refreshTimer = null;
let revealSeed = 1;
let scrambleTimer = null;

const calDraft = {
  gemini7dPct: '',
  gemini5hPct: '',
  claude7dPct: '',
  claude5hPct: '',
  claudeCode7dPct: '',
  claudeCode5hPct: '',
};

const advDraft = {
  countMode: 'weighted',
  gemini5hM: '',
  gemini7dM: '',
  claude5hM: '',
  claude7dM: '',
  claudeCode5hM: '',
};

let mcpApp = null;
let audioCtx = null;

// --- WebAudio 方波音效（重現 VEKTOR LAB 的復古終端機按鍵聲） ---
function playBlip(freq = 660, duration = 0.055) {
  if (!sfxOn) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioCtx) audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'square';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.035, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  } catch {
    // 瀏覽器或無音效裝置環境略過
  }
}

// --- 原生 WebGL 1.0 VEKTOR LAB 玻璃邊框 RGB 流動彩光背景 ---
const webglState = {
  targetBase: [...PALETTES.GREEN],
  currentBase: [...PALETTES.GREEN],
  started: false,
};

function initGlassEdgeWebGL() {
  if (webglState.started) return;
  const canvas = document.getElementById('vektor-bg');
  if (!canvas) return;
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power' });
  if (!gl) return;
  webglState.started = true;

  const vsSrc = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  // 嚴格採用 VEKTOR LAB 規格的三色獨立流動邊光公式與底色微粒質感
  const fsSrc = `
    precision mediump float;
    varying vec2 vUv;
    uniform vec2 uRes;
    uniform float uTime;
    uniform vec3 uBase;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec2 uv = vUv;
      vec2 px = uv * uRes;
      float W = max(uRes.x, 1.0);
      float H = max(uRes.y, 1.0);

      // 1. 基底暗場 + 中央微弱抬亮 + 膠片細顆粒
      vec2 centered = (uv - 0.5) * vec2(W / min(W, H), H / min(W, H));
      float rDist = clamp(length(centered) * 0.9, 0.0, 1.0);
      vec3 col = uBase * (1.0 + 0.25 * (1.0 - rDist));
      col += (hash(px + fract(uTime) * 13.0) - 0.5) * 0.012;

      // 2. 三組各自漂移的 R / G / B 邊緣彩光（自動混出薄荷綠、青、藍、薰衣草紫與粉紅）
      float ang = atan((px.y - H * 0.5) / H, (px.x - W * 0.5) / W);
      float T = uTime;
      float lr = 0.5 + 0.5 * (0.62 * sin(2.0 * ang + 0.55 * T) + 0.38 * sin(3.0 * ang - 0.41 * T + 1.7));
      float lg = 0.5 + 0.5 * (0.62 * sin(2.0 * ang - 0.47 * T + 2.3) + 0.38 * sin(ang - 0.33 * T + 4.1));
      float lb = 0.5 + 0.5 * (0.62 * sin(ang + 0.38 * T + 4.6) + 0.38 * sin(3.0 * ang + 0.52 * T + 0.9));

      lr = smoothstep(0.32, 0.90, lr);
      lg = smoothstep(0.32, 0.90, lg);
      lb = smoothstep(0.32, 0.90, lb);
      lg *= (1.0 - 0.65 * lr);

      // 邊緣光罩：左右 12%、底部 19%、頂部 9%
      float xEdge = min(px.x, W - px.x);
      float bottom = px.y;
      float top = H - px.y;
      float k = clamp(min(xEdge / (0.12 * W), min(bottom / (0.19 * H), top / (0.09 * H))), 0.0, 1.0);
      float mask = pow(1.0 - k, 1.7);

      vec3 light = vec3(lr, lg, lb) + vec3(0.16, 0.15, 0.34);
      float luma = dot(light, vec3(0.299, 0.587, 0.114));
      light = mix(light, vec3(luma), 0.12);
      col += light * mask * 0.36;

      // 圓角玻璃邊框折射高光微線
      float mSide = min(W, H);
      float cornerR = 0.16 * mSide;
      vec2 q = abs(px - uRes * 0.5) - (uRes * 0.5 - cornerR);
      float sdf = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - cornerR;
      float rimLine = smoothstep(3.0, 0.0, abs(sdf + 1.5)) * 0.12;
      col += light * rimLine;

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return sh;
  }

  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW
  );
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const uRes = gl.getUniformLocation(prog, 'uRes');
  const uTime = gl.getUniformLocation(prog, 'uTime');
  const uBase = gl.getUniformLocation(prog, 'uBase');

  function resize() {
    // 柔焦環境邊光用低解析度（上限 640×420）放大呈現視覺完全一致，卻能減少 16 倍 GPU 負載，介面徹底不卡頓
    const w = Math.max(1, Math.min(640, Math.floor(window.innerWidth * 0.45)));
    const h = Math.max(1, Math.min(420, Math.floor(window.innerHeight * 0.45)));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  }
  resize();
  window.addEventListener('resize', resize);

  const startMs = performance.now();
  let lastDraw = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden || now - lastDraw < 48) return;
    lastDraw = now;
    resize();
    for (let i = 0; i < 3; i++) {
      webglState.currentBase[i] +=
        (webglState.targetBase[i] - webglState.currentBase[i]) * 0.08;
    }
    gl.uniform2f(uRes, canvas.width, canvas.height);
    gl.uniform1f(uTime, (now - startMs) * 0.001);
    gl.uniform3fv(uBase, webglState.currentBase);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
  requestAnimationFrame(frame);
}

// --- 格式化輔助函式 ---
function fmtNum(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return num.toLocaleString('zh-Hant');
}

const FALLBACK_CURRENCIES = {
  HKD: { code: 'HKD', symbol: 'HK$', name: '港幣', rateFromUsd: 7.83, decimals: 2 },
  USD: { code: 'USD', symbol: '$', name: '美元', rateFromUsd: 1.0, decimals: 2 },
  TWD: { code: 'TWD', symbol: 'NT$', name: '新台幣', rateFromUsd: 33.05, decimals: 0 },
  CNY: { code: 'CNY', symbol: '¥', name: '人民幣', rateFromUsd: 6.67, decimals: 2 },
  JPY: { code: 'JPY', symbol: 'JP¥', name: '日圓', rateFromUsd: 160.6, decimals: 0 },
};

function getCurrenciesMap(data) {
  return data?.costSummary?.currencies || FALLBACK_CURRENCIES;
}

function getActiveCurrencyInfo(data) {
  const map = getCurrenciesMap(data);
  const code = selectedCurrency || data?.costSummary?.currency || data?.config?.currency || 'HKD';
  return map[code] || map.HKD || FALLBACK_CURRENCIES.HKD;
}

// 將 USD 金額依目前選擇的貨幣換算格式化；極小非零值保留 3 位小數以免誤判為 $0
function fmtMoney(usd, data, forceCode = null) {
  const map = getCurrenciesMap(data);
  const info = forceCode ? map[forceCode] || FALLBACK_CURRENCIES[forceCode] || map.USD : getActiveCurrencyInfo(data);
  const converted = (Number(usd) || 0) * (info.rateFromUsd || 1);
  if (converted <= 0) return `${info.symbol}0.00`;
  if (converted < 0.01) return `${info.symbol}${converted.toFixed(3)}`;
  const digits = info.decimals === 0 && converted >= 10 ? 0 : info.decimals;
  return `${info.symbol}${converted.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function fmtUsd(usd, data) {
  return fmtMoney(usd, data, 'USD');
}

function fmtRateTag(rate) {
  if (!rate) return '';
  const fmtR = (v) => (v < 0.1 ? v.toFixed(3).replace(/0+$/, '') : v < 1 ? v.toFixed(2).replace(/0+$/, '') : String(v));
  return `$${fmtR(rate.input)}/$${fmtR(rate.cacheRead)}/$${fmtR(rate.output)}`;
}

function fmtTime(iso) {
  if (!iso) return '--';
  try {
    return new Date(iso).toLocaleTimeString('zh-Hant', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '--';
  }
}

function fmtDuration(ms) {
  if (ms === null || ms === undefined) return 'FULL';
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}D ${hours}H` : `${days}D`;
  if (hours > 0) return mins > 0 ? `${hours}H ${mins}M` : `${hours}H`;
  return `${mins}M`;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusHex(status) {
  if (status === 'danger') return '#ff5c7c';
  if (status === 'warning') return '#f7c948';
  if (status === 'idle') return 'rgba(231, 228, 238, 0.45)';
  return '#5ef2b6';
}

function randomScrambleCode() {
  const len1 = Math.random() < 0.5 ? 2 : 3;
  const len2 = Math.random() < 0.5 ? 3 : 4;
  let a = '';
  let b = '';
  for (let i = 0; i < len1; i++) a += SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];
  for (let i = 0; i < len2; i++) b += SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];
  return `${a} ${b}`;
}

function triggerTitleScramble(finalText) {
  if (scrambleTimer) {
    clearInterval(scrambleTimer);
    scrambleTimer = null;
  }
  let ticks = 0;
  scrambleTimer = setInterval(() => {
    const el = document.getElementById('hero-title');
    if (!el) {
      clearInterval(scrambleTimer);
      scrambleTimer = null;
      return;
    }
    ticks += 1;
    if (ticks >= 7) {
      el.textContent = finalText;
      clearInterval(scrambleTimer);
      scrambleTimer = null;
    } else {
      el.textContent = randomScrambleCode();
    }
  }, 48);
}

function showToast(msg) {
  toastMsg = msg;
  if (toastTimer) clearTimeout(toastTimer);
  const el = document.getElementById('vektor-toast');
  if (el) {
    el.textContent = msg;
    el.classList.add('show');
  }
  toastTimer = setTimeout(() => {
    toastMsg = '';
    const t = document.getElementById('vektor-toast');
    if (t) t.classList.remove('show');
  }, 1900);
}

// 統一的後端呼叫橋接層（自動支援 macOS 原生 HTTP 視窗 與 Antigravity MCP App）
async function callBackend(action, payload = {}) {
  if (isHttpMode) {
    if (action === 'stats') {
      const qs = new URLSearchParams({
        token: httpToken,
        range: payload.range || currentRange,
        agent: payload.agent || currentAgent,
      });
      if (payload.force) qs.set('force', '1');
      const r = await fetch(`/api/stats?${qs.toString()}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    }
    const map = {
      calibrate: '/api/calibrate',
      settings: '/api/settings',
      reset: '/api/reset',
    };
    const r = await fetch(`${map[action]}?token=${encodeURIComponent(httpToken)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  }

  const toolMap = {
    stats: 'get_usage_data',
    calibrate: 'calibrate_quota',
    settings: 'save_quota_settings',
    reset: 'reset_quota_settings',
  };
  const res = await mcpApp.callServerTool({
    name: toolMap[action],
    arguments: payload,
  });
  return res?.structuredContent || null;
}

/**
 * 將目前啟用中的各個 Agent / 額度池整理成「VEKTOR 實驗海報卡片清單」，
 * 讓弧形微笑海報帶、方格總覽、巨型亂碼標題與詳情彈窗共用同一組資料結構。
 */
function buildHeroCards(data) {
  if (!data?.quotas) return [];
  const q = data.quotas;
  const enabled = data.config?.enabledAgents || {};
  const agentsById = Object.fromEntries((data.agents || []).map((a) => [a.id, a]));
  const platformCostById = Object.fromEntries((data.platformCosts || []).map((p) => [p.id, p]));
  const cards = [];

  if (enabled.antigravity && agentsById.antigravity?.installed) {
    const diag = data.diagnostics || {};
    const g5 = q.antigravityGemini.window5h;
    const g7 = q.antigravityGemini.window7d;
    const c5 = q.antigravityClaude.window5h;
    const c7 = q.antigravityClaude.window7d;
    const agOfficial = Boolean(g5.isOfficial || c5.isOfficial);
    // 僅在既沒有官方 agy CLI 數據、又找不到 2.0 transcript.jsonl 時顯示 NO V2 LOGS
    const noV2Logs =
      !agOfficial && (diag.brainFolderCount || 0) > 0 && (diag.transcriptCount || 0) === 0;
    const gCost = platformCostById['ag-gemini'] || { costUsd: 0, cacheSavedUsd: 0 };
    const cCost = platformCostById['ag-claude'] || { costUsd: 0, cacheSavedUsd: 0 };

    cards.push({
      id: 'ag-gemini',
      filterKey: 'ag-gemini',
      code: 'AG · GEMINI',
      shortCode: 'AG·GEM',
      agentId: 'antigravity',
      agentLabel: g5.isOfficial
        ? 'ANTIGRAVITY // GEMINI OFFICIAL'
        : 'ANTIGRAVITY // GEMINI POOL',
      theme: 'cyan',
      primaryLabel: noV2Logs ? 'NEED V2.0 LOGS' : g5.isOfficial ? '5H OFFICIAL' : '5H REMAINING',
      primaryPct: noV2Logs ? 0 : Math.round(g5.remainingPercent),
      noV2Logs,
      isOfficial: Boolean(g5.isOfficial),
      syncedAt: g5.isOfficial ? diag.agyCli?.updatedAt : null,
      secondaryLabel: g7.isOfficial ? 'WEEKLY OFFICIAL' : 'WEEKLY REMAINING',
      secondaryPct: noV2Logs ? null : Math.round(g7.remainingPercent),
      secondaryText: noV2Logs ? '--' : undefined,
      status: noV2Logs ? 'warning' : g5.status,
      badge: noV2Logs
        ? 'NO V2 LOGS'
        : g5.isOfficial
          ? 'OFFICIAL LIVE'
          : g5.isCalibrated
            ? 'CALIBRATED'
            : 'WEIGHTED',
      resetLabel: 'RESET',
      resetPrimary: noV2Logs ? '見 DIAG' : fmtDuration(g5.refreshInMs),
      resetSecondary: noV2Logs ? '--' : fmtDuration(g7.refreshInMs),
      costUsd: gCost.costUsd || 0,
      cacheSavedUsd: gCost.cacheSavedUsd || 0,
      calls5h: g5.calls,
      calls7d: g7.calls,
      usedText: noV2Logs
        ? '0 份 2.0 日誌'
        : g5.isOfficial
          ? g5.calls > 0
            ? `5H ${g5.calls} CALLS · ${fmtNum(g5.totalTokens)}`
            : 'AGY OFFICIAL SYNC'
          : `${fmtNum(g5.usedUnits)} / ${g5.limitM}M`,
      rawTokens5h: g5.totalTokens,
      description: noV2Logs
        ? '目前未偵測到 Antigravity 2.0 文字用量日誌（transcript.jsonl）。請點右上角「DIAG」查看完整診斷，或安裝登入 agy CLI 啟用官方直連同步。'
        : g5.isOfficial
          ? `直接透過 Google 官方 Antigravity CLI（agy usage --json）即時同步真實 5 小時與每週剩餘百分比（同步於 ${fmtTime(diag.agyCli?.updatedAt)} · 週重置 ${fmtDuration(g7.refreshInMs)}）。`
          : 'Google Gemini 共享額度池。採用即時 API 加權演算法（輸入×1 + 快取×0.1 + 輸出×5），安裝 agy CLI 後可升級為官方實時數值。',
    });

    cards.push({
      id: 'ag-claude',
      filterKey: 'ag-claude',
      code: 'AG · CLAUDE',
      shortCode: 'AG·CLD',
      agentId: 'antigravity',
      agentLabel: c5.isOfficial
        ? 'ANTIGRAVITY // CLAUDE & GPT OFFICIAL'
        : 'ANTIGRAVITY // CLAUDE & GPT',
      theme: 'magenta',
      primaryLabel: noV2Logs ? 'NEED V2.0 LOGS' : c5.isOfficial ? '5H OFFICIAL' : '5H REMAINING',
      primaryPct: noV2Logs ? 0 : Math.round(c5.remainingPercent),
      noV2Logs,
      isOfficial: Boolean(c5.isOfficial),
      syncedAt: c5.isOfficial ? diag.agyCli?.updatedAt : null,
      secondaryLabel: c7.isOfficial ? 'WEEKLY OFFICIAL' : 'WEEKLY REMAINING',
      secondaryPct: noV2Logs ? null : Math.round(c7.remainingPercent),
      secondaryText: noV2Logs ? '--' : undefined,
      status: noV2Logs ? 'warning' : c5.status,
      badge: noV2Logs
        ? 'NO V2 LOGS'
        : c5.isOfficial
          ? 'OFFICIAL LIVE'
          : c5.isCalibrated
            ? 'CALIBRATED'
            : 'WEIGHTED',
      resetLabel: 'RESET',
      resetPrimary: noV2Logs ? '見 DIAG' : fmtDuration(c5.refreshInMs),
      resetSecondary: noV2Logs ? '--' : fmtDuration(c7.refreshInMs),
      costUsd: cCost.costUsd || 0,
      cacheSavedUsd: cCost.cacheSavedUsd || 0,
      calls5h: c5.calls,
      calls7d: c7.calls,
      usedText: noV2Logs
        ? '0 份 2.0 日誌'
        : c5.isOfficial
          ? c5.calls > 0
            ? `5H ${c5.calls} CALLS · ${fmtNum(c5.totalTokens)}`
            : 'AGY OFFICIAL SYNC'
          : `${fmtNum(c5.usedUnits)} / ${c5.limitM}M`,
      rawTokens5h: c5.totalTokens,
      description: noV2Logs
        ? '目前未偵測到 Antigravity 2.0 文字用量日誌（transcript.jsonl）。請點右上角「DIAG」查看完整診斷。'
        : c5.isOfficial
          ? `直接透過 Google 官方 Antigravity CLI（agy usage --json）即時同步 Claude / GPT 真實額度（同步於 ${fmtTime(diag.agyCli?.updatedAt)} · 週重置 ${fmtDuration(c7.refreshInMs)}）。`
          : 'Antigravity 第三方模型（Claude / GPT）獨立額度池。5 小時耗盡時會暫停使用，需等待 5 小時視窗完全重置後恢復。',
    });
  }

  if (enabled.codex && agentsById.codex?.installed) {
    const cx = q.codex;
    const cxCost = platformCostById.codex || { costUsd: 0, cacheSavedUsd: 0 };
    const main = cx.primary || cx.secondary;
    const sub = cx.primary && cx.secondary ? cx.secondary : null;
    const mainPct = main ? Math.round(main.remainingPercent) : 100;
    const subPct = sub ? Math.round(sub.remainingPercent) : null;
    cards.push({
      id: 'codex',
      filterKey: 'codex',
      code: 'CODEX · PRO',
      shortCode: 'CODEX',
      agentId: 'codex',
      isOfficial: Boolean(cx.hasOfficial),
      syncedAt: cx.updatedAt || null,
      agentLabel: `OPENAI CODEX // ${(cx.planType || 'LOCAL').toUpperCase()}`,
      theme: 'mint',
      primaryLabel: main?.windowMinutes >= 1440 ? 'WEEKLY OFFICIAL' : '5H OFFICIAL',
      primaryPct: mainPct,
      secondaryLabel: sub ? (sub.windowMinutes >= 1440 ? 'WEEKLY' : '5H') : 'CREDITS',
      secondaryPct: subPct,
      secondaryText: subPct !== null ? `${subPct}%` : cx.creditsBalance !== null ? fmtNum(cx.creditsBalance) : 'ACTIVE',
      status: main?.status || 'ok',
      badge: cx.hasOfficial ? 'OFFICIAL LIVE' : 'LOCAL',
      resetLabel: 'RESET',
      resetPrimary: main ? fmtDuration(main.refreshInMs) : 'FULL',
      resetSecondary: sub ? fmtDuration(sub.refreshInMs) : '--',
      costUsd: cxCost.costUsd || 0,
      cacheSavedUsd: cxCost.cacheSavedUsd || 0,
      calls5h: cx.calls5h,
      calls7d: cx.calls7d,
      usedText: `7D ${fmtNum(cx.tokens7d)} TOKENS`,
      rawTokens5h: cx.tokens7d,
      description:
        '直接讀取 OpenAI Codex 本機工作階段寫入的官方 rate_limits，顯示真實官方剩餘百分比與精確重置倒數。',
    });
  }

  if (enabled.claudeCode && agentsById.claudeCode?.installed) {
    const cc5 = q.claudeCode.window5h;
    const cc7 = q.claudeCode.window7d;
    const ccCost = platformCostById.claudeCode || { costUsd: 0, cacheSavedUsd: 0 };
    // 近 7 天無任何呼叫且未校準時顯示 IDLE，不再用亮綠色 100% 誤導為官方滿格
    const ccIdle = cc7.calls === 0 && !cc5.isCalibrated && !cc5.isOfficial;
    cards.push({
      id: 'claude-code',
      filterKey: 'claudeCode',
      code: 'CLAUDE · CD',
      shortCode: 'CC·CLI',
      agentId: 'claudeCode',
      agentLabel: 'CLAUDE CODE // LOCAL CLI',
      theme: 'amber',
      primaryLabel: ccIdle ? 'NO 7D ACTIVITY' : '5H REMAINING',
      primaryPct: ccIdle ? 0 : Math.round(cc5.remainingPercent),
      ringText: ccIdle ? 'IDLE' : null,
      secondaryLabel: ccIdle ? 'RECENT CALLS' : 'WEEKLY REMAINING',
      secondaryPct: ccIdle ? null : Math.round(cc7.remainingPercent),
      secondaryText: ccIdle ? '0 CALLS' : undefined,
      status: ccIdle ? 'idle' : cc5.status,
      badge: ccIdle ? 'IDLE' : cc5.isCalibrated ? 'CALIBRATED' : 'WEIGHTED',
      resetLabel: 'RESET',
      resetPrimary: ccIdle ? '--' : fmtDuration(cc5.refreshInMs),
      resetSecondary: ccIdle ? '--' : fmtDuration(cc7.refreshInMs),
      costUsd: ccCost.costUsd || 0,
      cacheSavedUsd: ccCost.cacheSavedUsd || 0,
      calls5h: cc5.calls,
      calls7d: cc7.calls,
      usedText: ccIdle ? '近 7 天未使用' : `${fmtNum(cc5.usedUnits)} / ${cc5.limitM}M`,
      rawTokens5h: cc5.totalTokens,
      description:
        '掃描 ~/.claude/projects 本機對話紀錄統計 Claude Code CLI 消耗（官方未寫入剩餘 %，使用時會即時統計 Token 與等價 API 成本）。',
    });
  }

  if (enabled.geminiCli && agentsById.geminiCli?.installed) {
    const gc = agentsById.geminiCli;
    const gcCost = platformCostById.geminiCli || { costUsd: 0, cacheSavedUsd: 0 };
    const gcIdle = gc.calls === 0;
    const gcMissingBin = gc.binaryInstalled === false;
    // Gemini CLI 官方無剩餘百分比介面，圓環直接顯示真實 Token 數或 IDLE，不再誤導顯示 100%
    cards.push({
      id: 'gemini-cli',
      filterKey: 'geminiCli',
      code: 'GEMINI · CLI',
      shortCode: 'G·CLI',
      agentId: 'geminiCli',
      agentLabel: gcMissingBin ? 'GEMINI CLI // LEGACY LOG' : 'GEMINI CLI // TERMINAL',
      theme: 'violet',
      primaryLabel: gcIdle ? (gcMissingBin ? 'NO gemini CLI' : 'NO RECENT LOGS') : 'TOKENS USED',
      primaryPct: gcIdle ? 0 : 100,
      ringText: gcIdle ? 'IDLE' : fmtNum(gc.totalTokens),
      secondaryLabel: 'RANGE TOKENS',
      secondaryPct: null,
      secondaryText: fmtNum(gc.totalTokens),
      status: gcIdle ? 'idle' : 'ok',
      badge: gcIdle ? (gcMissingBin ? 'LEGACY ONLY' : 'IDLE LOG') : 'TOKEN LOG',
      resetLabel: 'ACTIVITY',
      resetPrimary: `${gc.calls} CALLS`,
      resetSecondary: '--',
      costUsd: gcCost.costUsd || 0,
      cacheSavedUsd: gcCost.cacheSavedUsd || 0,
      calls5h: gc.calls,
      calls7d: gc.calls,
      usedText: `${fmtNum(gc.totalTokens)} TOKENS`,
      rawTokens5h: gc.totalTokens,
      description: gcMissingBin
        ? '這是獨立開源 Gemini CLI（指令 gemini，與 Antigravity CLI 的 agy 不同）。本機目前未安裝 gemini 指令，僅偵測到 ~/.gemini/tmp 的舊歷史檔；若平時沒用它，可點右上角 AGENTS 關閉隱藏。'
        : '掃描獨立開源 Gemini CLI（指令 gemini）的 ~/.gemini/tmp 本機紀錄統計 Token 消耗與等價 API 成本（非 Antigravity CLI agy）。',
    });
  }

  if (enabled.grok && agentsById.grok?.installed) {
    const gk = agentsById.grok;
    const gkCost = platformCostById.grok || { costUsd: 0, cacheSavedUsd: 0 };
    const gq = q.grok || {};
    const gkOfficial = Boolean(gq.hasOfficial && gq.remainingPercent !== null);
    const gkIdle = !gkOfficial && gk.calls === 0;
    cards.push({
      id: 'grok',
      filterKey: 'grok',
      code: 'GROK · CLI',
      shortCode: 'GROK',
      agentId: 'grok',
      isOfficial: gkOfficial,
      syncedAt: gq.updatedAt || null,
      agentLabel: gkOfficial ? 'GROK BUILD // OFFICIAL' : 'GROK BUILD // LOCAL CLI',
      theme: 'magenta',
      primaryLabel: gkOfficial ? 'PLAN OFFICIAL' : gkIdle ? 'NO RECENT LOGS' : 'TOKENS USED',
      primaryPct: gkOfficial ? Math.round(gq.remainingPercent) : gkIdle ? 0 : 100,
      ringText: gkOfficial ? null : gkIdle ? 'IDLE' : fmtNum(gk.totalTokens),
      secondaryLabel: gkOfficial ? '7D TOKENS' : 'RANGE TOKENS',
      secondaryPct: null,
      secondaryText: fmtNum(gkOfficial ? gq.tokens7d : gk.totalTokens),
      status: gkOfficial ? gq.status : gkIdle ? 'idle' : 'ok',
      badge: gkOfficial ? 'OFFICIAL LIVE' : gkIdle ? 'IDLE LOG' : 'CLI LOG',
      resetLabel: gkOfficial ? 'RESET' : 'ACTIVITY',
      resetPrimary: gkOfficial ? fmtDuration(gq.refreshInMs) : `${gk.calls} CALLS`,
      resetSecondary: '--',
      costUsd: gkCost.costUsd || 0,
      cacheSavedUsd: gkCost.cacheSavedUsd || 0,
      calls5h: gq.calls5h || 0,
      calls7d: gq.calls7d || 0,
      usedText: gkOfficial
        ? `7D ${fmtNum(gq.tokens7d)} TOKENS`
        : gkIdle
          ? '尚無本地對話紀錄（方案 % 需在 grok 內執行 /usage）'
          : `${fmtNum(gk.totalTokens)} TOKENS · ${gk.calls} CALLS`,
      rawTokens5h: gk.totalTokens,
      description: gkOfficial
        ? '直接透過 Grok CLI（grok usage --json）即時同步官方方案額度與重置倒數！'
        : '即時解析 ~/.grok/sessions 本機工作階段紀錄（支援 Grok Build ACP 串流格式）統計每次呼叫的 Token 與等價 API 成本；Grok 官方方案 % 目前僅能在 grok 內輸入 /usage 查看。',
    });
  }

  return cards;
}

// 繪製 VEKTOR 標誌（40×46 幾何線條徽章）
function renderVektorLogo() {
  return `
    <div class="v-logo" id="v-logo-btn" title="VEKTOR // AI TELEMETRY HUB">
      <svg viewBox="0 0 40 46" width="26" height="30" fill="none" stroke="#e7e4ee" stroke-width="1.6" stroke-linecap="round">
        <line x1="20" y1="3" x2="20" y2="14"/>
        <line x1="14" y1="7" x2="26" y2="7"/>
        <circle cx="20" cy="22" r="7"/>
        <circle cx="20" cy="22" r="2.4" fill="#e7e4ee" stroke="none"/>
        <line x1="8" y1="22" x2="12" y2="22"/>
        <line x1="28" y1="22" x2="32" y2="22"/>
        <line x1="16" y1="29" x2="12" y2="39"/>
        <line x1="24" y1="29" x2="28" y2="39"/>
      </svg>
      <span class="v-logo-sub">VZX</span>
    </div>
  `;
}

// 繪製圓環電量儀表（支援自訂文字如 IDLE / Token 數，避免無官方百分比的 CLI 誤顯示 100%）
function renderCardRing(pct, status, size = 84, noV2Logs = false, ringText = null) {
  const isCustomText = Boolean(ringText);
  const safe = noV2Logs || status === 'idle' ? 0 : Math.max(0, Math.min(100, Number(pct) || 0));
  const r = 34;
  const c = 2 * Math.PI * r;
  const off = c * (1 - safe / 100);
  const col = statusHex(status);
  const innerHtml = noV2Logs
    ? '--'
    : isCustomText
      ? `<span style="font-size:${size >= 120 ? 22 : 14}px;letter-spacing:0.06em">${esc(ringText)}</span>`
      : `${safe}<span>%</span>`;
  return `
    <div class="poster-ring-wrap">
      <svg viewBox="0 0 84 84" width="${size}" height="${size}">
        <circle cx="42" cy="42" r="${r}" fill="none" stroke="rgba(231,228,238,0.12)" stroke-width="4.5" stroke-dasharray="3 3"/>
        ${
          safe > 0
            ? `<circle cx="42" cy="42" r="${r}" fill="none" stroke="${col}" stroke-width="4.5" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 42 42)"/>`
            : ''
        }
      </svg>
      <div class="poster-ring-num" style="color:${col}">${innerHtml}</div>
    </div>
  `;
}

// 不再放置會遮住資料的實心黑色方格遮罩，確保任何重繪或低效能環境下卡片數據 100% 即時清晰可見
function renderBlockRevealMask() {
  return '';
}

// 渲染 VEKTOR 弧形微笑海報帶（或 5×2 方格模式）
function renderHeroStage(data, cards) {
  if (cards.length === 0) {
    return `<div class="v-empty">NO ACTIVE AGENTS — CLICK "AGENTS" TO ENABLE</div>`;
  }
  if (activeCardIdx >= cards.length) activeCardIdx = 0;
  const active = cards[activeCardIdx];
  const n = cards.length;
  const tickPct = n > 1 ? (activeCardIdx / (n - 1)) * 100 : 50;

  const cardsHtml = cards
    .map((card, idx) => {
      const dist = idx - activeCardIdx;
      const absD = Math.abs(dist);
      // 實作 VEKTOR LAB 的「微笑弧線」高度階梯與邊緣微傾角
      const stepScale = viewMode === 'grid' ? 1 : Math.max(0.82, 1 - absD * 0.085);
      const liftY = viewMode === 'grid' ? 0 : Math.min(26, absD * 12);
      const tiltDeg = viewMode === 'grid' ? 0 : Math.max(-4, Math.min(4, dist * 1.8));
      const idxLabel = String(idx + 1).padStart(2, '0');
      const secVal = card.secondaryText ?? `${card.secondaryPct}%`;

      return `
        <div
          class="poster-slot ${idx === activeCardIdx ? 'is-center' : ''} theme-${card.theme}"
          data-card-idx="${idx}"
          data-card-id="${esc(card.id)}"
          style="--step-scale:${stepScale};--lift-y:${liftY}px;--tilt:${tiltDeg}deg;"
        >
          <div class="poster-label">${idxLabel} ${esc(card.shortCode)}</div>
          <div class="poster-card">
            <div class="poster-scanlines"></div>
            <div class="poster-head">
              <span class="poster-badge ${card.badge === 'OFFICIAL LIVE' ? 'is-official' : ''}">${esc(card.badge)}</span>
              <span class="poster-dot" style="background:${statusHex(card.status)}"></span>
            </div>
            <div class="poster-center">
              ${renderCardRing(card.primaryPct, card.status, 86, card.noV2Logs, card.ringText)}
              <div class="poster-metric-lbl">${esc(card.primaryLabel)}</div>
            </div>
            <div class="poster-foot">
              <div class="poster-kv">
                <span>${esc(card.secondaryLabel)}</span>
                <strong>${esc(secVal)}</strong>
              </div>
              <div class="poster-kv">
                <span>${esc(card.resetLabel || 'RESET')}</span>
                <strong>${esc(card.resetPrimary)}</strong>
              </div>
              <div class="poster-kv poster-kv-cost">
                <span>API COST</span>
                <strong>${esc(fmtMoney(card.costUsd || 0, data))}</strong>
              </div>
            </div>
            ${renderBlockRevealMask(idx * 17)}
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="vektor-stage mode-${viewMode}">
      <div class="stage-kicker">— VEKTOR LAB / TELEMETRY HUB —</div>
      <div class="poster-band" id="poster-band">${cardsHtml}</div>
      <div class="stage-cross" id="stage-cross" title="點擊切換下一個 Agent 卡片並重新整理">
        <svg viewBox="0 0 36 36" width="28" height="28">
          <path d="M15 4h6v11h11v6H21v11h-6V21H4v-6h11z" fill="url(#crossGrad)" stroke="rgba(231,228,238,0.45)" stroke-width="1"/>
          <defs>
            <linearGradient id="crossGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#8b88a8"/>
              <stop offset="50%" stop-color="#e7e4ee"/>
              <stop offset="100%" stop-color="#60a5fa"/>
            </linearGradient>
          </defs>
        </svg>
      </div>
      <div class="stage-readout">
        <div class="readout-left">
          <div class="readout-idx">${String(activeCardIdx + 1).padStart(2, '0')} / ${String(n).padStart(2, '0')}</div>
          <div class="hero-title" id="hero-title">${esc(active.code)}</div>
        </div>
        <div class="readout-right">
          <div class="rule-hint"><span>CLICK TO SYNC · CLICK AGAIN FOR DETAILS</span><span>← →</span></div>
          <div class="v-rule"><span class="v-tick" style="left:${tickPct.toFixed(1)}%"></span></div>
        </div>
      </div>
    </div>
  `;
}

// 點擊卡片開啟的 VEKTOR LAB 裁切展開詳情疊層
function renderDetailOverlay(data, cards) {
  if (!detailCardId) return '';
  const card = cards.find((c) => c.id === detailCardId);
  if (!card) return '';
  const idx = cards.indexOf(card) + 1;
  // 精準區分 Antigravity 的 Gemini 池與 Claude/GPT 池，避免 AG·GEMINI 詳情混入 Claude 模型
  const agentModels = (data.models || []).filter((m) => {
    if (m.agent !== card.agentId) return false;
    if (card.id === 'ag-gemini') return m.id.toLowerCase().includes('gemini');
    if (card.id === 'ag-claude') return !m.id.toLowerCase().includes('gemini');
    return true;
  });

  return `
    <div class="detail-overlay open" id="detail-overlay">
      <button type="button" class="v-link overlay-close" id="close-overlay-btn">CLOSE [ESC]</button>
      <div class="overlay-grid">
        <div class="overlay-visual theme-${card.theme}">
          <div class="overlay-poster">
            <div class="poster-scanlines"></div>
            <div class="overlay-big-ring">${renderCardRing(card.primaryPct, card.status, 140, card.noV2Logs, card.ringText)}</div>
            <div class="overlay-stat-pills">
              <div><span>${esc(card.primaryLabel)}</span><strong>${card.noV2Logs ? '--' : card.ringText ? esc(card.ringText) : `${card.primaryPct}%`}</strong></div>
              <div><span>${esc(card.secondaryLabel)}</span><strong>${esc(card.secondaryText ?? `${card.secondaryPct}%`)}</strong></div>
              <div><span>${esc(card.resetLabel || 'NEXT RESET')}</span><strong>${esc(card.resetPrimary)}</strong></div>
              <div class="ov-cost-pill"><span>API EQUIV (${esc(currentRange.toUpperCase())})</span><strong>${esc(fmtMoney(card.costUsd || 0, data))}</strong></div>
            </div>
            <div class="ov-cost-foot">${esc(fmtUsd(card.costUsd || 0, data))} USD · CACHE 省 ${esc(fmtMoney(card.cacheSavedUsd || 0, data))}</div>
            ${renderBlockRevealMask(99)}
          </div>
        </div>
        <div class="overlay-info">
          <div class="overlay-kicker">TELEMETRY 0${idx} // ${esc(card.agentLabel)}</div>
          <h2 class="overlay-title">${esc(card.code)}</h2>
          <p class="overlay-desc">${esc(card.description)}</p>
          <div class="overlay-models">
            <div class="overlay-subhead">MODELS IN THIS AGENT (${agentModels.length})</div>
            ${
              agentModels.length > 0
                ? agentModels
                    .slice(0, 6)
                    .map(
                      (m) => `
                        <div class="ov-m-row">
                          <span>${esc(m.name)}</span>
                          <strong><b class="v-cost-accent">${esc(fmtMoney(m.costUsd || 0, data))}</b> <em>(${fmtNum(m.totalTokens)} · ${m.calls}×)</em></strong>
                        </div>
                      `
                    )
                    .join('')
                : `<div class="muted">本查詢區間內無呼叫紀錄</div>`
            }
          </div>
          <div class="overlay-actions">
            <button type="button" class="v-btn-primary" id="overlay-cal-btn">🎯 CALIBRATE THIS POOL</button>
            <button type="button" class="v-btn" id="overlay-filter-btn">FILTER ANALYTICS →</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

// 渲染精簡迷你模式（側邊欄窄版用）
function renderMiniView(data) {
  const pills = data.pills || [];
  const active = pills.find((p) => p.id === hoveredPillId) || pills[0] || null;

  return `
    <div class="v-shell mini-shell">
      <div class="mini-topbar">
        <span class="mini-brand">VZX // TELEMETRY</span>
        <div class="mini-actions">
          <button type="button" class="v-btn" id="refresh-btn" ${isLoading ? 'disabled' : ''}>↻</button>
          <button type="button" class="v-btn-primary" id="toggle-mini-btn">FULL HUB ↗</button>
        </div>
      </div>
      <div class="mini-pills-row">
        ${pills
          .map(
            (p) => `
              <div class="mini-pill ${active?.id === p.id ? 'selected' : ''}" data-pill-id="${esc(p.id)}">
                <span class="p-dot" style="background:${statusHex(p.status)}"></span>
                <span class="mini-short">${esc(p.short)}</span>
                <span class="mini-pct" style="color:${statusHex(p.status)}">${p.pct}%</span>
              </div>
            `
          )
          .join('')}
      </div>
      ${
        active
          ? `<div class="mini-detail" id="mini-detail-card">
               <div class="mini-detail-head">
                 <span>${esc(active.name)}</span>
                 <span class="poster-badge ${active.isOfficial ? 'is-official' : ''}">${active.isOfficial ? 'OFFICIAL' : 'WEIGHTED'}</span>
               </div>
               <div class="mini-detail-grid">
                 <div><span class="muted">${esc(active.primaryLabel)}</span><strong style="color:${statusHex(active.status)}">${active.pct}%</strong></div>
                 ${active.secondaryPct !== null && active.secondaryPct !== undefined ? `<div><span class="muted">${esc(active.secondaryLabel)}</span><strong>${active.secondaryPct}%</strong></div>` : ''}
                 <div><span class="muted">RESET</span><strong>${fmtDuration(active.refreshInMs)}</strong></div>
               </div>
               <div class="mini-detail-foot">TODAY ${fmtNum(data.totalTokens)} TOKENS · CACHE ${data.cacheHitRate}% · CLICK TO EXPAND</div>
             </div>`
          : ''
      }
    </div>
  `;
}

// 渲染設定／校準／Agent 開關抽屜
function renderDrawer(data) {
  if (!drawerMode) return '';
  const q = data.quotas;
  const enabled = data.config?.enabledAgents || {};

  if (drawerMode === 'rates') {
    const currMap = getCurrenciesMap(data);
    const activeCurr = getActiveCurrencyInfo(data);
    const activeModels = data.models || [];
    const seenTiers = new Set();
    const usedRateRows = [];
    for (const m of activeModels) {
      if (!m.rate || seenTiers.has(m.id)) continue;
      seenTiers.add(m.id);
      usedRateRows.push({
        name: m.name,
        agentName: m.agentName,
        tierLabel: m.rate.tierLabel,
        input: m.rate.input,
        cacheRead: m.rate.cacheRead,
        output: m.rate.output,
        costUsd: m.costUsd || 0,
        estimated: m.rate.estimated,
      });
    }
    return `
      <div class="v-drawer">
        <div class="v-drawer-title">API PRICING & FX // 等價 API 計價公式與多幣別匯率對照表</div>
        <div class="v-rate-formula">
          <strong>計價公式：</strong>等價成本 = (新輸入 ÷ 100萬 × Input) + (快取讀取 ÷ 100萬 × Cache) + (模型輸出/思考 ÷ 100萬 × Output)
          <div class="v-agent-sub" style="margin-top:4px;">為什麼「快取省下金額」這麼可觀？因為命中系統快取（Prompt Caching）的輸入單價通常只有原價的 5%～25%；Claude Code 快取寫入則依 Anthropic 官方標準按 1.25× 計算。</div>
          <div class="v-agent-sub" style="margin-top:3px;">精準度說明：Antigravity / Codex / Claude Code / Gemini CLI 直接讀取原廠實測 Token；Grok CLI 因本機檔僅寫總上下文數，快取與輸出拆分為增量推算；未公開單價的審查模型會標示「估算」。</div>
        </div>
        <div class="v-fx-bar">
          <span class="v-agent-sub">切換顯示幣別（以 1 USD 參考匯率換算，三端同步儲存）：</span>
          <div class="v-pills">
            ${Object.values(currMap)
              .map(
                (c) =>
                  `<button type="button" class="v-pill-btn ${c.code === activeCurr.code ? 'active' : ''}" data-curr="${esc(c.code)}">${esc(c.code)} ${esc(c.name)} (${c.rateFromUsd})</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="v-rate-table">
          <div class="v-rate-row v-rate-head">
            <span>模型名稱 / 計價級別</span>
            <span>INPUT /1M</span>
            <span>CACHE /1M</span>
            <span>OUTPUT /1M</span>
            <span>區間等價成本</span>
          </div>
          ${
            usedRateRows.length > 0
              ? usedRateRows
                  .map(
                    (r) => `
                      <div class="v-rate-row">
                        <span>${esc(r.name)} <em class="v-tag">${esc(r.tierLabel)}${r.estimated ? ' · 估算' : ''}</em></span>
                        <span>$${r.input}</span>
                        <span>$${r.cacheRead}</span>
                        <span>$${r.output}</span>
                        <strong class="v-cost-accent">${esc(fmtMoney(r.costUsd, data))}</strong>
                      </div>
                    `
                  )
                  .join('')
              : `<div class="muted">目前時間區間無模型呼叫紀錄；切換至 7D / 30D 即可檢視各模型單價。</div>`
          }
        </div>
        <div class="v-drawer-foot">
          <span class="v-agent-sub">單價基準：2026 年 12 月各原廠公開 API 費率（$/1M Tokens）</span>
          <div class="v-drawer-btns">
            <button type="button" class="v-btn-primary" id="close-drawer-btn">CLOSE</button>
          </div>
        </div>
      </div>
    `;
  }

  if (drawerMode === 'diag') {
    const d = data.diagnostics || {};
    const agy = d.agyCli || {};
    const grokDiag = d.grokCli || {};
    const dirsText = (d.brainDirs || []).length > 0 ? d.brainDirs.join(', ') : '未找到 ~/.gemini/*/brain';
    const agyBadge =
      agy.state === 'live'
        ? 'OFFICIAL LIVE'
        : agy.state === 'not_signed_in'
          ? '請執行 agy 登入'
          : agy.installed
            ? agy.state?.toUpperCase() || 'RETRYING'
            : '未安裝（本機推算）';
    const agySub =
      agy.state === 'live'
        ? `已直連 Google 官方額度（${agy.path || 'agy'} · 同步於 ${fmtTime(agy.updatedAt)}）`
        : agy.state === 'not_signed_in'
          ? '已安裝 agy CLI，請打開終端機輸入 agy 完成 Google 登入即可升級官方實時額度'
          : agy.error
            ? agy.error
            : '可執行 curl -fsSL https://antigravity.google/cli/install.sh | bash 安裝 agy 啟用官方直連';
    const grokBadge =
      grokDiag.state === 'live'
        ? 'OFFICIAL LIVE'
        : grokDiag.installed
          ? 'LOCAL LOG'
          : 'NOT INSTALLED';
    const grokSub =
      grokDiag.state === 'live'
        ? `已直連 Grok 官方額度（${grokDiag.path} · 同步於 ${fmtTime(grokDiag.updatedAt)}）`
        : grokDiag.installed
          ? `${grokDiag.path} · 掃描 ~/.grok/sessions（方案查詢：${grokDiag.error || '需在 grok 內執行 /usage'}）`
          : '未偵測到 Grok CLI';
    const reportLines = [
      `VEKTOR Model Usage v${data.version || '2.7.2'} 診斷報告`,
      `Antigravity CLI (agy): ${agy.state || 'not_installed'} (${agy.path || '未安裝'})`,
      `Grok CLI (grok): ${grokDiag.state || 'not_installed'} (${grokDiag.path || '未安裝'})`,
      `Node.js: ${d.nodeVersion || '--'} (${d.nodeExecPath || '--'})`,
      `Antigravity Brain 路徑: ${dirsText}`,
      `對話資料夾數: ${d.brainFolderCount ?? 0} / 2.0 日誌檔 (transcript.jsonl): ${d.transcriptCount ?? 0}`,
      `近 7 天 Antigravity 事件數: ${d.antigravityEvents ?? 0}`,
      `插件目錄存在: ${d.pluginDirExists ? 'YES' : 'NO'} / Antigravity MCP 已連線: ${d.mcpRegistered ? 'YES' : 'NO'}`,
    ];
    return `
      <div class="v-drawer">
        <div class="v-drawer-title">DIAGNOSTICS // 官方同步與新環境診斷中心</div>
        <div class="v-agent-list">
          <div class="v-agent-row">
            <div><div class="v-agent-name">Antigravity CLI 官方即時同步（agy usage）</div><div class="v-agent-sub">${esc(agySub)}</div></div>
            <span class="poster-badge ${agy.state === 'live' ? 'is-official' : ''}">${esc(agyBadge)}</span>
          </div>
          <div class="v-agent-row">
            <div><div class="v-agent-name">Grok CLI（grok usage / ~/.grok/sessions）</div><div class="v-agent-sub">${esc(grokSub)}</div></div>
            <span class="poster-badge ${grokDiag.state === 'live' ? 'is-official' : ''}">${esc(grokBadge)}</span>
          </div>
          <div class="v-agent-row">
            <div><div class="v-agent-name">Antigravity 2.0 用量日誌（transcript.jsonl）</div><div class="v-agent-sub">掃描路徑：${esc(dirsText)}（共 ${d.brainFolderCount ?? 0} 個對話夾）</div></div>
            <span class="poster-badge ${(d.transcriptCount || 0) > 0 ? 'is-official' : ''}">${(d.transcriptCount || 0) > 0 ? `OK · ${d.transcriptCount} 份` : '0 份（請升級 2.0 並聊一句）'}</span>
          </div>
          <div class="v-agent-row">
            <div><div class="v-agent-name">Antigravity 左側邊欄 MCP 插件連線</div><div class="v-agent-sub">若顯示未連線，請按 Cmd+Q 完全退出並重開 Antigravity 2.0</div></div>
            <span class="poster-badge ${d.mcpRegistered ? 'is-official' : ''}">${d.mcpRegistered ? 'CONNECTED' : '請重開 ANTIGRAVITY'}</span>
          </div>
          <div class="v-agent-row">
            <div><div class="v-agent-name">Node.js 執行環境</div><div class="v-agent-sub">${esc(d.nodeExecPath || '--')}</div></div>
            <span class="poster-badge is-official">${esc(d.nodeVersion || '--')}</span>
          </div>
        </div>
        <div class="v-drawer-foot">
          <span class="v-feedback ${feedbackIsError ? 'err' : ''}">${esc(feedbackMsg)}</span>
          <div class="v-drawer-btns">
            <button type="button" class="v-btn" id="copy-diag-btn" data-report="${esc(reportLines.join('\n'))}">COPY REPORT</button>
            <button type="button" class="v-btn-primary" id="close-drawer-btn">CLOSE</button>
          </div>
        </div>
      </div>
    `;
  }

  if (drawerMode === 'agents') {
    const items = (data.agents || [])
      .map(
        (a) => `
          <label class="v-agent-row">
            <div class="v-agent-left">
              <input type="checkbox" class="agent-chk" data-agent-id="${esc(a.id)}" ${a.enabled ? 'checked' : ''} />
              <div>
                <div class="v-agent-name"><span class="p-dot" style="background:${a.color}"></span>${esc(a.name)}</div>
                <div class="v-agent-sub">${
                  a.id === 'geminiCli' && a.binaryInstalled === false
                    ? 'LEGACY LOG ONLY · 未安裝 gemini CLI（非 agy）'
                    : a.installed
                      ? `DETECTED · ${fmtNum(a.totalTokens)} TOKENS · ${fmtMoney(a.costUsd || 0, data)}`
                      : 'NOT DETECTED ON THIS MAC'
                }</div>
              </div>
            </div>
            <span class="poster-badge">${a.enabled ? 'ON' : 'OFF'}</span>
          </label>
        `
      )
      .join('');
    return `
      <div class="v-drawer">
        <div class="v-drawer-title">AGENTS // 勾選要同步顯示在儀表板、懸浮小窗與 MENU BAR 的 AGENT</div>
        <div class="v-agent-list">${items}</div>
        <div class="v-drawer-foot">
          <span class="v-feedback ${feedbackIsError ? 'err' : ''}">${esc(feedbackMsg)}</span>
          <div class="v-drawer-btns">
            <button type="button" class="v-btn" id="close-drawer-btn">CLOSE</button>
            <button type="button" class="v-btn-primary" id="save-agents-btn" ${isBusyAction ? 'disabled' : ''}>${isBusyAction ? 'SAVING…' : 'SAVE'}</button>
          </div>
        </div>
      </div>
    `;
  }

  if (drawerMode === 'calibrate') {
    const g7Cur = Math.round(q.antigravityGemini.window7d.remainingPercent);
    const g5Cur = Math.round(q.antigravityGemini.window5h.remainingPercent);
    const c7Cur = Math.round(q.antigravityClaude.window7d.remainingPercent);
    const c5Cur = Math.round(q.antigravityClaude.window5h.remainingPercent);
    const cc7Cur = Math.round(q.claudeCode.window7d.remainingPercent);
    const cc5Cur = Math.round(q.claudeCode.window5h.remainingPercent);
    return `
      <div class="v-drawer">
        <div class="v-drawer-title">CALIBRATE // 一鍵對齊系統官方剩餘百分比（留空即略過；CODEX 已自動讀取官方數值）</div>
        <div class="v-cal-grid">
          <div class="v-cal-box">
            <div class="v-cal-head">ANTIGRAVITY · GEMINI</div>
            <label class="v-field"><span>WEEKLY %（目前 ${g7Cur}%）</span><input type="number" id="cal-g7" min="0" max="100" placeholder="92" value="${esc(calDraft.gemini7dPct)}"/></label>
            <label class="v-field"><span>5-HOUR %（目前 ${g5Cur}%）</span><input type="number" id="cal-g5" min="0" max="100" placeholder="72" value="${esc(calDraft.gemini5hPct)}"/></label>
          </div>
          <div class="v-cal-box">
            <div class="v-cal-head">ANTIGRAVITY · CLAUDE & GPT</div>
            <label class="v-field"><span>WEEKLY %（目前 ${c7Cur}%）</span><input type="number" id="cal-c7" min="0" max="100" placeholder="50" value="${esc(calDraft.claude7dPct)}"/></label>
            <label class="v-field"><span>5-HOUR %（目前 ${c5Cur}%）</span><input type="number" id="cal-c5" min="0" max="100" placeholder="0" value="${esc(calDraft.claude5hPct)}"/></label>
          </div>
          ${
            enabled.claudeCode
              ? `<div class="v-cal-box">
                   <div class="v-cal-head">CLAUDE CODE CLI</div>
                   <label class="v-field"><span>WEEKLY %（目前 ${cc7Cur}%）</span><input type="number" id="cal-cc7" min="0" max="100" placeholder="可留空" value="${esc(calDraft.claudeCode7dPct)}"/></label>
                   <label class="v-field"><span>5-HOUR %（目前 ${cc5Cur}%）</span><input type="number" id="cal-cc5" min="0" max="100" placeholder="可留空" value="${esc(calDraft.claudeCode5hPct)}"/></label>
                 </div>`
              : ''
          }
        </div>
        <div class="v-drawer-foot">
          <span class="v-feedback ${feedbackIsError ? 'err' : ''}">${esc(feedbackMsg)}</span>
          <div class="v-drawer-btns">
            <button type="button" class="v-btn" id="open-adv-from-cal">ADVANCED</button>
            <button type="button" class="v-btn" id="close-drawer-btn">CLOSE</button>
            <button type="button" class="v-btn-primary" id="run-calibrate-btn" ${isBusyAction ? 'disabled' : ''}>${isBusyAction ? 'ALIGNING…' : 'ALIGN NOW'}</button>
          </div>
        </div>
      </div>
    `;
  }

  if (drawerMode === 'advanced') {
    return `
      <div class="v-drawer">
        <div class="v-drawer-title">ADVANCED // 計費權重模式與手動滿格容量設定（單位：M）</div>
        <div class="v-adv-grid">
          <label class="v-field">
            <span>COUNT MODE</span>
            <select id="adv-mode">
              <option value="weighted" ${advDraft.countMode === 'weighted' ? 'selected' : ''}>WEIGHTED（輸入×1 + 快取×0.1 + 輸出×5）</option>
              <option value="non_cache" ${advDraft.countMode === 'non_cache' ? 'selected' : ''}>NON-CACHE（新輸入 + 輸出）</option>
              <option value="total" ${advDraft.countMode === 'total' ? 'selected' : ''}>RAW TOTAL（1:1:1）</option>
            </select>
          </label>
          <label class="v-field"><span>AG GEMINI 5H (M)</span><input type="number" id="adv-g5" step="0.1" value="${esc(advDraft.gemini5hM)}"/></label>
          <label class="v-field"><span>AG GEMINI 7D (M)</span><input type="number" id="adv-g7" step="0.5" value="${esc(advDraft.gemini7dM)}"/></label>
          <label class="v-field"><span>AG CLAUDE 5H (M)</span><input type="number" id="adv-c5" step="0.05" value="${esc(advDraft.claude5hM)}"/></label>
          <label class="v-field"><span>AG CLAUDE 7D (M)</span><input type="number" id="adv-c7" step="0.1" value="${esc(advDraft.claude7dM)}"/></label>
          <label class="v-field"><span>CLAUDE CODE 5H (M)</span><input type="number" id="adv-cc5" step="0.1" value="${esc(advDraft.claudeCode5hM)}"/></label>
        </div>
        <div class="v-drawer-foot">
          <div class="v-drawer-btns">
            <button type="button" class="v-btn-danger" id="reset-settings-btn">RESET DEFAULTS</button>
            <span class="v-feedback ${feedbackIsError ? 'err' : ''}">${esc(feedbackMsg)}</span>
          </div>
          <div class="v-drawer-btns">
            <button type="button" class="v-btn" id="close-drawer-btn">CLOSE</button>
            <button type="button" class="v-btn-primary" id="save-adv-btn" ${isBusyAction ? 'disabled' : ''}>SAVE</button>
          </div>
        </div>
      </div>
    `;
  }

  return '';
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  const data = currentData;
  if (!data) {
    root.innerHTML = `<div class="v-shell"><div class="v-empty">BOOTING VEKTOR TELEMETRY HUB…</div></div>`;
    return;
  }

  if (isMiniMode) {
    root.innerHTML = renderMiniView(data);
    bindEvents(root, []);
    return;
  }

  const cards = buildHeroCards(data);
  const agentTabs = [
    { id: 'all', name: 'ALL AGENTS' },
    ...(data.agents || []).filter((a) => a.enabled && a.installed),
  ];

  const totalTokens = data.totalTokens || 0;
  const cs = data.costSummary || {
    totalUsd: 0,
    inputUsd: 0,
    cacheUsd: 0,
    outputUsd: 0,
    cacheSavedUsd: 0,
  };
  const activeCurr = getActiveCurrencyInfo(data);
  const currMap = getCurrenciesMap(data);
  const isNonUsd = activeCurr.code !== 'USD';

  // 根據使用者點選的排序方式排列模型清單（BY COST 依等價花費 / BY TOKENS 依總 Token）
  const sortedModels = [...(data.models || [])].sort((a, b) =>
    modelSortBy === 'tokens'
      ? b.totalTokens - a.totalTokens
      : (b.costUsd || 0) - (a.costUsd || 0) || b.totalTokens - a.totalTokens
  );

  const modelsHtml =
    sortedModels.length > 0
      ? sortedModels
          .map((m, i) => {
            const tokPct = totalTokens > 0 ? Math.round((m.totalTokens / totalTokens) * 1000) / 10 : 0;
            const costPct =
              cs.totalUsd > 0 ? Math.round(((m.costUsd || 0) / cs.totalUsd) * 1000) / 10 : 0;
            const barPct = modelSortBy === 'tokens' ? tokPct : costPct;
            const hues = ['#5ef2b6', '#60a5fa', '#c084fc', '#f472b6', '#f7c948', '#38bdf8'];
            const col = hues[i % hues.length];
            const rateTxt = fmtRateTag(m.rate);
            return `
              <div class="v-m-row">
                <div class="v-m-head">
                  <span class="v-m-name">
                    <span class="p-dot" style="background:${col}"></span>
                    ${esc(m.name)}
                    <em class="v-tag">${esc(m.agentName)}</em>
                    ${rateTxt ? `<em class="v-tag v-tag-rate" title="API 參考單價 $/1M (Input / Cache / Output)">${esc(rateTxt)}</em>` : ''}
                  </span>
                  <span class="v-m-val">
                    <span class="v-m-cost-line"><strong class="v-cost-accent">${esc(fmtMoney(m.costUsd || 0, data))}</strong>${isNonUsd ? `<em class="v-cost-usd">${esc(fmtUsd(m.costUsd || 0, data))}</em>` : ''}</span>
                    <span class="v-m-tok-line">${fmtNum(m.totalTokens)} <em>${barPct}%</em></span>
                  </span>
                </div>
                <div class="v-bar"><div class="v-bar-fill" style="width:${Math.max(barPct, 2)}%;background:${col}"></div></div>
                <div class="v-m-meta">
                  <span>CALLS ${m.calls}</span>
                  <span>IN ${fmtNum(m.inputTokens)} (${esc(fmtMoney(m.inputCostUsd || 0, data))})</span>
                  <span>CACHE ${fmtNum(m.cacheReadTokens)} (${esc(fmtMoney(m.cacheCostUsd || 0, data))})</span>
                  <span>OUT ${fmtNum(m.outputTokens)} (${esc(fmtMoney(m.outputCostUsd || 0, data))})</span>
                  ${(m.cacheSavedUsd || 0) > 0.005 ? `<span class="v-saved-tag">省 ${esc(fmtMoney(m.cacheSavedUsd, data))}</span>` : ''}
                </div>
              </div>
            `;
          })
          .join('')
      : `<div class="v-empty">NO MODEL ACTIVITY IN THIS RANGE</div>`;

  // 各平台等價 API 成本對比區塊（永遠顯示所有啟用且有消耗的平台，點任一平台即可同步篩選）
  const activePlatforms = (data.platformCosts || [])
    .filter((p) => p.enabled && (p.calls > 0 || p.costUsd > 0))
    .sort((a, b) => b.costUsd - a.costUsd);
  const allPlatformsTotalUsd = activePlatforms.reduce((acc, p) => acc + (p.costUsd || 0), 0);
  const platformCostHtml =
    activePlatforms.length > 0
      ? `
        <div class="v-panel v-cost-panel">
          <div class="v-panel-head">
            <span>PLATFORM API EQUIVALENT COST // 各平台等價成本對比 (${esc(currentRange.toUpperCase())})</span>
            <span class="v-cost-head-right">
              <span>${isNonUsd ? `1 USD = ${activeCurr.rateFromUsd} ${activeCurr.code}` : 'USD BASE'}</span>
              <button type="button" class="v-inline-link" id="open-rates-inline">單價表 →</button>
            </span>
          </div>
          <div class="v-stack-bar" title="各平台等價 API 成本占比">
            ${activePlatforms
              .map((p) => {
                const pct = allPlatformsTotalUsd > 0 ? Math.max(2, (p.costUsd / allPlatformsTotalUsd) * 100) : 0;
                return `<div class="v-stack-seg" style="width:${pct.toFixed(1)}%;background:${p.color}" title="${esc(p.name)}：${esc(fmtMoney(p.costUsd, data))} (${esc(fmtUsd(p.costUsd, data))} · ${p.sharePct}%)"></div>`;
              })
              .join('')}
          </div>
          <div class="v-plat-grid">
            ${activePlatforms
              .map((p) => {
                const isSelected = currentAgent === p.id;
                return `
                  <button type="button" class="v-plat-chip ${isSelected ? 'active' : ''}" data-plat-filter="${esc(p.id)}">
                    <div class="v-plat-top">
                      <span class="v-plat-name"><span class="p-dot" style="background:${p.color}"></span>${esc(p.name)}</span>
                      <span class="v-plat-pct">${p.sharePct}%</span>
                    </div>
                    <div class="v-plat-val">
                      <strong>${esc(fmtMoney(p.costUsd, data))}</strong>
                      ${isNonUsd ? `<em>${esc(fmtUsd(p.costUsd, data))}</em>` : ''}
                    </div>
                    <div class="v-plat-sub">${fmtNum(p.totalTokens)} · ${p.calls} CALLS${p.cacheSavedUsd > 0.01 ? ` · 省 ${esc(fmtMoney(p.cacheSavedUsd, data))}` : ''}</div>
                  </button>
                `;
              })
              .join('')}
          </div>
        </div>
      `
      : '';

  const timeline = data.timeline || [];
  const maxB = timeline.reduce((acc, b) => Math.max(acc, b.totalTokens || 0), 0);
  const timelineHtml =
    timeline.length > 0
      ? `<div class="v-spectrum">
          ${timeline
            .map((b) => {
              const h = maxB > 0 ? Math.max(6, Math.round((b.totalTokens / maxB) * 100)) : 6;
              const lbl = b.label.includes(' ') ? b.label.split(' ')[1].slice(0, 2) + 'H' : b.label.slice(5);
              return `
                <div class="v-spec-col" title="${esc(b.label)} · ${fmtNum(b.totalTokens)} TOKENS · ${esc(fmtMoney(b.costUsd || 0, data))} (${b.calls}×)">
                  <div class="v-spec-area"><div class="v-spec-bar" style="height:${h}%"></div></div>
                  <div class="v-spec-lbl">${esc(lbl)}</div>
                </div>
              `;
            })
            .join('')}
        </div>`
      : `<div class="v-empty">NO SPECTRUM DATA</div>`;

  const convHtml =
    (data.topConversations || []).length > 0
      ? data.topConversations
          .map(
            (c) => `
              <div class="v-conv-row" title="等價成本 ${esc(fmtMoney(c.costUsd || 0, data))}（${esc(fmtUsd(c.costUsd || 0, data))} USD）">
                <div class="v-conv-left">
                  <div class="v-conv-title"><em class="v-tag">${esc(c.agentName)}</em>${esc(c.title)}</div>
                  <div class="v-conv-sub">${esc(c.models.join(' / '))} · ${c.calls} CALLS</div>
                </div>
                <div class="v-conv-right">
                  <div class="v-conv-cost">${esc(fmtMoney(c.costUsd || 0, data))}</div>
                  <div class="v-conv-tok">${fmtNum(c.totalTokens)}</div>
                </div>
              </div>
            `
          )
          .join('')
      : `<div class="v-empty">NO CONVERSATIONS</div>`;

  root.innerHTML = `
    <div class="v-shell">
      <header class="v-nav">
        <div class="v-nav-group">
          <button type="button" class="v-link" id="nav-view-btn">${viewMode === 'strip' ? 'LIST/GRID' : 'CURVE/STRIP'}</button>
          ${!isHttpMode ? `<button type="button" class="v-link" id="toggle-mini-btn">MINI MODE</button>` : `<button type="button" class="v-link" id="refresh-btn">SYNC ${isLoading ? '…' : '↻'}</button>`}
        </div>
        ${renderVektorLogo()}
        <div class="v-nav-group v-nav-right">
          <button type="button" class="v-link ${drawerMode === 'rates' ? 'active' : ''}" id="open-rates-btn">RATES</button>
          <button type="button" class="v-link ${drawerMode === 'diag' ? 'active' : ''}" id="open-diag-btn">DIAG</button>
          <button type="button" class="v-link ${drawerMode === 'agents' ? 'active' : ''}" id="open-agents-btn">AGENTS</button>
          <button type="button" class="v-link ${drawerMode === 'calibrate' ? 'active' : ''}" id="open-cal-btn">CALIBRATE</button>
        </div>
      </header>

      ${renderDrawer(data)}
      ${
        drawerMode !== 'diag' &&
        data.diagnostics &&
        ((data.diagnostics.agyCli?.state !== 'live' &&
          (data.diagnostics.brainFolderCount || 0) > 0 &&
          (data.diagnostics.transcriptCount || 0) === 0) ||
          (isHttpMode && data.diagnostics.pluginDirExists && !data.diagnostics.mcpRegistered))
          ? `<div class="v-drawer" style="padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:12px;border-color:rgba(247,201,72,0.45);">
               <span style="font-size:11px;color:#f7c948;">⚠️ ${
                 data.diagnostics.agyCli?.state !== 'live' &&
                 (data.diagnostics.transcriptCount || 0) === 0
                   ? '尚未偵測到 Antigravity 2.0 日誌或 agy CLI 官方同步（點 DIAG 查看一鍵解法）'
                   : 'Antigravity 尚未載入左側邊欄插件圖示（請按 Cmd+Q 完全退出並重開一次 Antigravity 2.0）'
               }</span>
               <button type="button" class="v-btn" id="banner-open-diag">開啟 DIAG 診斷</button>
             </div>`
          : ''
      }
      ${renderHeroStage(data, cards)}

      <section class="v-deck">
        <div class="v-deck-bar">
          <div class="v-pills">
            ${agentTabs
              .map((a) => {
                const isActive =
                  a.id === currentAgent ||
                  (a.id === 'antigravity' &&
                    (currentAgent === 'ag-gemini' || currentAgent === 'ag-claude'));
                const label =
                  a.id === 'antigravity' && currentAgent === 'ag-gemini'
                    ? 'Antigravity · Gemini'
                    : a.id === 'antigravity' && currentAgent === 'ag-claude'
                      ? 'Antigravity · Claude/GPT'
                      : a.name;
                return `<button type="button" class="v-pill-btn ${isActive ? 'active' : ''}" data-agent="${esc(a.id)}">${esc(label)}</button>`;
              })
              .join('')}
          </div>
          <div class="v-pills">
            ${RANGES.map(
              (r) =>
                `<button type="button" class="v-pill-btn ${r.id === currentRange ? 'active' : ''}" data-range="${r.id}">${r.label}</button>`
            ).join('')}
            <select id="currency-select" class="v-pill-select" title="切換 API 等價成本換算幣別">
              ${Object.values(currMap)
                .map(
                  (c) =>
                    `<option value="${esc(c.code)}" ${c.code === activeCurr.code ? 'selected' : ''}>${esc(c.code)} ${esc(c.symbol)}</option>`
                )
                .join('')}
            </select>
            <button type="button" class="v-pill-btn" id="refresh-btn-2" ${isLoading ? 'disabled' : ''}>${isLoading ? '…' : '↻'}</button>
          </div>
        </div>

        <div class="v-kpis">
          <div class="v-kpi v-kpi-cost">
            <span>API EQUIV COST · ${esc(currentRange.toUpperCase())}</span>
            <strong>${esc(fmtMoney(cs.totalUsd, data))}</strong>
            <em>${
              isNonUsd
                ? `${esc(fmtUsd(cs.totalUsd, data))} USD · 省 ${esc(fmtMoney(cs.cacheSavedUsd, data))}`
                : `CACHE 省 ${esc(fmtUsd(cs.cacheSavedUsd, data))} · 原價 ${esc(fmtUsd(cs.withoutCacheUsd || cs.totalUsd, data))}`
            }</em>
          </div>
          <div class="v-kpi"><span>TOTAL TOKENS</span><strong>${fmtNum(data.totalTokens)}</strong><em>${data.totalCalls} CALLS · ${data.totalConversations} SESSIONS</em></div>
          <div class="v-kpi"><span>CACHE HIT RATE</span><strong>${data.cacheHitRate}%</strong><em>READ ${fmtNum(data.cacheReadTokens)} · ${esc(fmtMoney(cs.cacheUsd, data))}</em></div>
          <div class="v-kpi"><span>FRESH INPUT</span><strong>${fmtNum(data.inputTokens)}</strong><em>API ${esc(fmtMoney(cs.inputUsd, data))}</em></div>
          <div class="v-kpi"><span>MODEL OUTPUT</span><strong>${fmtNum(data.outputTokens)}</strong><em>API ${esc(fmtMoney(cs.outputUsd, data))}</em></div>
        </div>

        ${platformCostHtml}

        <div class="v-panels-grid">
          <div class="v-panel">
            <div class="v-panel-head">
              <span>MODEL DISTRIBUTION</span>
              <span class="v-sort-group">
                <button type="button" class="v-mini-tab ${modelSortBy === 'cost' ? 'active' : ''}" data-sort="cost">BY COST</button>
                <button type="button" class="v-mini-tab ${modelSortBy === 'tokens' ? 'active' : ''}" data-sort="tokens">BY TOKENS</button>
                <span>${fmtTime(data.generatedAt)}</span>
              </span>
            </div>
            <div class="v-m-list">${modelsHtml}</div>
          </div>
          <div class="v-panel">
            <div class="v-panel-head"><span>USAGE SPECTRUM</span><span>${currentRange.toUpperCase()}</span></div>
            ${timelineHtml}
            <div class="v-panel-head" style="margin-top:14px"><span>TOP SESSIONS</span><span>BY API COST</span></div>
            <div class="v-conv-list">${convHtml}</div>
          </div>
        </div>
      </section>

      <footer class="v-footer">
        <button type="button" class="v-sfx ${sfxOn ? 'on' : ''}" id="sfx-btn">
          <svg viewBox="0 0 18 14" width="14" height="11" fill="none" stroke="currentColor" stroke-width="1.3">
            <path d="M1 5h3l4-3v10L4 9H1z"/>
            ${sfxOn ? `<path d="M11 4.5c1.2 1.2 1.2 3.8 0 5M13.5 2.5c2.2 2.2 2.2 6.8 0 9"/>` : ''}
          </svg>
          <span>SFX</span>
        </button>
        <span class="v-foot-muted">TELEMETRY HUB</span>
        <span class="v-foot-brand">VEKTOR</span>
        <span class="v-foot-muted">©2026</span>
        <div class="v-palettes">
          ${PALETTE_NAMES.map(
            (p) =>
              `<button type="button" class="v-pal ${p === activePalette ? 'active' : ''}" data-pal="${p}">${p === activePalette ? '▪ ' : ''}${p}</button>`
          ).join('')}
        </div>
      </footer>

      <div class="v-toast ${toastMsg ? 'show' : ''}" id="vektor-toast">${esc(toastMsg)}</div>
      ${renderDetailOverlay(data, cards)}
    </div>
  `;

  bindEvents(root, cards);
}

function focusCard(nextIdx, cards, { syncFilter = true } = {}) {
  if (!cards.length) return;
  const wrapped = ((nextIdx % cards.length) + cards.length) % cards.length;
  const targetCard = cards[wrapped];
  const nextFilter = targetCard?.filterKey || targetCard?.agentId || 'all';
  const changedCard = wrapped !== activeCardIdx;
  const changedFilter = syncFilter && nextFilter !== currentAgent;

  if (!changedCard && !changedFilter) return;
  activeCardIdx = wrapped;
  if (syncFilter) {
    currentAgent = nextFilter;
  }
  playBlip(1400, 0.04);
  render();
  if (changedCard) {
    triggerTitleScramble(targetCard.code);
  }
  if (changedFilter) {
    fetchLatest();
  }
}

function bindEvents(root, cards) {
  const navView = document.getElementById('nav-view-btn');
  if (navView) {
    navView.addEventListener('click', () => {
      viewMode = viewMode === 'strip' ? 'grid' : 'strip';
      revealSeed += 1;
      playBlip(520, 0.05);
      render();
    });
  }

  const logoBtn = document.getElementById('v-logo-btn');
  if (logoBtn) {
    logoBtn.addEventListener('click', () => {
      showToast(`VEKTOR LAB · ${cards.length} ACTIVE POOLS`);
      playBlip(660, 0.04);
    });
  }

  const toggleMini = document.getElementById('toggle-mini-btn');
  if (toggleMini) {
    toggleMini.addEventListener('click', () => {
      isMiniMode = !isMiniMode;
      playBlip(660, 0.04);
      render();
    });
  }

  root.querySelectorAll('.mini-pill').forEach((el) => {
    el.addEventListener('mouseenter', () => {
      const id = el.getAttribute('data-pill-id');
      if (id && id !== hoveredPillId) {
        hoveredPillId = id;
        render();
      }
    });
    el.addEventListener('click', () => {
      isMiniMode = false;
      render();
    });
  });

  const miniDetail = document.getElementById('mini-detail-card');
  if (miniDetail) {
    miniDetail.addEventListener('click', () => {
      isMiniMode = false;
      render();
    });
  }

  // 海報卡雙向連動：點擊任一卡片立刻同步切換焦點＋同步篩選下方分析數據；再點一次已同步的焦點卡才開啟詳情疊層
  root.querySelectorAll('.poster-slot').forEach((slot) => {
    slot.addEventListener('click', () => {
      const idx = Number(slot.getAttribute('data-card-idx'));
      const id = slot.getAttribute('data-card-id');
      const card = cards[idx];
      const targetFilter = card?.filterKey || card?.agentId || 'all';
      if (idx !== activeCardIdx || currentAgent !== targetFilter) {
        focusCard(idx, cards, { syncFilter: true });
      } else {
        detailCardId = id;
        playBlip(440, 0.06);
        render();
      }
    });
  });

  // 滾輪在海報帶上左右切換焦點卡片
  const band = document.getElementById('poster-band');
  if (band && viewMode === 'strip' && cards.length > 1) {
    let wheelLock = false;
    band.addEventListener(
      'wheel',
      (e) => {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (Math.abs(delta) < 18 || wheelLock) return;
        e.preventDefault();
        wheelLock = true;
        focusCard(activeCardIdx + (delta > 0 ? 1 : -1), cards);
        setTimeout(() => {
          wheelLock = false;
        }, 220);
      },
      { passive: false }
    );
  }

  const cross = document.getElementById('stage-cross');
  if (cross) {
    cross.addEventListener('click', () => {
      playBlip(220, 0.07);
      if (cards.length > 1) {
        focusCard(activeCardIdx + 1, cards);
      } else {
        fetchLatest();
      }
    });
  }

  // 詳情疊層按鈕
  const closeOverlay = document.getElementById('close-overlay-btn');
  if (closeOverlay) {
    closeOverlay.addEventListener('click', () => {
      detailCardId = null;
      playBlip(330, 0.04);
      render();
    });
  }
  const ovCal = document.getElementById('overlay-cal-btn');
  if (ovCal) {
    ovCal.addEventListener('click', () => {
      detailCardId = null;
      drawerMode = 'calibrate';
      render();
    });
  }
  const ovFilter = document.getElementById('overlay-filter-btn');
  if (ovFilter) {
    ovFilter.addEventListener('click', () => {
      const card = cards.find((c) => c.id === detailCardId);
      detailCardId = null;
      if (card) {
        currentAgent = card.filterKey || card.agentId;
        fetchLatest();
      } else {
        render();
      }
    });
  }

  // 下方分析篩選與刷新
  root.querySelectorAll('.v-pill-btn[data-range]').forEach((b) => {
    b.addEventListener('click', () => {
      const next = b.getAttribute('data-range');
      if (next && next !== currentRange) {
        currentRange = next;
        playBlip(880, 0.035);
        fetchLatest();
      }
    });
  });

  root.querySelectorAll('.v-pill-btn[data-agent]').forEach((b) => {
    b.addEventListener('click', () => {
      const next = b.getAttribute('data-agent');
      if (next && next !== currentAgent) {
        currentAgent = next;
        // 反向同步：點下方 Agent 頁籤時，上方海報帶焦點也自動移至對應卡片
        if (next !== 'all') {
          const matchIdx = cards.findIndex((c) => c.filterKey === next || c.agentId === next);
          if (matchIdx !== -1) activeCardIdx = matchIdx;
        }
        playBlip(880, 0.035);
        fetchLatest();
      }
    });
  });

  ['refresh-btn', 'refresh-btn-2'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('click', () => {
        playBlip(760, 0.04);
        revealSeed += 1;
        fetchLatest(true);
      });
    }
  });

  // 幣別切換（即時 0ms 更新畫面並同步儲存到設定檔，讓桌面懸浮窗也跟著換算）
  const applyCurrencyChange = async (nextCurr) => {
    if (!nextCurr) return;
    selectedCurrency = nextCurr;
    playBlip(920, 0.04);
    showToast(`CURRENCY → ${nextCurr}`);
    render();
    try {
      const next = await callBackend('settings', {
        currency: nextCurr,
        range: currentRange,
        agentFilter: currentAgent,
      });
      if (next) currentData = next;
      render();
    } catch {}
  };

  const currSelect = document.getElementById('currency-select');
  if (currSelect) {
    currSelect.addEventListener('change', (e) => applyCurrencyChange(e.target.value));
  }
  root.querySelectorAll('.v-pill-btn[data-curr]').forEach((b) => {
    b.addEventListener('click', () => applyCurrencyChange(b.getAttribute('data-curr')));
  });

  // 模型列表排序切換（BY COST / BY TOKENS）
  root.querySelectorAll('.v-mini-tab[data-sort]').forEach((b) => {
    b.addEventListener('click', () => {
      const next = b.getAttribute('data-sort');
      if (next && next !== modelSortBy) {
        modelSortBy = next;
        playBlip(720, 0.035);
        render();
      }
    });
  });

  // 點擊各平台等價成本卡片：立即同步篩選下方分析與上方海報焦點
  root.querySelectorAll('.v-plat-chip[data-plat-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-plat-filter');
      if (!target) return;
      const next = currentAgent === target ? 'all' : target;
      currentAgent = next;
      if (next !== 'all') {
        const matchIdx = cards.findIndex((c) => c.filterKey === next || c.agentId === next);
        if (matchIdx !== -1) activeCardIdx = matchIdx;
      }
      playBlip(880, 0.04);
      fetchLatest();
    });
  });

  // 抽屜開關（RATES 單價表 / DIAG 診斷 / AGENTS / CALIBRATE）
  ['open-rates-btn', 'open-rates-inline'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('click', () => {
        feedbackMsg = '';
        feedbackIsError = false;
        drawerMode = id === 'open-rates-inline' ? 'rates' : drawerMode === 'rates' ? null : 'rates';
        playBlip(660, 0.04);
        render();
      });
    }
  });

  ['open-diag-btn', 'banner-open-diag'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('click', () => {
        feedbackMsg = '';
        feedbackIsError = false;
        drawerMode = id === 'banner-open-diag' ? 'diag' : drawerMode === 'diag' ? null : 'diag';
        playBlip(660, 0.04);
        render();
      });
    }
  });

  const copyDiag = document.getElementById('copy-diag-btn');
  if (copyDiag) {
    copyDiag.addEventListener('click', async () => {
      const txt = copyDiag.getAttribute('data-report') || '';
      try {
        await navigator.clipboard.writeText(txt);
        feedbackMsg = '已複製診斷報告到剪貼簿！';
      } catch {
        feedbackMsg = txt;
      }
      render();
    });
  }

  const openAgents = document.getElementById('open-agents-btn');
  if (openAgents) {
    openAgents.addEventListener('click', () => {
      feedbackMsg = '';
      feedbackIsError = false;
      drawerMode = drawerMode === 'agents' ? null : 'agents';
      playBlip(660, 0.04);
      render();
    });
  }

  const openCal = document.getElementById('open-cal-btn');
  if (openCal) {
    openCal.addEventListener('click', () => {
      feedbackMsg = '';
      feedbackIsError = false;
      drawerMode = drawerMode === 'calibrate' ? null : 'calibrate';
      playBlip(660, 0.04);
      render();
    });
  }

  const openAdvFromCal = document.getElementById('open-adv-from-cal');
  if (openAdvFromCal) {
    openAdvFromCal.addEventListener('click', () => {
      drawerMode = 'advanced';
      const cfg = currentData?.config;
      if (cfg) {
        advDraft.countMode = cfg.countMode;
        advDraft.gemini5hM = cfg.pools.antigravityGemini.limit5hM;
        advDraft.gemini7dM = cfg.pools.antigravityGemini.limit7dM;
        advDraft.claude5hM = cfg.pools.antigravityClaude.limit5hM;
        advDraft.claude7dM = cfg.pools.antigravityClaude.limit7dM;
        advDraft.claudeCode5hM = cfg.pools.claudeCode.limit5hM;
      }
      render();
    });
  }

  const closeDrawer = document.getElementById('close-drawer-btn');
  if (closeDrawer) {
    closeDrawer.addEventListener('click', () => {
      drawerMode = null;
      feedbackMsg = '';
      render();
    });
  }

  // 輸入綁定
  const bindVal = (id, obj, k) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', (e) => { obj[k] = e.target.value; });
  };
  bindVal('cal-g7', calDraft, 'gemini7dPct');
  bindVal('cal-g5', calDraft, 'gemini5hPct');
  bindVal('cal-c7', calDraft, 'claude7dPct');
  bindVal('cal-c5', calDraft, 'claude5hPct');
  bindVal('cal-cc7', calDraft, 'claudeCode7dPct');
  bindVal('cal-cc5', calDraft, 'claudeCode5hPct');

  bindVal('adv-g5', advDraft, 'gemini5hM');
  bindVal('adv-g7', advDraft, 'gemini7dM');
  bindVal('adv-c5', advDraft, 'claude5hM');
  bindVal('adv-c7', advDraft, 'claude7dM');
  bindVal('adv-cc5', advDraft, 'claudeCode5hM');

  const advMode = document.getElementById('adv-mode');
  if (advMode) advMode.addEventListener('change', (e) => { advDraft.countMode = e.target.value; });

  const saveAgentsBtn = document.getElementById('save-agents-btn');
  if (saveAgentsBtn) {
    saveAgentsBtn.addEventListener('click', async () => {
      if (isBusyAction) return;
      const enabledAgents = {};
      root.querySelectorAll('.agent-chk').forEach((c) => {
        enabledAgents[c.getAttribute('data-agent-id')] = Boolean(c.checked);
      });
      isBusyAction = true;
      feedbackMsg = '';
      feedbackIsError = false;
      render();
      try {
        const next = await callBackend('settings', {
          enabledAgents,
          range: currentRange,
          agentFilter: currentAgent,
        });
        if (next) currentData = next;
        feedbackMsg = 'SYNCED ACROSS HUB, HUD & MENU BAR';
        playBlip(880, 0.05);
      } catch (err) {
        feedbackIsError = true;
        feedbackMsg = err.message;
      } finally {
        isBusyAction = false;
        render();
      }
    });
  }

  const runCalBtn = document.getElementById('run-calibrate-btn');
  if (runCalBtn) {
    runCalBtn.addEventListener('click', async () => {
      if (isBusyAction) return;
      const args = { range: currentRange, agentFilter: currentAgent };
      let count = 0;
      for (const [k, raw] of Object.entries(calDraft)) {
        if (String(raw).trim() !== '') {
          const v = Number(raw);
          if (!Number.isFinite(v) || v < 0 || v > 100) {
            feedbackIsError = true;
            feedbackMsg = 'ENTER A NUMBER BETWEEN 0 AND 100';
            render();
            return;
          }
          args[k] = v;
          count += 1;
        }
      }
      if (count === 0) {
        feedbackIsError = true;
        feedbackMsg = 'FILL AT LEAST ONE PERCENTAGE';
        render();
        return;
      }
      isBusyAction = true;
      feedbackMsg = '';
      feedbackIsError = false;
      render();
      try {
        const next = await callBackend('calibrate', args);
        if (next) {
          currentData = next;
          Object.keys(calDraft).forEach((k) => { calDraft[k] = ''; });
          feedbackMsg = 'CALIBRATED & SYNCED!';
          playBlip(980, 0.06);
        }
      } catch (err) {
        feedbackIsError = true;
        feedbackMsg = err.message;
      } finally {
        isBusyAction = false;
        render();
      }
    });
  }

  const saveAdvBtn = document.getElementById('save-adv-btn');
  if (saveAdvBtn) {
    saveAdvBtn.addEventListener('click', async () => {
      if (isBusyAction) return;
      isBusyAction = true;
      feedbackMsg = '';
      feedbackIsError = false;
      render();
      try {
        const next = await callBackend('settings', {
          countMode: advDraft.countMode,
          gemini5hM: Number(advDraft.gemini5hM),
          gemini7dM: Number(advDraft.gemini7dM),
          claude5hM: Number(advDraft.claude5hM),
          claude7dM: Number(advDraft.claude7dM),
          claudeCode5hM: Number(advDraft.claudeCode5hM),
          clearAnchors: true,
          range: currentRange,
          agentFilter: currentAgent,
        });
        if (next) currentData = next;
        feedbackMsg = 'SAVED!';
        playBlip(880, 0.05);
      } catch (err) {
        feedbackIsError = true;
        feedbackMsg = err.message;
      } finally {
        isBusyAction = false;
        render();
      }
    });
  }

  const resetBtn = document.getElementById('reset-settings-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
      if (isBusyAction) return;
      isBusyAction = true;
      render();
      try {
        const next = await callBackend('reset', {
          range: currentRange,
          agentFilter: currentAgent,
        });
        if (next) currentData = next;
        feedbackMsg = 'DEFAULTS RESTORED';
      } finally {
        isBusyAction = false;
        render();
      }
    });
  }

  // Footer: SFX 與五組調色盤
  const sfxBtn = document.getElementById('sfx-btn');
  if (sfxBtn) {
    sfxBtn.addEventListener('click', () => {
      sfxOn = !sfxOn;
      if (sfxOn) playBlip(660, 0.05);
      render();
    });
  }

  root.querySelectorAll('.v-pal').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.getAttribute('data-pal');
      if (p && PALETTES[p]) {
        activePalette = p;
        webglState.targetBase = [...PALETTES[p]];
        playBlip(540, 0.04);
        render();
      }
    });
  });
}

// 鍵盤左右方向鍵切換焦點卡、ESC 關閉詳情疊層
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && detailCardId) {
    detailCardId = null;
    render();
    return;
  }
  if (detailCardId || drawerMode || isMiniMode || !currentData) return;
  const cards = buildHeroCards(currentData);
  if (e.key === 'ArrowRight') focusCard(activeCardIdx + 1, cards);
  if (e.key === 'ArrowLeft') focusCard(activeCardIdx - 1, cards);
});

let fetchSeq = 0;

async function fetchLatest(force = false) {
  // 用序號鎖避免快速連點兩張卡片時，先送出的舊回應覆蓋掉後點的新篩選結果
  const mySeq = ++fetchSeq;
  const reqRange = currentRange;
  const reqAgent = currentAgent;
  isLoading = true;
  render();
  try {
    const next = await callBackend('stats', {
      range: reqRange,
      agent: reqAgent,
      force,
    });
    if (mySeq !== fetchSeq) return;
    if (next) {
      currentData = next;
      currentRange = next.range || currentRange;
      currentAgent = next.agentFilter || currentAgent;
    }
  } catch (err) {
    console.error('Refresh error:', err);
  } finally {
    if (mySeq === fetchSeq) {
      isLoading = false;
      render();
    }
  }
}

function setupAutoRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);
  if (autoRefresh) {
    refreshTimer = setInterval(() => {
      if (!drawerMode && !detailCardId) fetchLatest();
    }, AUTO_REFRESH_INTERVAL_MS);
  }
}

// 供原生 macOS 視窗再次打開時直接原地刷新（零整頁重載延遲）
window.__dashRefresh = fetchLatest;

// 啟動 WebGL 彩光背景與初始畫面
initGlassEdgeWebGL();
render();

if (isHttpMode) {
  await fetchLatest();
  setupAutoRefresh();
} else {
  mcpApp = new App({ name: 'Model Usage', version: '2.7.2' }, {});
  mcpApp.ontoolinput = ({ arguments: args }) => {
    if (args?.range) currentRange = args.range;
    if (args?.agent) currentAgent = args.agent;
    render();
  };
  mcpApp.ontoolresult = (result) => {
    if (result?.structuredContent) {
      currentData = result.structuredContent;
      currentRange = result.structuredContent.range || currentRange;
      currentAgent = result.structuredContent.agentFilter || currentAgent;
    }
    render();
  };
  mcpApp.onhostcontextchanged = (ctx) => {
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  };
  await mcpApp.connect();
  if (!currentData) await fetchLatest();
  setupAutoRefresh();
}
