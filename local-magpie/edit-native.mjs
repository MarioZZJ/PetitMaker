// Loaded by Vite from the installation, never from the design folder.
import { isDeepStrictEqual } from 'node:util';
import { TOOLS, buildMapContext, executeToolCall } from '../src/agent/tools/index.ts';
import { annotationsOf } from '../src/core/model/annotations.ts';
import { isDesignId } from '../src/core/model/design-id.ts';
import { zh } from '../src/i18n/locales/zh.ts';
import { loadParsedSave } from '../src/io/import/open-save.ts';
import { readParsedSaveCamera } from '../src/io/save/camera.ts';
import { buildSaveFile } from '../src/io/save/json-codec.ts';
import { parseSave } from '../src/io/save/parse.ts';
import { rleDecode } from '../src/io/save/rle.ts';
import { createDefaultRegistry } from '../src/rules/index.ts';
import { isLegalMap } from '../src/rules/legality.ts';
import { createExecutor } from '../src/state/executor.ts';

export { MAX_IMPORT_BYTES } from '../src/io/save/limits.ts';

// New application, memory and session tools must never become available implicitly.
const allowed = new Set([
  'inspect_region', 'view_map', 'get_objects', 'get_catalog_item', 'get_annotations',
  'find_flat_areas', 'find_bridge_sites', 'find_ramp_sites', 'find_speckle', 'check_build', 'evaluate_map',
  'paint_terrain', 'erase_terrain', 'trim_corner', 'sculpt_terrace', 'sculpt_wall', 'sink_pool',
  'raise_platform', 'carve_river', 'build_road', 'lay_route', 'draw_area', 'clear_area',
  'place_object', 'remove_object', 'rotate_object', 'scatter_objects', 'place_set',
  'copy_area', 'mirror_area', 'replace_objects', 'set_annotation', 'remove_annotation',
]);

function tool(name) {
  if (!allowed.has(name) || !TOOLS[name]?.run) {
    throw new Error(`未开放的离线工具 ${JSON.stringify(name)}，请用 node edit.mjs tools 查看可用工具。`);
  }
  return TOOLS[name];
}

export function tools() {
  return [...allowed].map(name => ({ name, label: zh[`agent.verb_${name}`], access: tool(name).access }));
}

export function schema(name) {
  const { access, description, input, example } = tool(name);
  return {
    name, access, description, parameters: input.json(),
    example: typeof example === 'function' ? example() : example,
  };
}

function openMap(raw) {
  const { designId, workspaceRevision: baseRevision } = raw?.metadata ?? {};
  if (!isDesignId(designId) || !isDesignId(baseRevision)) {
    throw new Error('map.json 的 metadata.designId 和 metadata.workspaceRevision 必须是 UUIDv4。');
  }
  const parsed = parseSave(raw);
  const { state, historyHolds, cleared } = loadParsedSave(parsed);
  const objects = [...state.objects.values()].filter(o => !o.locked).length;
  if (!historyHolds || cleared.report || objects !== parsed.file.objects.length) {
    throw new Error('原图载入时需要修复或会丢失物品，请先在编辑器里确认并重新导出。');
  }
  return { state, designId, baseRevision, objects };
}

export function info(raw) {
  const { state, designId, baseRevision, objects } = openMap(raw);
  const { id, width, height } = state.template;
  return {
    designId, workspaceRevision: baseRevision, version: raw.version,
    templateId: id, width, height, objects, annotations: state.annotations?.items.length ?? 0,
    context: buildMapContext(state, []),
  };
}

function dependencies(state, rules) {
  const executor = createExecutor(state, rules);
  return {
    getState: () => state,
    getRegion: () => [],
    getExecutor: () => executor,
    interfaceLanguage: () => 'zh',
    // The native annotation handler checks visibility, locks and geometry before this callback.
    editAnnotations(edit) {
      const layer = annotationsOf(state);
      const { items, customTags } = edit({ items: layer.items, customTags: layer.customTags ?? [] });
      state.annotations = { ...layer, items };
      if (customTags.length) state.annotations.customTags = customTags;
      else delete state.annotations.customTags;
      return true;
    },
  };
}

// Compare saved content, ignoring timestamps, provenance and transient command history.
function changes(before, after) {
  const parts = [];
  if (before.cells !== after.cells) {
    const old = rleDecode(before.cells);
    const count = rleDecode(after.cells).filter((token, i) => token !== old[i]).length;
    if (count) parts.push(`修改 ${count} 个地形格`);
  }
  const previous = new Map(before.objects.map(o => [o.id, o]));
  let added = 0, updated = 0;
  for (const object of after.objects) {
    if (!previous.has(object.id)) added++;
    else if (!isDeepStrictEqual(previous.get(object.id), object)) updated++;
    previous.delete(object.id);
  }
  if (added) parts.push(`新增 ${added} 件物品`);
  if (previous.size) parts.push(`移除 ${previous.size} 件物品`);
  if (updated) parts.push(`调整 ${updated} 件物品`);
  if (!isDeepStrictEqual(before.annotations, after.annotations)) parts.push('更新地图标注');
  if (!isDeepStrictEqual(before.groups, after.groups)) parts.push('更新蓝图分组');
  return parts.length ? parts.join('，') + '。' : '';
}

export async function run(raw, actions) {
  if (!Array.isArray(actions)) throw new Error('操作文件必须是 [{ "name": "工具名", "input": {} }, ...] 数组。');
  const calls = actions.map((action, index) => {
    const id = String(index + 1);
    const { name, input } = action ?? {};
    if (typeof name !== 'string' || !input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error(`第 ${id} 项需要字符串 name 和对象 input。`);
    }
    tool(name);
    return { id, name, input };
  });
  const { state, designId, baseRevision } = openMap(raw);
  const rules = createDefaultRegistry();
  const deps = dependencies(state, rules);
  const writing = calls.some(call => tool(call.name).access !== 'read');
  const before = writing && buildSaveFile(state);
  const results = [];
  for (const call of calls) {
    const result = await executeToolCall(call, deps);
    results.push({ name: call.name, ...result });
    if (result.isError) {
      throw Object.assign(new Error(`第 ${call.id} 项 ${call.name} 失败，本批未写入提案。`), { results });
    }
  }
  if (!writing) return { results };
  const map = buildSaveFile(state, readParsedSaveCamera(raw));
  // PERSONAL is browser-only. The workspace assigns the next revision on acceptance.
  map.metadata = { ...map.metadata, designId, workspaceRevision: baseRevision };
  const summary = changes(before, map);
  if (!summary) return { results };

  // Verify what the editor will actually reopen, including any discarded items or repairs.
  const reopened = loadParsedSave(parseSave(JSON.parse(JSON.stringify(map))));
  if (!reopened.historyHolds || reopened.cleared.report || !isLegalMap(reopened.state, rules)) {
    throw new Error('编辑结果未通过原生地图规则校验，本批未写入提案。');
  }
  const difference = changes(map, buildSaveFile(reopened.state));
  if (difference) {
    throw new Error(`原生存档回读后出现额外变化，未写入提案。差异为${difference}`);
  }
  return { results, proposal: { designId, baseRevision, summary, map } };
}
