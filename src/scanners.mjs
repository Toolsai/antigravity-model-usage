import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';

/**
 * 重要可調參數設定區（新手調整指南）
 * ------------------------------------------------------------
 * 1. MAX_SINGLE_FILE_BYTES：
 *    用途：避免遇到單一數百 MB 的超大舊紀錄檔時耗盡記憶體。
 * 2. FILE_PARSE_CACHE：
 *    用途：以 (檔案路徑, mtimeMs, size) 為鍵值的記憶體快取。
 *    為什麼這是效能關鍵？
 *    本機 Codex + Antigravity 紀錄可達上百 MB；若每 8 秒全量重讀會吃滿 CPU 導致介面卡死。
 *    加上逐檔快取後，沒變動的舊對話直接 0ms 命中記憶體，只重讀剛更新的 1～2 個檔案，速度提升數百倍！
 */
const MAX_SINGLE_FILE_BYTES = 80 * 1024 * 1024;
const TITLE_MAX_LENGTH = 52;
const HOME = os.homedir();

// 逐檔解析快取：Map<filePath, { mtimeMs, size, parsed }>
const FILE_PARSE_CACHE = new Map();

function getCachedFile(filePath, mtimeMs, size) {
  const hit = FILE_PARSE_CACHE.get(filePath);
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) {
    return hit.parsed;
  }
  return null;
}

function setCachedFile(filePath, mtimeMs, size, parsed) {
  // 容量上限設為 4000 個檔案（避免高用量 Codex 使用者有數百個 session 檔時發生快取抖動 thrashing）
  if (FILE_PARSE_CACHE.size > 4000) {
    const firstKey = FILE_PARSE_CACHE.keys().next().value;
    if (firstKey) FILE_PARSE_CACHE.delete(firstKey);
  }
  FILE_PARSE_CACHE.set(filePath, { mtimeMs, size, parsed });
}

function truncateTitle(text) {
  const clean = String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.length > TITLE_MAX_LENGTH
    ? `${clean.slice(0, TITLE_MAX_LENGTH)}…`
    : clean;
}

function extractAntigravityTitle(rawContent) {
  if (!rawContent || typeof rawContent !== 'string') return '';
  const match = rawContent.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  return truncateTitle(match ? match[1] : rawContent);
}

function findRecentFiles(rootDir, ext, cutoffMs, maxDepth = 6) {
  const found = [];
  if (!rootDir || !fs.existsSync(rootDir)) return found;

  function walk(dir, depth) {
    if (depth < 0) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth - 1);
      } else if (ent.name.endsWith(ext)) {
        try {
          const st = fs.statSync(full);
          if (st.size === 0 || st.size > MAX_SINGLE_FILE_BYTES) continue;
          if (cutoffMs !== null && st.mtimeMs < cutoffMs) continue;
          found.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // 略過無權限檔案
        }
      }
    }
  }

  walk(rootDir, maxDepth);
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/**
 * 1. 掃描 Antigravity 本機對話紀錄：
 * 自動搜尋 ~/.gemini 下所有包含 brain/ 的子資料夾（涵蓋 antigravity、beta、nightly 或其他變體），
 * 並回傳詳細診斷資訊（掃描路徑、brain 資料夾數、transcript.jsonl 數、是否偵測到舊版 .pb 檔）。
 */
async function parseAntigravityFile(transcriptPath, convId, mtimeMs, size) {
  const cached = getCachedFile(transcriptPath, mtimeMs, size);
  if (cached) return cached;

  let title = '';
  let lastStep = null;
  let lastCompletedAt = 0;
  const convEvents = [];

  const rl = readline.createInterface({
    input: fs.createReadStream(transcriptPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line) continue;
    const needTitle = !title && line.includes('"USER_INPUT"');
    const isModelStep = line.includes('"PLANNER_RESPONSE"') || line.includes('"input_tokens"');
    const isAnyStep = line.includes('"step_index"');
    if (!needTitle && !isModelStep && !isAnyStep) continue;

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    const stepTs = entry.created_at
      ? Date.parse(entry.created_at)
      : entry.timestamp
        ? Date.parse(entry.timestamp)
        : NaN;
    if (!Number.isNaN(stepTs)) {
      const hasTools = Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0;
      const hasContent = typeof entry.content === 'string' && entry.content.trim().length > 0;
      lastStep = {
        ts: stepTs,
        type: entry.type,
        status: entry.status,
        hasTools,
        hasContent,
      };
      if (entry.type === 'PLANNER_RESPONSE' && entry.status === 'DONE' && !hasTools && hasContent) {
        lastCompletedAt = Math.max(lastCompletedAt, stepTs);
      }
    }

    if (needTitle && entry.type === 'USER_INPUT') {
      title = extractAntigravityTitle(entry.content);
      continue;
    }
    if (Number.isNaN(stepTs)) continue;

    // 同時相容頂層欄位與嵌套 usage 欄位，並相容非 GENERIC 的 MODEL 步驟，避免不同 Antigravity 小版本欄位略異
    const u = entry.usage && typeof entry.usage === 'object' ? entry.usage : entry;
    const isModelResponse =
      entry.type === 'PLANNER_RESPONSE' ||
      (entry.source === 'MODEL' &&
        entry.type !== 'GENERIC' &&
        (typeof u.input_tokens === 'number' || typeof u.output_tokens === 'number'));
    if (!isModelResponse) continue;
    const inputTokens = Number(u.input_tokens) || 0;
    const cacheReadTokens = Number(u.cache_read_tokens || u.cache_read_input_tokens) || 0;
    const outputTokens = Number(u.output_tokens) || 0;
    if (inputTokens === 0 && cacheReadTokens === 0 && outputTokens === 0) continue;

    convEvents.push({
      agent: 'antigravity',
      convId: `ag:${convId}`,
      ts: stepTs,
      model: entry.model || u.model || 'unknown',
      inputTokens,
      cacheReadTokens,
      outputTokens,
    });
  }

  const parsed = {
    convId: `ag:${convId}`,
    title: title || `Antigravity ${convId.slice(0, 8)}`,
    events: convEvents,
    lastStep,
    lastCompletedAt,
  };
  setCachedFile(transcriptPath, mtimeMs, size, parsed);
  return parsed;
}

export async function scanAntigravity(scanCutoffMs) {
  const brainDirs = [];
  if (process.env.ANTIGRAVITY_BRAIN_DIR) {
    if (fs.existsSync(process.env.ANTIGRAVITY_BRAIN_DIR)) {
      brainDirs.push(process.env.ANTIGRAVITY_BRAIN_DIR);
    }
  } else {
    const geminiRoot = path.join(HOME, '.gemini');
    if (fs.existsSync(geminiRoot)) {
      try {
        for (const ent of fs.readdirSync(geminiRoot, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const cand = path.join(geminiRoot, ent.name, 'brain');
          if (fs.existsSync(cand)) brainDirs.push(cand);
        }
      } catch {
        // 忽略
      }
    }
  }

  const installed = brainDirs.length > 0;
  const events = [];
  const conversations = [];
  let brainFolderCount = 0;
  let transcriptCount = 0;

  // 診斷資訊：確認 MCP 工具註冊目錄是否已由 Antigravity 成功載入連線
  const mcpRegistered = fs.existsSync(
    path.join(HOME, '.gemini', 'antigravity', 'mcp', 'model-usage_model-usage', 'open_model_usage.json')
  );
  const pluginDirExists = fs.existsSync(
    path.join(HOME, '.gemini', 'config', 'plugins', 'model-usage', 'plugin.json')
  );

  if (!installed) {
    return {
      installed: false,
      brainDirs,
      brainFolderCount,
      transcriptCount,
      mcpRegistered,
      pluginDirExists,
      events,
      conversations,
    };
  }

  const now = Date.now();
  for (const brainDir of brainDirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of entries) {
      if (!dirent.isDirectory() || dirent.name === 'tempmediaStorage') continue;
      brainFolderCount += 1;
      const convId = dirent.name;
      const logDir = path.join(brainDir, convId, '.system_generated', 'logs');
      const primaryLog = path.join(logDir, 'transcript.jsonl');
      const fallbackLog = path.join(logDir, 'transcript_full.jsonl');
      const transcriptPath = fs.existsSync(primaryLog)
        ? primaryLog
        : fs.existsSync(fallbackLog)
          ? fallbackLog
          : null;
      if (!transcriptPath) continue;
      transcriptCount += 1;

      let st;
      try {
        st = fs.statSync(transcriptPath);
        if (st.size === 0 || st.size > MAX_SINGLE_FILE_BYTES) continue;
        if (scanCutoffMs !== null && st.mtimeMs < scanCutoffMs) continue;
      } catch {
        continue;
      }

      const parsed = await parseAntigravityFile(transcriptPath, convId, st.mtimeMs, st.size);
      const filteredEvents =
        scanCutoffMs === null
          ? parsed.events
          : parsed.events.filter((e) => e.ts >= scanCutoffMs);
      for (const ev of filteredEvents) events.push(ev);

      const lastStep = parsed.lastStep;
      const isFinalReply =
        lastStep &&
        lastStep.type === 'PLANNER_RESPONSE' &&
        lastStep.status === 'DONE' &&
        !lastStep.hasTools &&
        lastStep.hasContent;
      const isRunning =
        now - st.mtimeMs < 180_000 && Boolean(lastStep) && !isFinalReply;

      if (filteredEvents.length > 0 || isRunning) {
        conversations.push({
          id: parsed.convId,
          agent: 'antigravity',
          title: parsed.title,
          events: filteredEvents,
          taskState: isRunning ? 'running' : 'idle',
          lastUpdatedAt: Math.max(st.mtimeMs, lastStep?.ts || 0),
          lastCompletedAt: parsed.lastCompletedAt || (isFinalReply ? lastStep.ts : 0),
        });
      }
    }
  }

  return {
    installed,
    brainDirs,
    brainFolderCount,
    transcriptCount,
    mcpRegistered,
    pluginDirExists,
    events,
    conversations,
  };
}

/**
 * 2. 掃描 OpenAI Codex 本機工作階段（啟用逐檔快取 + 提取官方真實 rate_limits）
 */
async function parseCodexFile(file) {
  const cached = getCachedFile(file.path, file.mtimeMs, file.size);
  if (cached) return cached;

  let currentModel = 'codex';
  let title = '';
  let prevTotalTokens = -1;
  let lastEventType = '';
  let lastEventTs = 0;
  let lastCompletedAt = 0;
  let latestRateLimit = null;
  let latestRateLimitTs = 0;
  const convEvents = [];
  const convId = path.basename(file.path, '.jsonl');

  const rl = readline.createInterface({
    input: fs.createReadStream(file.path, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line) continue;

    // 快速字串過濾，跳過龐大的工具輸出與程式碼內容行，大幅節省 JSON.parse 時間
    const maybeModel = line.includes('"turn_context"') || line.includes('"session_meta"');
    const maybeToken = line.includes('"token_count"');
    const maybeTitle = !title && line.includes('"user_message"');
    const maybeLifecycle =
      line.includes('"task_complete"') ||
      line.includes('"turn_aborted"') ||
      line.includes('"task_started"');
    if (!maybeModel && !maybeToken && !maybeTitle && !maybeLifecycle) continue;

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    const evTs = entry.timestamp ? Date.parse(entry.timestamp) : NaN;
    if (!Number.isNaN(evTs) && entry.type === 'event_msg' && entry.payload?.type) {
      lastEventType = entry.payload.type;
      lastEventTs = Math.max(lastEventTs, evTs);
      if (lastEventType === 'task_complete') {
        lastCompletedAt = Math.max(lastCompletedAt, evTs);
      }
    }

    if (maybeModel) {
      const m = entry.payload?.model || entry.model;
      if (typeof m === 'string' && m.trim()) currentModel = m.trim();
    }

    if (maybeTitle && entry.payload?.type === 'user_message') {
      const msg = entry.payload?.message;
      if (typeof msg === 'string' && msg.trim()) title = truncateTitle(msg);
    }

    if (!maybeToken || entry.payload?.type !== 'token_count' || Number.isNaN(evTs)) continue;

    if (entry.payload?.rate_limits && evTs >= latestRateLimitTs) {
      const rlObj = entry.payload.rate_limits;
      if (rlObj.primary || rlObj.secondary) {
        latestRateLimitTs = evTs;
        latestRateLimit = {
          updatedAt: new Date(evTs).toISOString(),
          planType: rlObj.plan_type || null,
          credits: rlObj.credits || null,
          primary: rlObj.primary || null,
          secondary: rlObj.secondary || null,
        };
      }
    }

    const info = entry.payload?.info;
    const lastUsage = info?.last_token_usage;
    const totalUsage = info?.total_token_usage;
    if (!lastUsage) continue;

    const runningTotal = Number(totalUsage?.total_tokens);
    if (Number.isFinite(runningTotal) && runningTotal === prevTotalTokens) continue;
    if (Number.isFinite(runningTotal)) prevTotalTokens = runningTotal;

    const rawInput = Number(lastUsage.input_tokens) || 0;
    const cachedInput = Number(lastUsage.cached_input_tokens) || 0;
    const nonCachedInput = Math.max(0, rawInput - cachedInput);
    const outputTokens = Number(lastUsage.output_tokens) || 0;
    if (nonCachedInput === 0 && cachedInput === 0 && outputTokens === 0) continue;

    convEvents.push({
      agent: 'codex',
      convId: `cx:${convId}`,
      ts: evTs,
      model: currentModel,
      inputTokens: nonCachedInput,
      cacheReadTokens: cachedInput,
      outputTokens,
    });
  }

  const parsed = {
    convId: `cx:${convId}`,
    title: title || `Codex ${convId.slice(-10)}`,
    events: convEvents,
    lastEventType,
    lastEventTs,
    lastCompletedAt,
    latestRateLimit,
    latestRateLimitTs,
  };
  setCachedFile(file.path, file.mtimeMs, file.size, parsed);
  return parsed;
}

export async function scanCodex(scanCutoffMs) {
  const codexRoot = process.env.CODEX_HOME_DIR || path.join(HOME, '.codex');
  const sessionsDir = path.join(codexRoot, 'sessions');
  const installed = fs.existsSync(codexRoot);
  const events = [];
  const conversations = [];
  let latestRateLimit = null;
  let latestRateLimitTs = 0;

  if (!fs.existsSync(sessionsDir)) {
    return { installed, events, conversations, officialRateLimits: null };
  }

  const now = Date.now();
  // 只掃描查詢區間（預設 7 天）內的檔案以極大加速首次啟動；只有在找不到官方 rate_limits 時才往回補查最新 1 份檔案
  const files = findRecentFiles(sessionsDir, '.jsonl', scanCutoffMs, 6);

  for (const file of files) {
    const parsed = await parseCodexFile(file);
    if (parsed.latestRateLimit && parsed.latestRateLimitTs >= latestRateLimitTs) {
      latestRateLimitTs = parsed.latestRateLimitTs;
      latestRateLimit = parsed.latestRateLimit;
    }

    const filteredEvents =
      scanCutoffMs === null
        ? parsed.events
        : parsed.events.filter((e) => e.ts >= scanCutoffMs);
    for (const ev of filteredEvents) events.push(ev);

    const isFinished =
      parsed.lastEventType === 'task_complete' || parsed.lastEventType === 'turn_aborted';
    const isRunning =
      now - file.mtimeMs < 300_000 && Boolean(parsed.lastEventType) && !isFinished;

    if (filteredEvents.length > 0 || isRunning) {
      conversations.push({
        id: parsed.convId,
        agent: 'codex',
        title: parsed.title,
        events: filteredEvents,
        taskState: isRunning ? 'running' : 'idle',
        lastUpdatedAt: Math.max(file.mtimeMs, parsed.lastEventTs),
        lastCompletedAt: parsed.lastCompletedAt || (isFinished ? parsed.lastEventTs : 0),
      });
    }
  }

  // 若最近 7 天都沒用到 Codex，仍補讀最近 1 份歷史檔拿官方 rate_limits
  if (!latestRateLimit && scanCutoffMs !== null) {
    const olderFiles = findRecentFiles(sessionsDir, '.jsonl', now - 30 * 24 * 60 * 60 * 1000, 6);
    for (const f of olderFiles.slice(0, 3)) {
      const parsed = await parseCodexFile(f);
      if (parsed.latestRateLimit) {
        latestRateLimit = parsed.latestRateLimit;
        break;
      }
    }
  }

  return { installed, events, conversations, officialRateLimits: latestRateLimit };
}

/**
 * 3. 掃描 Claude Code 本機專案對話紀錄（啟用逐檔快取）
 */
async function parseClaudeFile(file) {
  const cached = getCachedFile(file.path, file.mtimeMs, file.size);
  if (cached) return cached;

  let title = '';
  const seenMsgIds = new Set();
  const convEvents = [];
  const convId = path.basename(file.path, '.jsonl');
  const projectSlug = path.basename(path.dirname(file.path));

  const rl = readline.createInterface({
    input: fs.createReadStream(file.path, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line) continue;
    const needTitle = !title && line.includes('"type":"user"');
    const isAssistant = line.includes('"usage"') && line.includes('"input_tokens"');
    if (!needTitle && !isAssistant) continue;

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (needTitle && entry.type === 'user') {
      const c = entry.message?.content;
      if (typeof c === 'string') title = truncateTitle(c);
      else if (Array.isArray(c)) {
        const tp = c.find((p) => p?.type === 'text' && p.text);
        if (tp) title = truncateTitle(tp.text);
      }
      continue;
    }

    if (!isAssistant || entry.type !== 'assistant') continue;
    const usage = entry.message?.usage;
    if (!usage) continue;

    const msgId = entry.message?.id;
    if (msgId) {
      if (seenMsgIds.has(msgId)) continue;
      seenMsgIds.add(msgId);
    }

    const ts = entry.timestamp ? Date.parse(entry.timestamp) : NaN;
    if (Number.isNaN(ts)) continue;

    const inputTokens =
      (Number(usage.input_tokens) || 0) + (Number(usage.cache_creation_input_tokens) || 0);
    const cacheReadTokens = Number(usage.cache_read_input_tokens) || 0;
    const outputTokens = Number(usage.output_tokens) || 0;
    if (inputTokens === 0 && cacheReadTokens === 0 && outputTokens === 0) continue;

    convEvents.push({
      agent: 'claudeCode',
      convId: `cc:${convId}`,
      ts,
      model: entry.message?.model || 'claude',
      inputTokens,
      cacheReadTokens,
      outputTokens,
    });
  }

  const parsed = {
    convId: `cc:${convId}`,
    title: title || `Claude Code (${projectSlug.slice(-18)})`,
    events: convEvents,
  };
  setCachedFile(file.path, file.mtimeMs, file.size, parsed);
  return parsed;
}

export async function scanClaudeCode(scanCutoffMs) {
  const claudeRoot = process.env.CLAUDE_HOME_DIR || path.join(HOME, '.claude');
  const projectsDir = path.join(claudeRoot, 'projects');
  const installed = fs.existsSync(claudeRoot);
  const events = [];
  const conversations = [];

  if (!fs.existsSync(projectsDir)) {
    return { installed, events, conversations };
  }

  const now = Date.now();
  const files = findRecentFiles(projectsDir, '.jsonl', scanCutoffMs, 4);

  for (const file of files) {
    const parsed = await parseClaudeFile(file);
    const filteredEvents =
      scanCutoffMs === null
        ? parsed.events
        : parsed.events.filter((e) => e.ts >= scanCutoffMs);
    for (const ev of filteredEvents) events.push(ev);

    if (filteredEvents.length > 0) {
      const lastEvTs = filteredEvents[filteredEvents.length - 1]?.ts || file.mtimeMs;
      const isRunning = now - file.mtimeMs < 90_000;
      conversations.push({
        id: parsed.convId,
        agent: 'claudeCode',
        title: parsed.title,
        events: filteredEvents,
        taskState: isRunning ? 'running' : 'idle',
        lastUpdatedAt: Math.max(file.mtimeMs, lastEvTs),
        lastCompletedAt: isRunning ? 0 : lastEvTs,
      });
    }
  }

  return { installed, events, conversations };
}

/**
 * 4. 掃描 Gemini CLI 本機對話紀錄（啟用逐檔快取）
 */
export async function scanGeminiCli(scanCutoffMs) {
  const tmpDir = path.join(HOME, '.gemini', 'tmp');
  const installed = fs.existsSync(tmpDir);
  const events = [];
  const conversations = [];

  if (!installed) {
    return { installed: false, events, conversations };
  }

  const now = Date.now();
  const files = findRecentFiles(tmpDir, '.json', scanCutoffMs, 4).filter((f) =>
    path.basename(f.path).startsWith('session-')
  );

  for (const file of files) {
    let parsed = getCachedFile(file.path, file.mtimeMs, file.size);
    if (!parsed) {
      let json;
      try {
        json = JSON.parse(fs.readFileSync(file.path, 'utf8'));
      } catch {
        continue;
      }
      if (!Array.isArray(json.messages)) continue;
      let title = '';
      const convEvents = [];
      const convId = json.sessionId || path.basename(file.path, '.json');
      for (const msg of json.messages) {
        if (!title && msg.type === 'user' && typeof msg.content === 'string') {
          title = truncateTitle(msg.content);
        }
        if (msg.type !== 'gemini' || !msg.tokens) continue;
        const ts = msg.timestamp ? Date.parse(msg.timestamp) : NaN;
        if (Number.isNaN(ts)) continue;
        const rawInput = Number(msg.tokens.input) || 0;
        const cached = Number(msg.tokens.cached) || 0;
        const inputTokens = Math.max(0, rawInput - cached);
        const outputTokens = (Number(msg.tokens.output) || 0) + (Number(msg.tokens.thoughts) || 0);
        if (inputTokens === 0 && cached === 0 && outputTokens === 0) continue;
        convEvents.push({
          agent: 'geminiCli',
          convId: `gc:${convId}`,
          ts,
          model: msg.model || 'gemini-cli',
          inputTokens,
          cacheReadTokens: cached,
          outputTokens,
        });
      }
      parsed = {
        convId: `gc:${convId}`,
        title: title || `Gemini CLI ${convId.slice(0, 8)}`,
        events: convEvents,
      };
      setCachedFile(file.path, file.mtimeMs, file.size, parsed);
    }

    const filteredEvents =
      scanCutoffMs === null
        ? parsed.events
        : parsed.events.filter((e) => e.ts >= scanCutoffMs);
    for (const ev of filteredEvents) events.push(ev);

    if (filteredEvents.length > 0) {
      const lastEvTs = filteredEvents[filteredEvents.length - 1]?.ts || file.mtimeMs;
      const isRunning = now - file.mtimeMs < 60_000;
      conversations.push({
        id: parsed.convId,
        agent: 'geminiCli',
        title: parsed.title,
        events: filteredEvents,
        taskState: isRunning ? 'running' : 'idle',
        lastUpdatedAt: Math.max(file.mtimeMs, lastEvTs),
        lastCompletedAt: isRunning ? 0 : lastEvTs,
      });
    }
  }

  return { installed, events, conversations };
}

/**
 * 5. 掃描 Grok CLI（Grok Build）本機工作階段（~/.grok/sessions 目錄下的 updates.jsonl 與 summary.json）
 * 同時相容 turn_completed / usage / token_usage 欄位格式並啟用逐檔快取。
 */
async function parseGrokUpdatesFile(file, summaryMeta) {
  const cached = getCachedFile(file.path, file.mtimeMs, file.size);
  if (cached) return cached;

  const convId = path.basename(path.dirname(file.path));
  let title = summaryMeta?.title || '';
  let currentModel = summaryMeta?.model || 'grok';
  let lastTs = 0;
  let lastCompletedAt = 0;
  const convEvents = [];

  const rl = readline.createInterface({
    input: fs.createReadStream(file.path, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line) continue;
    const maybeUsage =
      line.includes('token') || line.includes('usage') || line.includes('turn_completed');
    const maybeTitle = !title && (line.includes('"user"') || line.includes('user_message'));
    if (!maybeUsage && !maybeTitle) continue;

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    const rawTs = entry.timestamp || entry.created_at || entry.ts;
    const ts =
      typeof rawTs === 'number'
        ? rawTs < 1e12
          ? rawTs * 1000
          : rawTs
        : rawTs
          ? Date.parse(rawTs)
          : file.mtimeMs;
    if (Number.isFinite(ts)) lastTs = Math.max(lastTs, ts);

    if (entry.model || entry.model_id || entry.payload?.model) {
      currentModel = String(entry.model || entry.model_id || entry.payload?.model);
    }

    if (!title && (entry.role === 'user' || entry.type === 'user_message')) {
      const txt =
        typeof entry.content === 'string'
          ? entry.content
          : typeof entry.message === 'string'
            ? entry.message
            : '';
      if (txt) title = truncateTitle(txt);
    }

    const u =
      entry.usage ||
      entry.token_usage ||
      entry.payload?.usage ||
      entry.payload?.token_usage ||
      entry.turn_completed?.usage ||
      null;
    if (!u || typeof u !== 'object') continue;

    const rawIn = Number(u.input_tokens ?? u.prompt_tokens) || 0;
    const cachedIn = Number(u.cached_input_tokens ?? u.cache_read_tokens ?? u.cached_tokens) || 0;
    const nonCachedIn = Math.max(0, rawIn >= cachedIn ? rawIn - cachedIn : rawIn);
    const outTok =
      (Number(u.output_tokens ?? u.completion_tokens) || 0) +
      (Number(u.reasoning_tokens) || 0);
    if (nonCachedIn === 0 && cachedIn === 0 && outTok === 0) continue;

    if (Number.isFinite(ts)) lastCompletedAt = Math.max(lastCompletedAt, ts);
    convEvents.push({
      agent: 'grok',
      convId: `gk:${convId}`,
      ts: Number.isFinite(ts) ? ts : file.mtimeMs,
      model: currentModel,
      inputTokens: nonCachedIn,
      cacheReadTokens: cachedIn,
      outputTokens: outTok,
    });
  }

  const parsed = {
    convId: `gk:${convId}`,
    title: title || `Grok ${convId.slice(0, 8)}`,
    events: convEvents,
    lastTs: lastTs || file.mtimeMs,
    lastCompletedAt: lastCompletedAt || file.mtimeMs,
  };
  setCachedFile(file.path, file.mtimeMs, file.size, parsed);
  return parsed;
}

export async function scanGrok(scanCutoffMs) {
  const grokRoot = process.env.GROK_HOME || path.join(HOME, '.grok');
  const sessionsDir = path.join(grokRoot, 'sessions');
  const installed = fs.existsSync(grokRoot);
  const events = [];
  const conversations = [];

  if (!installed || !fs.existsSync(sessionsDir)) {
    return { installed, events, conversations };
  }

  const now = Date.now();
  const updateFiles = findRecentFiles(sessionsDir, 'updates.jsonl', scanCutoffMs, 5);

  for (const file of updateFiles) {
    let summaryMeta = null;
    try {
      const sumPath = path.join(path.dirname(file.path), 'summary.json');
      if (fs.existsSync(sumPath)) {
        const s = JSON.parse(fs.readFileSync(sumPath, 'utf8'));
        summaryMeta = {
          title: truncateTitle(s.session_summary || ''),
          model: s.current_model_id || 'grok',
        };
      }
    } catch {}

    const parsed = await parseGrokUpdatesFile(file, summaryMeta);
    const filteredEvents =
      scanCutoffMs === null
        ? parsed.events
        : parsed.events.filter((e) => e.ts >= scanCutoffMs);
    for (const ev of filteredEvents) events.push(ev);

    if (filteredEvents.length > 0) {
      const isRunning = now - file.mtimeMs < 90_000;
      conversations.push({
        id: parsed.convId,
        agent: 'grok',
        title: parsed.title,
        events: filteredEvents,
        taskState: isRunning ? 'running' : 'idle',
        lastUpdatedAt: Math.max(file.mtimeMs, parsed.lastTs),
        lastCompletedAt: isRunning ? 0 : parsed.lastCompletedAt,
      });
    }
  }

  return { installed, events, conversations };
}
