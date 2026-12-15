import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { preview } from 'vite';
import { memoryRequest } from './memory.mjs';
import { workspaceRequest } from './workspace.mjs';

const root = resolve(import.meta.dirname, '..');
const host = '127.0.0.1';
const port = 47853;
const origin = 'http://' + host + ':' + port;
const gateway = 'http://127.0.0.1:3425/v1';
// Use the qualified routes only. Magpie also lists short aliases for these models.
const defaultModel = 'codex/gpt-6.3-astra';
const models = [
  defaultModel,
  'group/qwen-max',
  'group/qwen-flash',
  'qoder-cn/qwen-fast-latest',
  'deepseek/deepseek-pro',
  'deepseek/deepseek-flash',
];
const html = readFileSync(resolve(root, 'dist/index.html'), 'utf8')
  .replace('</head>', '<script src="/__petit/defaults.js"></script></head>');
const headers = readFileSync(resolve(root, 'dist/_headers'), 'utf8')
  .split(/\r?\n/).filter(line => /^  (Content-Security-Policy|X-Frame-Options|X-Content-Type-Options|Referrer-Policy|Permissions-Policy|Cross-Origin-Opener-Policy|Cross-Origin-Resource-Policy):/.test(line))
  .map(line => [line.slice(2, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]);

// Initialise only new browser profiles. No Magpie credentials are used in the page.
const defaults = `
try {
  if (localStorage.getItem('petit-planet-locale') === null)
    localStorage.setItem('petit-planet-locale', 'zh');
  if (localStorage.getItem('petit-agent-settings-v1') === null)
    localStorage.setItem('petit-agent-settings-v1', JSON.stringify({
      provider: 'custom', model: {custom: '${defaultModel}'}, customAuth: 'none',
      customBaseUrl: location.origin + '/magpie/v1', oversight: 'checkpoint'
    }));
} catch { /* Browser storage is disabled. */ }
`;

function reply(res, code, body, type = 'text/plain') {
  res.writeHead(code, {'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(body);
}
function fail(res, code, message) {
  reply(res, code, JSON.stringify({error: {message}}), 'application/json');
}

async function forward(req, res, path) {
  const signal = new AbortController();
  res.once('close', () => signal.abort());
  if (path === '/magpie/v1/models' && req.method === 'GET') {
    const response = await fetch(gateway + '/models', {signal: AbortSignal.any([signal.signal, AbortSignal.timeout(6000)])});
    if (!response.ok) return fail(res, response.status, 'Magpie 无法读取模型列表');
    const entries = new Map((await response.json()).data.map(row => [row.id, row]));
    const data = models.map(id => entries.get(id)).filter(Boolean);
    if (!data.length) return fail(res, 503, '本机 Magpie 暂无可用的已配置模型');
    return reply(res, 200, JSON.stringify({object: 'list', data}), 'application/json');
  }
  if (path !== '/magpie/v1/chat/completions' || req.method !== 'POST') return fail(res, 404, 'Unknown endpoint');
  if (req.headers.origin !== origin || !/^application\/json\b/i.test(req.headers['content-type'] || ''))
    return fail(res, 403, 'Only same-origin requests are accepted');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32 * 1024 * 1024) return fail(res, 413, '请求超过 32 MiB');
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return fail(res, 400, 'Invalid JSON'); }
  if (!models.includes(input?.model)) return fail(res, 400, '请选择本机模型列表中的模型');
  if (!Array.isArray(input.messages)) return fail(res, 400, '缺少有效的消息列表');
  // Send only the SDK payload. Never forward browser cookies or authentication.
  const response = await fetch(gateway + '/chat/completions', {
    method: 'POST', signal: signal.signal, redirect: 'error',
    headers: {'Content-Type': 'application/json', 'User-Agent': 'PetitMaker-Local'},
    body: JSON.stringify(input),
  });
  res.writeHead(response.status, {
    'Content-Type': response.headers.get('content-type') || 'application/json',
    'Cache-Control': 'no-store',
  });
  if (response.body) await pipeline(response.body, res);
  else res.end();
}

await preview({
  root, configFile: false, envDir: false, appType: 'mpa',
  preview: { host, port, strictPort: true, cors: false, open: false },
  plugins: [{
    name: 'petitmaker-local-magpie',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.headers.host !== host + ':' + port || (req.headers.origin && req.headers.origin !== origin))
          return reply(res, 403, 'Local only');
        for (const [name, value] of headers) res.setHeader(name, value);
        const path = req.url.split('?')[0];
        if (path === '/__petit/workspace') {
          void workspaceRequest(req, res, origin).catch(() => {
            if (!res.destroyed && !res.headersSent) reply(res, 500, JSON.stringify({
              error: '工作区读写失败，请检查目录权限、文件大小和 JSON 格式。'
            }), 'application/json');
          });
          return;
        }
        if (path === '/__petit/memory') {
          void memoryRequest(req, res, origin).catch(() => {
            if (!res.destroyed && !res.headersSent) reply(res, 500, JSON.stringify({
              error: '请检查本机记忆文件是否可读写，每份最多 8000 字。'
            }), 'application/json');
          });
          return;
        }
        if (path === '/__petit/status') return reply(res, 200, 'PetitMaker-Local');
        if (path === '/__petit/stop' && req.method === 'POST' && !req.headers.origin &&
            !req.headers['sec-fetch-site'] && req.headers['x-petit-control'] === 'stop') {
          res.setHeader('Connection', 'close');
          res.once('finish', () => { void server.close().finally(() => process.exit(0)); });
          return reply(res, 200, 'Stopping');
        }
        if (path.startsWith('/magpie/')) {
          void forward(req, res, path).catch(() => {
            if (res.headersSent || res.destroyed) res.destroy();
            else fail(res, 502, '无法连接本机 Magpie，请检查 127.0.0.1:3425');
          });
          return;
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, 'Method not allowed');
        if (path === '/__petit/defaults.js') return reply(res, 200, defaults, 'text/javascript');
        if (path === '/' || path === '/index.html') return reply(res, 200, html, 'text/html');
        next();
      });
    },
  }],
});
