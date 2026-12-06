/**
 * VEKTOR // AI 模型等價 API 成本與多幣別匯率換算引擎
 * ------------------------------------------------------------------
 * 為什麼需要獨立出這個計價模組？
 * 因為訂閱制使用者（Antigravity / Codex / Claude Code / Grok 等）平常只看到「剩餘 %」
 * 或「幾億個 Token」，很難直覺感受自己到底用掉了多少真實價值。
 * 本模組會把每一筆模型呼叫拆解為「新輸入 / 快取讀取 / 模型輸出（含思考）」三種 Token，
 * 精準對應各模型官方公開 API 每百萬 Token 單價（$/1M），並同時算出：
 *   1. 等價 API 實付金額（USD 美金）
 *   2. 換算後的常用貨幣金額（HKD 港幣 / TWD 新台幣 / CNY 人民幣 / JPY 日圓）
 *   3. 透過 Prompt Caching（快取命中）幫你省下多少 API 費用！
 *
 * 重要可調參數設定區（新手調整指南）
 * ------------------------------------------------------------------
 * 1. CURRENCIES（預設參考匯率，以 1 USD 換算）：
 *    - HKD: 7.83（港幣聯繫匯率約 7.75～7.85）
 *    - TWD: 33.05（新台幣）
 *    - CNY: 6.67（人民幣）
 *    - JPY: 160.60（日圓）
 *    加減影響：若未來匯率變動，直接修改對應的 rateFromUsd 數值並重新 build 即可。
 *
 * 2. MODEL_PRICING_RULES（各模型公開 API 單價，單位：美元 / 每百萬 Token）：
 *    - input：新送入（未命中快取）的輸入單價
 *    - cacheRead：命中系統快取的輸入單價（通常僅為 input 的 5%～25%，省非常多！）
 *    - output：模型輸出與思考（Reasoning）單價（通常最貴，約為 input 的 3～5 倍）
 *    加減影響：規則採「由上而下先比對精確型號、最後比對通用家族」順序；
 *    若官方調降或調漲某模型 API 費率，直接修改該列數字即可，所有圖表會自動重算。
 */

export const DEFAULT_CURRENCY = 'HKD';

export const CURRENCIES = {
  HKD: { code: 'HKD', symbol: 'HK$', name: '港幣', rateFromUsd: 7.83, decimals: 2 },
  USD: { code: 'USD', symbol: '$', name: '美元', rateFromUsd: 1.0, decimals: 2 },
  TWD: { code: 'TWD', symbol: 'NT$', name: '新台幣', rateFromUsd: 33.05, decimals: 0 },
  CNY: { code: 'CNY', symbol: '¥', name: '人民幣', rateFromUsd: 6.67, decimals: 2 },
  JPY: { code: 'JPY', symbol: 'JP¥', name: '日圓', rateFromUsd: 160.6, decimals: 0 },
};

export const VALID_CURRENCY_CODES = Object.keys(CURRENCIES);

/**
 * 2026 年 12 月公開 API 參考單價表（單位：USD / 1M Tokens）
 * 說明：match 為小寫比對函式，會依序由最具體到最通用匹配，避免把 Flash/Mini/Haiku 誤算成高價旗艦版。
 */
export const MODEL_PRICING_RULES = [
  // --- Google Gemini 4 家族（Antigravity / Gemini API） ---
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon / Argon',
    match: (m) => m.includes('gemini-4') && (m.includes('carbon') || m.includes('argon')),
    input: 4.0,
    cacheRead: 0.2,
    output: 20.0,
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    match: (m) => m.includes('gemini-4') && m.includes('neon'),
    input: 3.0,
    cacheRead: 0.15,
    output: 15.0,
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    match: (m) => m.includes('gemini-4') && m.includes('hydrogen'),
    input: 1.5,
    cacheRead: 0.075,
    output: 7.5,
  },

  // --- Google Gemini 3 / 2.5 / 2.0 家族 ---
  {
    id: 'gemini-3-flash',
    label: 'Gemini 3.x Flash',
    match: (m) => /gemini-3(\.\d+)?/.test(m) && m.includes('flash'),
    input: 0.75,
    cacheRead: 0.075,
    output: 3.75,
  },
  {
    id: 'gemini-3-pro',
    label: 'Gemini 3.x Pro',
    match: (m) => /gemini-3(\.\d+)?/.test(m),
    input: 2.0,
    cacheRead: 0.2,
    output: 12.0,
  },
  {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 / 2.0 Flash',
    match: (m) => m.includes('gemini') && (m.includes('flash') || m.includes('lite')),
    input: 0.3,
    cacheRead: 0.03,
    output: 2.5,
  },
  {
    id: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    match: (m) => m.includes('gemini-2.5') || (m.includes('gemini') && m.includes('pro')),
    input: 1.25,
    cacheRead: 0.125,
    output: 10.0,
  },

  // --- Anthropic Claude 5.x / 4.x / 3.x 家族 ---
  {
    id: 'claude-opus-5',
    label: 'Claude Opus 5.x',
    match: (m) => m.includes('claude') && m.includes('opus') && /opus[-_\s]?5/.test(m),
    input: 4.0,
    cacheRead: 0.2,
    output: 20.0,
  },
  {
    id: 'claude-sonnet-5',
    label: 'Claude Sonnet 5.x',
    match: (m) => m.includes('claude') && m.includes('sonnet') && /sonnet[-_\s]?5/.test(m),
    input: 2.0,
    cacheRead: 0.1,
    output: 10.0,
  },
  {
    id: 'claude-haiku-5',
    label: 'Claude Haiku 5.x',
    match: (m) => m.includes('claude') && m.includes('haiku') && /haiku[-_\s]?5/.test(m),
    input: 0.1,
    cacheRead: 0.01,
    output: 0.5,
  },
  {
    id: 'claude-opus-4-legacy',
    label: 'Claude Opus 4 / 4.1',
    match: (m) => m.includes('claude') && m.includes('opus') && /opus[-_\s]?4(?:[-.]?[01])(?:\b|$|-)/.test(m),
    input: 15.0,
    cacheRead: 1.5,
    output: 75.0,
  },
  {
    id: 'claude-opus-4',
    label: 'Claude Opus 4.5 / 4.6',
    match: (m) => m.includes('claude') && m.includes('opus'),
    input: 5.0,
    cacheRead: 0.5,
    output: 25.0,
  },
  {
    id: 'claude-haiku-4',
    label: 'Claude Haiku 4.x / 3.5',
    match: (m) => m.includes('claude') && m.includes('haiku'),
    input: 0.8,
    cacheRead: 0.08,
    output: 4.0,
  },
  {
    id: 'claude-sonnet',
    label: 'Claude Sonnet 4.x / 3.x',
    match: (m) => m.includes('claude'),
    input: 3.0,
    cacheRead: 0.3,
    output: 15.0,
  },

  // --- OpenAI GPT-6 / GPT-5 / Codex / o-Series 家族 ---
  {
    id: 'gpt-6-astra',
    label: 'GPT-6.2 Astra（旗艦）',
    match: (m) => m.includes('astra'),
    input: 8.0,
    cacheRead: 0.4,
    output: 40.0,
  },
  {
    id: 'gpt-6-sol',
    label: 'GPT-6.x Sol（主力）',
    match: (m) => m.includes('sol'),
    input: 2.0,
    cacheRead: 0.1,
    output: 10.0,
  },
  {
    id: 'gpt-6-terra',
    label: 'GPT-6.x Terra（均衡）',
    match: (m) => m.includes('terra'),
    input: 1.0,
    cacheRead: 0.05,
    output: 5.0,
  },
  {
    id: 'gpt-6-luna',
    label: 'GPT-6 / 5.6 Luna（輕量）',
    match: (m) => m.includes('luna'),
    input: 0.1,
    cacheRead: 0.01,
    output: 0.5,
  },
  {
    id: 'codex-auto-review',
    label: 'Codex Auto Review（審查估算）',
    match: (m) => m.includes('auto-review') || m.includes('review'),
    input: 1.0,
    cacheRead: 0.05,
    output: 5.0,
    estimated: true,
  },
  {
    id: 'gpt-mini-nano',
    label: 'GPT Mini / o4-mini',
    match: (m) => (m.includes('gpt') || m.includes('o4') || m.includes('o3')) && (m.includes('mini') || m.includes('nano')),
    input: 0.4,
    cacheRead: 0.1,
    output: 1.6,
  },
  {
    id: 'gpt-5-codex',
    label: 'GPT-5 / Codex 標準',
    match: (m) => m.includes('gpt-5') || m.includes('codex'),
    input: 2.5,
    cacheRead: 0.25,
    output: 15.0,
  },
  {
    id: 'openai-gpt-o3',
    label: 'OpenAI GPT-4.x / o3',
    match: (m) => m.includes('gpt') || /\bo[134]\b/.test(m),
    input: 2.0,
    cacheRead: 0.5,
    output: 8.0,
  },

  // --- xAI Grok 家族 ---
  {
    id: 'grok-fast',
    label: 'Grok Fast / Code Fast',
    match: (m) => m.includes('grok') && (m.includes('fast') || m.includes('mini')),
    input: 0.5,
    cacheRead: 0.125,
    output: 1.5,
  },
  {
    id: 'grok-3',
    label: 'Grok 3',
    match: (m) => m.includes('grok-3'),
    input: 3.0,
    cacheRead: 0.75,
    output: 15.0,
  },
  {
    id: 'grok-4',
    label: 'Grok 4.5 / 4.x',
    match: (m) => m.includes('grok'),
    input: 2.0,
    cacheRead: 0.5,
    output: 6.0,
  },

  // --- 通用兜底（遇見尚未收錄的新模型時仍可提供合理參考值，並標記 estimated） ---
  {
    id: 'gemini-fallback',
    label: 'Gemini 通用估算',
    match: (m) => m.includes('gemini'),
    input: 2.0,
    cacheRead: 0.2,
    output: 12.0,
    estimated: true,
  },
];

const GENERIC_FALLBACK_RATE = {
  id: 'generic-fallback',
  label: '通用旗艦模型估算',
  input: 2.0,
  cacheRead: 0.2,
  output: 10.0,
  estimated: true,
};

/**
 * 根據原始模型 ID 與所屬 Agent，查出最吻合的公開 API 單價物件。
 * 特別說明：Anthropic Claude 官方 API 對「快取寫入（cache_creation_input_tokens）」
 * 收取基本 Input 單價的 1.25 倍（5 分鐘快取），因此對 Claude 模型自動加上 cacheWrite = input * 1.25。
 */
export function resolveModelPricing(rawModel, agentId = '') {
  const norm = String(rawModel || '').toLowerCase().trim();
  const withCacheWrite = (r) => {
    const isClaude = norm.includes('claude') || agentId === 'claudeCode' || r.tierId.startsWith('claude');
    const cacheWrite = r.cacheWrite ?? (isClaude ? Math.round(r.input * 1.25 * 1000) / 1000 : r.input);
    return { ...r, cacheWrite };
  };
  for (const rule of MODEL_PRICING_RULES) {
    if (rule.match(norm)) {
      return withCacheWrite({
        tierId: rule.id,
        tierLabel: rule.label,
        input: rule.input,
        cacheRead: rule.cacheRead,
        output: rule.output,
        estimated: Boolean(rule.estimated),
      });
    }
  }
  // 若模型名稱為 unknown 或簡寫，依 Agent 所屬平台套用預設家族費率
  if (agentId === 'grok') {
    return withCacheWrite({ tierId: 'grok-4', tierLabel: 'Grok 4.5 / 4.x', input: 2.0, cacheRead: 0.5, output: 6.0, estimated: true });
  }
  if (agentId === 'claudeCode') {
    return withCacheWrite({ tierId: 'claude-sonnet', tierLabel: 'Claude Sonnet 估算', input: 3.0, cacheRead: 0.3, output: 15.0, estimated: true });
  }
  if (agentId === 'geminiCli') {
    return withCacheWrite({ tierId: 'gemini-fallback', tierLabel: 'Gemini CLI 估算', input: 2.0, cacheRead: 0.2, output: 12.0, estimated: true });
  }
  if (agentId === 'codex') {
    return withCacheWrite({ tierId: 'gpt-6-sol', tierLabel: 'Codex / GPT 估算', input: 2.0, cacheRead: 0.1, output: 10.0, estimated: true });
  }
  return withCacheWrite({
    tierId: GENERIC_FALLBACK_RATE.id,
    tierLabel: GENERIC_FALLBACK_RATE.label,
    input: GENERIC_FALLBACK_RATE.input,
    cacheRead: GENERIC_FALLBACK_RATE.cacheRead,
    output: GENERIC_FALLBACK_RATE.output,
    estimated: true,
  });
}

/**
 * 將單一事件或模型彙整的 Token 數換算成等價 API 美元成本與快取節省金額。
 * 保留 6 位小數精度供加總，避免數千筆微小呼叫各自四捨五入造成累計誤差。
 * 支援選填第 6 參數 cacheWriteTokens（例如 Claude Code 的 cache_creation_input_tokens，依 1.25× 計價）。
 */
export function calculateTokenCost(
  rawModel,
  inputTokens,
  cacheReadTokens,
  outputTokens,
  agentId = '',
  cacheWriteTokens = 0
) {
  const rate = resolveModelPricing(rawModel, agentId);
  const inp = Math.max(0, Number(inputTokens) || 0);
  const cw = Math.max(0, Number(cacheWriteTokens) || 0);
  const cac = Math.max(0, Number(cacheReadTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);

  const inputCostUsd = (inp / 1_000_000) * rate.input + (cw / 1_000_000) * rate.cacheWrite;
  const cacheCostUsd = (cac / 1_000_000) * rate.cacheRead;
  const outputCostUsd = (out / 1_000_000) * rate.output;
  const totalCostUsd = inputCostUsd + cacheCostUsd + outputCostUsd;

  // 若沒有 Prompt Caching，所有快取寫入與讀取 Token 原本都要以全額 Input 單價計費
  const withoutCacheCostUsd = ((inp + cw + cac) / 1_000_000) * rate.input + outputCostUsd;
  const cacheSavedUsd = Math.max(0, withoutCacheCostUsd - totalCostUsd);

  return {
    rate,
    inputCostUsd,
    cacheCostUsd,
    outputCostUsd,
    totalCostUsd,
    withoutCacheCostUsd,
    cacheSavedUsd,
  };
}

export function roundUsd(v, digits = 4) {
  const factor = 10 ** digits;
  return Math.round((Number(v) || 0) * factor) / factor;
}

export function getCurrencyInfo(code) {
  const upper = String(code || DEFAULT_CURRENCY).toUpperCase();
  return CURRENCIES[upper] || CURRENCIES[DEFAULT_CURRENCY];
}

export function convertUsd(usd, currencyCode = DEFAULT_CURRENCY) {
  const info = getCurrencyInfo(currencyCode);
  return (Number(usd) || 0) * info.rateFromUsd;
}

/**
 * 格式化顯示金額（例如：$12.40、HK$97.10、NT$410、$0.004）
 * 邊界條件：極小金額（介於 $0.0001 與 $0.01）顯示 3 位小數，避免輕量對話顯示成 $0.00 讓使用者誤以為免費。
 */
export function formatCurrencyValue(usd, currencyCode = DEFAULT_CURRENCY) {
  const info = getCurrencyInfo(currencyCode);
  const converted = convertUsd(usd, info.code);
  if (converted <= 0) return `${info.symbol}0.00`;
  if (converted < 0.01) return `${info.symbol}${converted.toFixed(3)}`;
  if (converted >= 1000 && info.decimals === 0) {
    return `${info.symbol}${Math.round(converted).toLocaleString('en-US')}`;
  }
  const digits = converted >= 100 && info.decimals === 0 ? 0 : info.decimals;
  return `${info.symbol}${converted.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}
