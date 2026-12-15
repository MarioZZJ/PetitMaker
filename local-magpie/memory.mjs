import { mkdirSync } from 'node:fs';
import { root, handoff, projectPath, read as readFile, replace, uuid as designId } from './design-files.mjs';
import { join } from 'node:path';

const base = join(root, 'memory');
const projects = join(base, 'projects');
const limit = 8000;

function read(file) {
  const text = readFile(file, limit * 4 + 3);
  if (text.length > limit) throw new Error('Memory too long');
  return text;
}

export async function memoryRequest(req, res, origin) {
  const send = (status, data) => {
    res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(data));
  };
  if (req.method !== 'POST' || req.headers.origin !== origin ||
      req.headers['content-type'] !== 'application/json' || req.headers['x-petit-memory'] !== '1')
    return send(403, {error: '仅限本机编辑器访问'});
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100000) return send(413, {error: '记忆内容过长'});
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return send(400, {error: '请求格式错误'}); }
  if (typeof input?.id !== 'string' || !designId.test(input.id))
    return send(400, {error: '设计编号无效'});
  const files = {global: join(base, 'global.md'), project: projectPath(input.id)};
  const {action, scope, text, previous} = input;
  if (action === 'read') {
    const notes = {global: read(files.global), project: read(files.project)};
    if (input.withHandoff) notes.external = handoff(input.id);
    return send(200, notes);
  }
  if (action !== 'save' || (scope !== 'global' && scope !== 'project') ||
      typeof text !== 'string' || typeof previous !== 'string' || text.length > limit)
    return send(400, {error: '记忆格式错误或超过 8000 字'});
  const target = files[scope];
  if (read(target) !== previous)
    return send(409, {error: '记忆已在别处修改。请复制草稿，重新打开记忆后再合并。'});
  mkdirSync(projects, {recursive: true});
  if (text !== previous) replace(target, text);
  return send(200, {saved: true});
}
