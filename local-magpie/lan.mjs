import { randomBytes, randomInt, createHmac } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { preview } from 'vite';
import qrCode from 'qrcode-generator';
import { root as dataRoot, folder, regular, read, uuid } from './design-files.mjs';

const port = 47854;
// Serve exactly one private /24. A multi-homed host must select the interface explicitly.
const privateIPv4 = /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/;
let lanPrefix = '';
const secret = randomBytes(32);
const failures = new Map();
const client = readFileSync(join(import.meta.dirname, 'pair.js'), 'utf8');
const pairTemplate = readFileSync(join(import.meta.dirname, 'pair.html'), 'utf8');
let url = '';
let error = '尚未连接局域网';
let code, ticket, deadline = 0;

function reply(res, status, value, type = 'application/json') {
  res.writeHead(status, {'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(type === 'application/json' ? JSON.stringify(value) : value);
}

function page(res, content, local = false) {
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const body = pairTemplate.replace('<!--content-->', content)
    .replace('<!--script-->', local ? '<script src="/local.js" defer></script>' : '<script src="/pair.js" defer></script>');
  reply(res, 200, body, 'text/html');
}

/** This handler is mounted on loopback only. No code or QR is sent to the LAN endpoint. */
export function pairingPage(req, res) {
  if (req.method !== 'GET' || (req.headers['sec-fetch-dest'] && req.headers['sec-fetch-dest'] !== 'document'))
    return reply(res, 403, {error: '请从桌面快捷方式打开'});
  if (!url) return page(res, '<h1>局域网未启动</h1><p>' + error + '</p><p>连接家庭网络后，请通过桌面快捷方式停止并重新打开谷地工坊。</p>', true);
  if (Date.now() + 90000 >= deadline) {
    code = String(randomInt(100000, 1000000));
    ticket = randomBytes(24).toString('base64url');
    deadline = Date.now() + 10 * 60000;
  }
  const qr = qrCode(0, 'M');
  qr.addData(url + '/#pair=' + ticket);
  qr.make();
  const expires = new Date(deadline).toLocaleTimeString('zh-CN', {hour:'2-digit',minute:'2-digit',hour12:false});
  page(res, `<h1>在其他设备上查看</h1>
    <p>将手机或平板连接到同一局域网，使用相机扫码。</p>
    <div class="qr">${qr.createSvgTag({cellSize:5, margin:18, scalable:true})}</div>
    <p>也可以在设备浏览器中输入</p><strong class="address">${url}/</strong>
    <div class="code"><span>配对码</span><b>${code}</b></div>
    <p class="note">有效至 ${expires}，过期后刷新本页。只向自己的设备展示此码。</p>
    <footer>配对设备可查看所有已同步的地图。停止共享后，设备需要重新配对。本机编辑不受影响。</footer>
    <button id="stop">停止共享</button>`, true);
}

function signedCookie(address) {
  return createHmac('sha256', secret).update(address).digest('base64url');
}

async function pair(req, res, address) {
  if (req.method !== 'POST' || req.headers.origin !== url || req.headers['content-type'] !== 'application/json')
    return reply(res, 403, {error:'仅允许本页面配对'});
  if (Number(req.headers['content-length']) > 192) return reply(res, 413, {});
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 192) return reply(res, 413, {});
  }
  let value;
  try { value = JSON.parse(text)?.code; } catch { return reply(res, 400, {}); }
  if (!deadline || Date.now() >= deadline) return reply(res, 401, {error:'请在电脑上打开“谷地工坊 - 局域网”，刷新配对码。'});
  const recent = (failures.get(address) || []).filter(time => Date.now() - time < 60000);
  if (recent.length >= 5) return reply(res, 429, {error:'请稍等一分钟再试。'});
  if (typeof value !== 'string' || (value !== code && value !== ticket)) {
    failures.set(address, [...recent, Date.now()]);
    return reply(res, 401, {error:'配对码不正确，请核对电脑上显示的数字。'});
  }
  failures.delete(address);
  res.setHeader('Set-Cookie', 'petit_view=' + signedCookie(address) + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800');
  return reply(res, 200, {ok:true});
}

const listDir = join(dataRoot, 'designs');
const mapCache = new Map();
function published(id) {
  const dir = folder(id);
  const file = join(dir, 'map.json');
  const stat = regular(file);
  if (!stat) return null;
  const stamp = [stat.ino, stat.size, stat.mtimeMs].join('-');
  const cached = mapCache.get(id);
  if (cached?.stamp === stamp) return cached;
  const meta = JSON.parse(read(join(dir, '.workspace.json')));
  if (meta.stamp !== stamp || !uuid.test(meta.revision)) return null;
  const data = JSON.parse(read(file));
  if (data.metadata?.designId !== id || data.metadata.workspaceRevision !== meta.revision) return null;
  // Explicit map fields only. No private workspace files, history, notes, model or provenance ledger.
  const {version, templateId, template, cells, objects, footprints, annotations} = data;
  const map = {version, templateId, template, cells, objects, footprints,
    annotations: annotations?.visible === false ? undefined : annotations, metadata:{savedAt:meta.updated}};
  const item = {id, title: String(meta.title || '我的星球').slice(0,120), updated:meta.updated, revision:meta.revision};
  const entry = {item, map, stamp};
  if (mapCache.size >= 12) mapCache.delete(mapCache.keys().next().value);
  mapCache.set(id, entry);
  return entry;
}

function listMaps() {
  const maps = [];
  let dirs;
  try { dirs = readdirSync(listDir, {withFileTypes:true}); } catch { return maps; }
  for (const dir of dirs) {
    if (!dir.isDirectory() || !uuid.test(dir.name)) continue;
    try {
      const entry = published(dir.name);
      if (entry) maps.push(entry.item);
    } catch { /* Ignore a map which is being written or is not a valid snapshot. */ }
  }
  return maps.sort((a,b) => b.updated.localeCompare(a.updated));
}

function handle(req, res, next) {
  const peer = req.socket.remoteAddress || '';
  if (!lanPrefix || !peer.startsWith(lanPrefix) || 'http://' + req.headers.host !== url ||
      (req.headers.origin && req.headers.origin !== url))
    return reply(res, 403, {});
  const path = req.url.split('?')[0];
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','no-referrer');
  if (path === '/lan/pair') return pair(req, res, peer).catch(() => res.destroy());
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, {});
  if (path === '/pair.js') return reply(res, 200, client, 'text/javascript');
  const valid = req.headers.cookie?.split(/;\s*/).includes('petit_view=' + signedCookie(peer));
  if (path === '/' || path === '/index.html') {
    res.setHeader('Cache-Control','no-store');
    if (!valid) return page(res, `<h1>连接电脑上的地图</h1>
      <p>在电脑桌面打开「谷地工坊 - 局域网」，扫码或输入显示的六位配对码。</p>
      <form><label for="pin">配对码</label><input id="pin" autocomplete="one-time-code" inputmode="numeric" maxlength="6" required pattern="[0-9]{6}" placeholder="000000">
      <button>查看地图</button></form><p class="error" role="status"></p>
      <footer>只读查看已同步的地图。请保持电脑和此设备在同一局域网。</footer>`);
  }
  if (!valid) return reply(res, 401, {});
  if (path === '/lan/maps') return reply(res, 200, {maps:listMaps()});
  if (path.startsWith('/lan/maps/')) {
    const id = path.slice('/lan/maps/'.length);
    try {
      const entry = uuid.test(id) && published(id);
      if (entry) return reply(res, 200, entry.map);
    } catch { /* A missing or malformed snapshot is not published. */ }
    return reply(res, 404, {error:'未找到已同步的地图'});
  }
  // Serve built web assets only. Neither the loopback app nor its proxies are upstreams.
  if (!/^\/(?:index\.html|[\w.-]+\.(?:js|png|svg|webmanifest|json)|(?:assets|moderation)\/[\w./-]+)?$/.test(path)
      || path.includes('..')) return reply(res, 404, {});
  next();
}

export async function serveLan(project) {
  const selected = process.env.PETIT_LAN_IP?.trim();
  const candidates = Object.values(networkInterfaces()).flat().filter(net =>
    net?.family === 'IPv4' && !net.internal && net.netmask === '255.255.255.0' &&
    privateIPv4.test(net.address) && (!selected || selected === net.address));
  if (candidates.length !== 1) {
    error = '请将 PETIT_LAN_IP 设为本机要用于共享的私有 IPv4 地址，网络掩码须为 255.255.255.0。';
    return;
  }
  const ip = candidates[0].address;
  lanPrefix = ip.slice(0, ip.lastIndexOf('.') + 1);
  try {
    const server = await preview({
      root:project, configFile:false, envDir:false, appType:'mpa',
      build: {outDir:'local-magpie/lan-dist'},
      preview: {host:ip, port, strictPort:true, cors:false, open:false},
      plugins:[{name:'petit-lan-view',configurePreviewServer(s){s.middlewares.use(handle);}}],
    });
    url = 'http://' + ip + ':' + port;
    return server;
  } catch {
    error = '局域网端口 47854 暂时不可用。';
  }
}
