import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const VERSION = pkg.version || '2.0.0';

const pluginDistDir = path.join(__dirname, 'plugin', 'dist');
fs.mkdirSync(pluginDistDir, { recursive: true });

// 1. 打包後端雙模式引擎（Antigravity MCP Server + macOS HUD 本機 HTTP 橋接服務）成單一零依賴 server.cjs
await esbuild.build({
  entryPoints: [path.join(__dirname, 'src', 'server.mjs')],
  bundle: true,
  minify: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: path.join(pluginDistDir, 'server.cjs'),
});
console.log(
  `Built plugin/dist/server.cjs (${fs.statSync(path.join(pluginDistDir, 'server.cjs')).size} bytes)`
);

// 2. 打包統一互動儀表板（同時支援 Antigravity MCP App 與 macOS HUD 完整視窗）
const uiResult = await esbuild.build({
  entryPoints: [path.join(__dirname, 'src', 'app.js')],
  bundle: true,
  minify: true,
  format: 'esm',
  write: false,
});
const jsCode = uiResult.outputFiles[0].text;
const cssSource = fs.readFileSync(path.join(__dirname, 'src', 'styles.css'), 'utf8');

const appHtml = `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AI Agent 用量監控中心</title>
  <style>${cssSource}</style>
</head>
<body>
  <canvas id="vektor-bg"></canvas>
  <div id="app"></div>
  <script type="module">${jsCode}</script>
</body>
</html>
`;
fs.writeFileSync(path.join(pluginDistDir, 'app.html'), appHtml, 'utf8');
console.log(`Built plugin/dist/app.html (${Buffer.byteLength(appHtml, 'utf8')} bytes)`);

// 3. 複製 macOS 懸浮迷你膠囊 HTML 與 8 點驗收腳本（零外部依賴）
fs.copyFileSync(
  path.join(__dirname, 'src', 'hud.html'),
  path.join(pluginDistDir, 'hud.html')
);
console.log(
  `Copied plugin/dist/hud.html (${fs.statSync(path.join(pluginDistDir, 'hud.html')).size} bytes)`
);
const pluginBinDir = path.join(__dirname, 'plugin', 'bin');
fs.mkdirSync(pluginBinDir, { recursive: true });
fs.copyFileSync(path.join(__dirname, 'verify.mjs'), path.join(pluginBinDir, 'verify.mjs'));
fs.chmodSync(path.join(pluginBinDir, 'verify.mjs'), 0o755);
console.log(
  `Copied plugin/bin/verify.mjs (${fs.statSync(path.join(pluginBinDir, 'verify.mjs')).size} bytes)`
);

// 4. 若傳入 --zip，打包跨平台發行壓縮檔（含 Antigravity 插件 + macOS 原生 AI Usage HUD.app）
if (process.argv.includes('--zip')) {
  const releaseDir = path.join(__dirname, 'release');
  const stageRoot = path.join(releaseDir, '_stage');
  const stageDir = path.join(stageRoot, 'antigravity-model-usage');
  const zipName = `antigravity-model-usage-v${VERSION}.zip`;
  const zipPath = path.join(releaseDir, zipName);

  fs.rmSync(stageRoot, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath);

  const filesToInclude = [
    'README.md',
    'INSTALL_FOR_AI.md',
    'verify.mjs',
    'install.sh',
    'uninstall.sh',
    'Install-Mac.command',
    'Uninstall-Mac.command',
    'Install-Windows.bat',
    'Uninstall-Windows.bat',
  ];

  for (const rel of filesToInclude) {
    const src = path.join(__dirname, rel);
    if (fs.existsSync(src)) {
      const dest = path.join(stageDir, rel);
      if (rel.endsWith('.bat')) {
        const content = fs.readFileSync(src, 'utf8').replace(/\r?\n/g, '\r\n');
        fs.writeFileSync(dest, content, 'utf8');
      } else {
        fs.copyFileSync(src, dest);
      }
    }
  }

  fs.cpSync(path.join(__dirname, 'plugin'), path.join(stageDir, 'plugin'), {
    recursive: true,
    filter: (p) => !path.basename(p).startsWith('.DS_Store'),
  });

  // 另於套件根目錄提供獨立資料夾 install-skill/model-usage-setup/SKILL.md，方便朋友單獨匯入安裝 Skill
  const skillSrc = path.join(__dirname, 'plugin', 'skills', 'model-usage-setup', 'SKILL.md');
  if (fs.existsSync(skillSrc)) {
    const standaloneSkillDir = path.join(stageDir, 'install-skill', 'model-usage-setup');
    fs.mkdirSync(standaloneSkillDir, { recursive: true });
    fs.copyFileSync(skillSrc, path.join(standaloneSkillDir, 'SKILL.md'));
  }

  // 若已編譯 macOS 原生懸浮小窗 App，一併收進壓縮檔
  const macosAppSrc = path.join(__dirname, 'macos', 'AI Usage HUD.app');
  if (fs.existsSync(macosAppSrc)) {
    fs.cpSync(macosAppSrc, path.join(stageDir, 'macos', 'AI Usage HUD.app'), {
      recursive: true,
      filter: (p) => !path.basename(p).startsWith('.DS_Store'),
    });
  }

  const execFiles = [
    'install.sh',
    'uninstall.sh',
    'verify.mjs',
    'Install-Mac.command',
    'Uninstall-Mac.command',
    path.join('plugin', 'bin', 'start.sh'),
    path.join('plugin', 'bin', 'verify.mjs'),
    path.join('macos', 'AI Usage HUD.app', 'Contents', 'MacOS', 'AIUsageHUD'),
  ];
  for (const rel of execFiles) {
    const target = path.join(stageDir, rel);
    if (fs.existsSync(target)) {
      fs.chmodSync(target, 0o755);
    }
  }

  execFileSync('zip', ['-r', '-q', zipPath, 'antigravity-model-usage'], {
    cwd: stageRoot,
  });
  fs.rmSync(stageRoot, { recursive: true, force: true });

  const zipSize = fs.statSync(zipPath).size;
  console.log(`Packed release/${zipName} (${(zipSize / 1024).toFixed(1)} KB)`);
}
