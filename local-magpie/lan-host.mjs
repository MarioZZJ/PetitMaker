import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { serveLan, pairingPage } from './lan.mjs';

const local = '127.0.0.1:47855';
const project = resolve(import.meta.dirname, '..');
if (!existsSync(resolve(import.meta.dirname, 'lan-dist/index.html'))) throw new Error('LAN build missing');
const controlScript = `
const btn = document.querySelector('#stop');
if (btn) btn.onclick = async () => {
  btn.disabled = true;
  try {
    const response = await fetch('/stop', {method:'POST', headers:{'X-Petit-LAN':'stop'}});
    if (!response.ok) throw Error();
    document.querySelector('main').innerHTML = '<h1>共享已停止</h1><p>再次共享时，请双击桌面的「谷地工坊 - 局域网」。</p>';
  } catch {
    btn.textContent = '请通过桌面快捷方式重新启动共享';
  }
};`;
let lan;
let ready = false;
const controller = createServer((req, res) => {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  if (req.headers.host !== local || (req.headers.origin && req.headers.origin !== 'http://' + local))
    return res.writeHead(403).end();
  if (req.method === 'GET' && req.url === '/status') return res.end(ready ? 'PetitMaker-LAN' : 'Starting');
  if (req.method === 'GET' && req.url === '/local.js') {
    res.writeHead(200, {'Content-Type':'text/javascript; charset=utf-8'});
    return res.end(controlScript);
  }
  if (req.method === 'POST' && req.url === '/stop' && req.headers['x-petit-lan'] === 'stop') {
    res.setHeader('Connection', 'close');
    res.once('finish', () => {
      controller.close();
      setTimeout(() => process.exit(0), 1200).unref();
      Promise.resolve(lan?.close()).finally(() => process.exit(0));
    });
    return res.end('Stopped');
  }
  if (req.url === '/' || req.url === '/lan') return pairingPage(req, res);
  res.writeHead(404).end();
});
controller.listen(47855, '127.0.0.1', async () => {
  lan = await serveLan(project);
  ready = true;
  if (!lan) setTimeout(() => process.exit(1), 30000).unref();
});
