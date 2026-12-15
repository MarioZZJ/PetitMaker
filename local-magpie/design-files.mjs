import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const root = join(homedir(), 'Documents', 'PetitMaker');
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const maxBytes = 32 * 1024 * 1024;

export function folder(id, create = false) {
  if (typeof id !== 'string' || !uuid.test(id)) throw new Error('无效的设计编号');
  const dir = join(root, 'designs', id);
  for (const path of [root, join(root, 'designs'), dir]) {
    const stat = lstatSync(path, {throwIfNoEntry: false});
    if (stat && !stat.isDirectory()) throw new Error('工作区路径必须为本机目录');
    if (!stat && create) mkdirSync(path);
  }
  return dir;
}

export function regular(file, max = maxBytes) {
  const info = lstatSync(file, {throwIfNoEntry: false});
  if (info && (!info.isFile() || info.size > max)) throw new Error('工作区文件类型或大小无效');
  return info;
}

export function read(file, max) {
  return regular(file, max) ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : '';
}

export function replace(file, text) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, text, {encoding: 'utf8', flag: 'wx', mode: 0o600});
    renameSync(tmp, file);
  } finally {
    if (lstatSync(tmp, {throwIfNoEntry: false})) unlinkSync(tmp);
  }
}

// Existing notes stay at the original location. New linked designs keep the note beside the map.
export function projectPath(id, linking = false) {
  const dir = folder(id);
  const legacy = join(root, 'memory', 'projects', id + '.md');
  const local = join(dir, 'PROJECT.md');
  if (regular(local)) return local;
  if (regular(legacy)) return legacy;
  return linking || regular(join(dir, 'map.json')) ? local : legacy;
}

export function handoff(id) {
  const dir = folder(id);
  const note = read(join(dir, 'HANDOFF.md'), 128 * 1024).slice(0, 8000);
  const accepted = read(join(dir, 'LAST_EDIT.md'), 16 * 1024).slice(0, 1600);
  return { note, accepted };
}
