// The wrapper imports this entry point. Only data paths are relative to the design folder.
import { randomUUID } from 'node:crypto';
import {
  closeSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { createServer } from 'vite';

const usage = 'node edit.mjs info | tools | schema <name> | run <actions.json> [--replace]';
const target = 'proposal.json';
const conflict = 'proposal.json 已存在。如需用基于 map.json 的新提案替换它，请在 run 命令末尾加 --replace。';

function fileInfo(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error(`${file} 必须是普通文件。`);
  return stat;
}

function readJson(file, limit) {
  const stat = fileInfo(file);
  if (!stat) throw new Error(`当前目录缺少 ${file}。`);
  if (stat.size > limit) throw new Error(`${file} 超过大小限制（${limit} 字节）。`);
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${file} 不是有效的 JSON。`);
  }
}

function actionsFile(arg) {
  const path = resolve(arg);
  const file = basename(path);
  if (dirname(path) !== process.cwd() || file.includes(':') || !/\.json$/i.test(file)) {
    throw new Error('请指定当前设计目录里的操作 JSON 文件。');
  }
  return file;
}

function publish(proposal, replace, limit) {
  const text = JSON.stringify(proposal);
  if (Buffer.byteLength(text) > limit) throw new Error(`提案超过大小限制（${limit} 字节）。`);
  if (fileInfo(target) && !replace) throw new Error(conflict);
  const staged = `${target}.${randomUUID()}.tmp`;
  const fd = openSync(staged, 'wx', 0o600);
  let moved = false;
  try {
    try {
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    // link publishes complete bytes only if the destination is still absent.
    if (replace) {
      renameSync(staged, target);
      moved = true;
    } else {
      linkSync(staged, target);
    }
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(conflict);
    throw error;
  } finally {
    if (!moved) unlinkSync(staged);
  }
}

async function main(args) {
  const [command, arg, flag] = args;
  if (!command || command === '--help' || command === '-h') return { usage };
  const replace = flag === '--replace';
  if (!((command === 'info' || command === 'tools') && args.length === 1
    || command === 'schema' && args.length === 2
    || command === 'run' && (args.length === 2 || (args.length === 3 && replace)))) {
    throw new Error(usage);
  }
  const file = command === 'run' ? actionsFile(arg) : undefined;
  const server = await createServer({
    root: resolve(import.meta.dirname, '..'),
    configFile: false, envDir: false, publicDir: false, devtools: false,
    server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'silent',
  });
  try {
    const api = await server.ssrLoadModule('/local-magpie/edit-native.mjs');
    if (command === 'tools') return api.tools();
    if (command === 'schema') return api.schema(arg);
    const raw = readJson('map.json', api.MAX_IMPORT_BYTES);
    const exists = !!fileInfo(target);
    if (command === 'info') return { ...api.info(raw), proposalExists: exists };

    const actions = readJson(file, api.MAX_IMPORT_BYTES);
    const { results, proposal } = await api.run(raw, actions);
    if (proposal) publish(proposal, replace, api.MAX_IMPORT_BYTES);
    return {
      results, proposal: proposal ? target : null,
      ...(proposal && { summary: proposal.summary, baseRevision: proposal.baseRevision }),
    };
  } finally {
    await server.close();
  }
}

try {
  console.log(JSON.stringify(await main(process.argv.slice(2))));
} catch (error) {
  console.error(JSON.stringify({ error: error.message, results: error.results }));
  process.exitCode = 1;
}
