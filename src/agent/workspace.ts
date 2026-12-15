/** A workspace mirrors one installed design. External edits must be previewed against its exact base. */
import { useEditorStore } from '../state/store';
import { jobRunningIn, panelView, useAgentSession } from './session/store';
import type { GridState } from '../core/model/types';
import type { JobView } from './core/view-types';
import { onMapEdited } from '../core/commands/map-edits';
import { buildSaveFile } from '../io/save/json-codec';
import { parseSave } from '../io/save/parse';
import { loadParsedSave } from '../io/import/open-save';
import { createDefaultRegistry } from '../rules';
import { isLegalMap } from '../rules/legality';
import { editorPort } from '../editor/session/context';
import { loadMap } from '../editor/operations/map';
import { autosave } from '../editor/session/autosave';
import { acceptRestoreOffer, restoreOffer } from '../editor/session/restore';
import { isDesignId } from '../core/model/design-id';
import { PERSONAL } from '../platform/build/personal';
import { showToast } from '../platform/channels/toast-bus';

export interface WorkspaceStatus {
  path: string;
  revision: string | null;
  updated: string | null;
  title: string;
  pending: { summary: string; baseRevision: string; token: string } | null;
  conflict: boolean;
  dirty: boolean;
  tasks: number;
}

function liveDesign(id: string, write = false): GridState {
  const { gridState, planetSession, repairSession, tourBorrow } = useEditorStore.getState();
  if (!PERSONAL || !id || gridState?.designId !== id || planetSession || repairSession || tourBorrow) {
    throw new Error('请返回对应设计的地图，再打开工作区。');
  }
  if (write && restoreOffer()) throw new Error('请先选择是否恢复上次的设计。');
  if (write && jobRunningIn(useAgentSession.getState())) throw new Error('请等当前智能体任务结束后再同步。');
  return gridState;
}

// Export only what a collaborator needs. Never serialize a raw log, API settings, model
// reasoning, tool payloads, images, or an older job bound only to a shared planet template.
function taskRecord(job: JobView) {
  const lines = [
    '## ' + new Date(job.orderAt).toISOString(),
    '用户要求\n\n' + job.orderText,
  ];
  if (job.region) {
    const { x1, y1, x2, y2, count } = job.region;
    lines.push(`选区共 ${count} 格，外框 (${x1},${y1}) 至 (${x2},${y2})。外框内可能包含未选中的格子。`);
  }
  for (const note of job.steerNotes) lines.push('追加要求\n\n' + note);
  if (job.plan) {
    const { stages, doneCount } = job.plan;
    lines.push('计划\n\n' + stages.map((s, i) => '- [' + (i < doneCount ? 'x' : ' ') + '] ' + s.label).join('\n'));
  }
  for (const ask of job.asks) {
    lines.push('工坊确认 · ' + (ask.verdict ?? '未答复') + '\n\n' + ask.summary + (ask.words ? '\n\n用户回复\n\n' + ask.words : ''));
  }
  if (job.summary) lines.push('工坊智能体\n\n' + job.summary);
  if (job.ops.length) {
    const counts = new Map<string, number>();
    for (const op of job.ops) {
      const label = op.name + ' (' + op.status + ')';
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    lines.push('工具记录 · ' + [...counts].map(([op, n]) => op + ' × ' + n).join('，'));
  }
  lines.push('任务状态 · ' + job.outcome);
  return { key: job.orderAt + '-' + job.orderSeq, text: lines.join('\n\n') };
}

function snapshot(id: string, grid: GridState) {
  const session = useAgentSession.getState();
  const tasks = panelView(session).jobs
    .filter(job => job.mapId === id && job.outcome && !session.cleared.has(job.orderSeq))
    .map(taskRecord);
  const title = grid.notes?.title || grid.template.name.zh || grid.template.name.en || grid.template.id;
  return { id, revision: grid.workspaceRevision ?? null, map: buildSaveFile(grid), title, tasks };
}

async function request<T>(data: object): Promise<T> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 20000);
  try {
    const result = await fetch('/__petit/workspace', {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'X-Petit-Workspace': '1' },
      body: JSON.stringify(data),
    });
    const response = await result.json();
    if (!result.ok) throw new Error(response.error || '工作区操作失败。');
    return response as T;
  } catch (error) {
    if (controller.signal.aborted || error instanceof TypeError || error instanceof SyntaxError) {
      throw new Error('无法连接工作区，请用桌面快捷方式启动谷地工坊。');
    }
    throw error;
  } finally { clearTimeout(deadline); }
}

function persisted(grid: GridState, revision: string): void {
  grid.workspaceRevision = revision;
  if (grid !== useEditorStore.getState().gridState) return;
  autosave.schedule(grid);
  autosave.flush();
}

// Browser sends for this tab are ordered. Other tabs and external tools are checked on disk.
let queue: Promise<void> = Promise.resolve();
function ordered<T>(run: () => Promise<T>): Promise<T> {
  const result = queue.then(run);
  queue = result.then(() => {}, () => {});
  return result;
}

function transfer(id: string, action: 'status' | 'sync' | 'open'): Promise<WorkspaceStatus> {
  return ordered(async () => {
    const grid = liveDesign(id, action !== 'status');
    const result = await request<WorkspaceStatus>({ action, ...snapshot(id, grid) });
    if (liveDesign(id) !== grid) throw new Error('设计已切换，请重新打开工作区。');
    if (action !== 'status' && result.revision && !result.dirty && !result.conflict) persisted(grid, result.revision);
    return result;
  });
}

export const workspaceStatus = (id: string) => transfer(id, 'status');
export const syncWorkspace = (id: string) => transfer(id, 'sync');
export const openWorkspace = (id: string) => transfer(id, 'open');

/** Never install a map before checking its identity, rules, disk revision and the still-live canvas. */
export function applyProposal(id: string, token: string): Promise<WorkspaceStatus> {
  return ordered(async () => {
    const grid = liveDesign(id, true);
    const snap = snapshot(id, grid);
    const data = { ...snap, token };
    const { map } = await request<{ map: unknown }>({ action: 'prepare', ...data });
    const unchanged = () => {
      const current = liveDesign(id, true);
      const fresh = buildSaveFile(current);
      fresh.metadata.savedAt = snap.map.metadata.savedAt;
      if (grid !== current || JSON.stringify(fresh) !== JSON.stringify(snap.map)) {
        throw new Error('地图已变化，未替换浏览器里的设计。请刷新工作区。');
      }
    };
    unchanged();
    const parsed = parseSave(map);
    const loaded = loadParsedSave(parsed);
    const next = loaded.state;
    if (next.designId !== id || next.template.id !== grid.template.id || !loaded.historyHolds || loaded.cleared.report) {
      throw new Error('提案的地图身份不匹配，或需要修复。请在副本中检查后再提交。');
    }
    next.ignoreChunkLoad = grid.ignoreChunkLoad;
    if (parsed.file.objects.length !== [...next.objects.values()].filter(o => !o.locked).length
      || !isLegalMap(next, createDefaultRegistry())) throw new Error('提案未通过地图规则检查，原图保持不变。');
    const result = await request<WorkspaceStatus>({ action: 'accept', ...data, checked: map });
    unchanged();
    if (!result.revision) throw new Error('未收到工作区的新版本。');
    next.workspaceRevision = result.revision;
    loadMap(editorPort, next);
    persisted(next, result.revision);
    return result;
  });
}

/** A folder link offers the native import preview. No URL can confirm a replacement. */
function watchDesignLink(): () => void {
  let disposed = false;
  async function open() {
    const hash = location.hash;
    const id = new URLSearchParams(hash.slice(1)).get('design');
    if (!isDesignId(id)) return;
    try {
      const { map } = await request<{ map: ReturnType<typeof buildSaveFile> }>({ action: 'load', id });
      if (disposed || hash !== location.hash) return;
      if (restoreOffer()) acceptRestoreOffer();
      const state = useEditorStore.getState();
      if (state.planetSession || state.repairSession || state.tourBorrow || jobRunningIn(useAgentSession.getState())) {
        throw new Error('请在当前任务结束后重新打开设计。');
      }
      history.replaceState(history.state, '', location.pathname + location.search);
      if (state.gridState?.designId === id && state.gridState.workspaceRevision === map.metadata.workspaceRevision) {
        showToast('已打开这份设计。');
        return;
      }
      const file = new File([JSON.stringify(map)], 'map-' + id.slice(0, 8) + '.json', { type: 'application/json' });
      state.handImport({ kind: 'map', file });
    } catch (err) {
      if (!disposed) showToast(err instanceof Error ? err.message : '无法打开设计。', 'error');
    }
  }
  window.addEventListener('hashchange', open);
  void open();
  return () => { disposed = true; window.removeEventListener('hashchange', open); };
}

/** Once a design has been linked, mirror settled tasks and edits even with the panel closed. */
export function watchWorkspace(): () => void {
  const offLink = watchDesignLink();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let warned = false;
  function schedule() {
    clearTimeout(timer);
    const { gridState: grid, planetSession, repairSession, tourBorrow } = useEditorStore.getState();
    if (!grid?.workspaceRevision || !grid.designId || planetSession || repairSession || tourBorrow || restoreOffer()) return;
    const id = grid.designId;
    timer = setTimeout(() => {
      if (grid !== useEditorStore.getState().gridState || jobRunningIn(useAgentSession.getState())) return;
      void syncWorkspace(id).then(() => { warned = false; }, () => {
        if (!warned && grid === useEditorStore.getState().gridState) showToast('工作区未同步，请打开工作区查看版本。', 'error');
        warned = true;
      });
    }, 1400);
  }
  const offEdits = onMapEdited(useEditorStore.getState().eventBus, schedule);
  const offGrid = useEditorStore.subscribe((next, prev) => {
    if (next.gridState !== prev.gridState) { clearTimeout(timer); warned = false; }
    else if (next.annotationsEpoch !== prev.annotationsEpoch || next.mapNotesEpoch !== prev.mapNotesEpoch) schedule();
  });
  const offJobs = useAgentSession.subscribe((next, prev) => {
    if (next.log !== prev.log || next.epoch === prev.epoch) return;
    const events = next.log.events;
    if (events[events.length - 1]?.kind === 'jobEnd') schedule();
  });
  return () => { clearTimeout(timer); offLink(); offEdits(); offGrid(); offJobs(); };
}
