import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  collectUsageStats,
  calibrateFromOfficialPct,
  updateSettings,
  markTasksRead,
  resetAllSettings,
  DEFAULT_RANGE,
} from './usage.mjs';

const APP_URI = 'ui://model-usage/app.html';

function resolveAssetPath(filename) {
  const scriptDir = path.dirname(path.resolve(process.argv[1] || '.'));
  const candidates = [
    path.join(scriptDir, filename),
    path.join(scriptDir, 'dist', filename),
    path.join(scriptDir, '..', 'plugin', 'dist', filename),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

const APP_HTML_PATH = process.env.MODEL_USAGE_APP_HTML || resolveAssetPath('app.html');
const HUD_HTML_PATH = process.env.MODEL_USAGE_HUD_HTML || resolveAssetPath('hud.html');

function fmtNum(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/**
 * 模式 A：僅監聽 127.0.0.1 隨機空埠的本機 HTTP 橋接服務（供 macOS 原生懸浮小窗 & Menu Bar 使用）。
 * 安全性設計：
 * - 綁定 127.0.0.1（不對區域網開放）
 * - 每次啟動隨機產生 256-bit Bearer Token，只有啟動它的原生 HUD App 才知道
 * - 啟動完成後只向 stdout 輸出一行 JSON `{port, token}` 供 Swift App 接手連線
 */
async function startHudHttpServer() {
  const token = crypto.randomBytes(24).toString('hex');

  // 2.5 秒請求合併快取：避免懸浮窗、Menu Bar 與大儀表板同時打 /api/stats 造成重複掃描
  const responseCache = new Map();
  const inFlight = new Map();

  async function getStatsCoalesced(range, agent, force = false) {
    const key = `${range}::${agent}`;
    const now = Date.now();
    if (!force) {
      const cached = responseCache.get(key);
      if (cached && now - cached.at < 2500) {
        return cached.data;
      }
      if (inFlight.has(key)) {
        return inFlight.get(key);
      }
    }
    const p = collectUsageStats(range, agent, null, { force })
      .then((data) => {
        responseCache.set(key, { at: Date.now(), data });
        return data;
      })
      .finally(() => {
        inFlight.delete(key);
      });
    inFlight.set(key, p);
    return p;
  }

  function invalidateStatsCache() {
    responseCache.clear();
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1024 * 1024) reject(new Error('Body too large'));
      });
      req.on('end', () => {
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  const httpServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const reqToken =
        url.searchParams.get('token') ||
        (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

      if (reqToken !== token) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Forbidden' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/dashboard') {
        const html = fs.readFileSync(APP_HTML_PATH, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/hud') {
        const html = fs.readFileSync(HUD_HTML_PATH, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/stats') {
        const range = url.searchParams.get('range') || DEFAULT_RANGE;
        const agent = url.searchParams.get('agent') || 'all';
        const force = url.searchParams.get('force') === '1';
        const stats = await getStatsCoalesced(range, agent, force);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(stats));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/calibrate') {
        const body = await readJsonBody(req);
        invalidateStatsCache();
        const stats = await calibrateFromOfficialPct(body);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(stats));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/settings') {
        const body = await readJsonBody(req);
        invalidateStatsCache();
        const stats = await updateSettings(body);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(stats));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/reset') {
        const body = await readJsonBody(req);
        invalidateStatsCache();
        const stats = await resetAllSettings(body.range, body.agentFilter);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(stats));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/tasks/read') {
        const body = await readJsonBody(req);
        invalidateStatsCache();
        const stats = await markTasksRead(body);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(stats));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err?.message || 'Internal error' }));
    }
  });

  await new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = httpServer.address();
  // 只印這一行供原生 Swift HUD App 讀取連線資訊
  process.stdout.write(JSON.stringify({ port: addr.port, token }) + '\n');
}

/**
 * 模式 B：標準 Antigravity 2.0 MCP App 伺服器（stdio JSON-RPC）
 */
async function startMcpServer() {
  const server = new Server(
    {
      name: 'model-usage',
      version: '2.7.2',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    }
  );

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: APP_URI,
        name: 'AI Usage Dashboard',
        description:
          '統一監控 Antigravity、OpenAI Codex、Claude Code 與 Gemini CLI 的用量、剩餘額度與精簡迷你模式',
        mimeType: 'text/html;profile=mcp-app',
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    if (request.params.uri !== APP_URI) {
      throw new Error(`Unknown resource URI: ${request.params.uri}`);
    }
    const html = fs.readFileSync(APP_HTML_PATH, 'utf8');
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
        },
      ],
    };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'open_model_usage',
        title: 'Model Usage',
        description:
          '開啟多 Agent 用量儀表板，監控 Antigravity（Gemini / Claude）、OpenAI Codex（官方真實額度）、Claude Code 與 Gemini CLI 的剩餘額度與 Token 消耗。',
        inputSchema: {
          type: 'object',
          properties: {
            range: {
              type: 'string',
              enum: ['5h', '24h', '7d', '30d', 'all'],
              description: '下方詳細分析時間範圍：5h、24h、7d、30d、all。預設 24h。',
            },
            agent: {
              type: 'string',
              enum: ['all', 'antigravity', 'ag-gemini', 'ag-claude', 'codex', 'claudeCode', 'geminiCli', 'grok'],
              description: '篩選特定 Agent／模型池或全部（all）。',
            },
          },
        },
        _meta: {
          ui: {
            resourceUri: APP_URI,
          },
          'com.google.antigravity/ui': {
            entrypoints: [
              { type: 'aux_pane', title: 'Model Usage' },
              { type: 'global', title: 'Model Usage' },
            ],
          },
        },
      },
      {
        name: 'get_usage_data',
        title: 'Get Usage Data',
        description: '供前端 UI 面板即時重新抓取多 Agent 用量統計。',
        inputSchema: {
          type: 'object',
          properties: {
            range: { type: 'string', enum: ['5h', '24h', '7d', '30d', 'all'] },
            agent: {
              type: 'string',
              enum: ['all', 'antigravity', 'ag-gemini', 'ag-claude', 'codex', 'claudeCode', 'geminiCli', 'grok'],
            },
            force: {
              type: 'boolean',
              description: '設為 true 時立刻重新向官方 agy CLI 同步最新即時額度。',
            },
          },
        },
        _meta: { ui: { visibility: ['app'] } },
      },
      {
        name: 'calibrate_quota',
        title: 'Calibrate Quota',
        description: '依官方剩餘百分比對齊校準 Antigravity 或 Claude Code 額度池。',
        inputSchema: {
          type: 'object',
          properties: {
            gemini5hPct: { type: 'number' },
            gemini7dPct: { type: 'number' },
            claude5hPct: { type: 'number' },
            claude7dPct: { type: 'number' },
            claudeCode5hPct: { type: 'number' },
            claudeCode7dPct: { type: 'number' },
            range: { type: 'string', enum: ['5h', '24h', '7d', '30d', 'all'] },
            agentFilter: { type: 'string' },
          },
        },
        _meta: { ui: { visibility: ['app'] } },
      },
      {
        name: 'save_quota_settings',
        title: 'Save Quota Settings',
        description: '儲存啟用的 Agent 開關、精簡模式、計算權重與各池容量設定。',
        inputSchema: {
          type: 'object',
          properties: {
            countMode: { type: 'string', enum: ['weighted', 'non_cache', 'total'] },
            currency: { type: 'string', enum: ['HKD', 'USD', 'TWD', 'CNY', 'JPY'] },
            enabledAgents: { type: 'object' },
            hud: { type: 'object' },
            gemini5hM: { type: 'number' },
            gemini7dM: { type: 'number' },
            claude5hM: { type: 'number' },
            claude7dM: { type: 'number' },
            claudeCode5hM: { type: 'number' },
            claudeCode7dM: { type: 'number' },
            clearAnchors: { type: 'boolean' },
            range: { type: 'string' },
            agentFilter: { type: 'string' },
          },
        },
        _meta: { ui: { visibility: ['app'] } },
      },
      {
        name: 'reset_quota_settings',
        title: 'Reset Quota Settings',
        description: '重設所有設定為預設值。',
        inputSchema: {
          type: 'object',
          properties: {
            range: { type: 'string' },
            agentFilter: { type: 'string' },
          },
        },
        _meta: { ui: { visibility: ['app'] } },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    const range = typeof args?.range === 'string' ? args.range : DEFAULT_RANGE;
    const agent = typeof args?.agent === 'string' ? args.agent : args?.agentFilter || 'all';

    if (name === 'calibrate_quota') {
      const stats = await calibrateFromOfficialPct({ ...args, range, agentFilter: agent });
      return {
        content: [{ type: 'text', text: '已完成官方百分比對齊校準！' }],
        structuredContent: stats,
      };
    }

    if (name === 'save_quota_settings') {
      const stats = await updateSettings({ ...args, range, agentFilter: agent });
      return {
        content: [{ type: 'text', text: '已儲存 Agent 與額度設定！' }],
        structuredContent: stats,
      };
    }

    if (name === 'reset_quota_settings') {
      const stats = await resetAllSettings(range, agent);
      return {
        content: [{ type: 'text', text: '已恢復預設設定。' }],
        structuredContent: stats,
      };
    }

    if (name !== 'open_model_usage' && name !== 'get_usage_data') {
      throw new Error(`Unknown tool: ${name}`);
    }

    const stats = await collectUsageStats(range, agent, null, {
      force: Boolean(args?.force),
    });
    const pillSummary = stats.pills
      .map((p) => `${p.name} ${p.primaryLabel}剩 ${p.pct}%`)
      .join('；');

    const costTxt = stats.costSummary
      ? `，等價 API 成本 ${stats.costSummary.formattedTotal}（${stats.costSummary.formattedUsd} USD，快取省下 ${stats.costSummary.formattedCacheSaved}）`
      : '';

    return {
      content: [
        {
          type: 'text',
          text: `Model Usage（${stats.range}）：總消耗 ${fmtNum(stats.totalTokens)} Tokens（${stats.totalCalls} 次呼叫，快取命中率 ${stats.cacheHitRate}%${costTxt}）。狀態摘要：${pillSummary || '尚無啟用中的額度池'}。`,
        },
      ],
      structuredContent: stats,
    };
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// 根據啟動參數決定執行哪一種服務模式
const isHudServer = process.argv.includes('--hud-server');
const main = isHudServer ? startHudHttpServer : startMcpServer;

main().catch((err) => {
  console.error('[model-usage] fatal error:', err);
  process.exit(1);
});
