import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { loadParsedSave } from '../../io/import/open-save';
import { parseSave } from '../../io/save/parse';
import { hasWebGL2 } from '../../platform/device/device-quality';
import { standIn } from '../../state/map-stand-in';
import { useEditorStore } from '../../state/store';
import { getActiveView, onActiveViewChange } from '../../view/active-view';
import { ChevronIcon, ExternalLinkIcon, FitIcon, MinusIcon, PlusIcon, ResetIcon } from '../primitives/line-glyphs';
import { RenderBoundary } from '../primitives/RenderBoundary';
import { MapViews } from './MapViews';
import './LanViewer.css';

interface Design {
  id: string;
  title: string;
  updated: string;
  revision: string;
}

const fromHash = () => new URLSearchParams(location.hash.slice(1)).get('design');

async function readJson(path: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(path, { cache: 'no-store', signal });
  if (response.status === 401 && !signal.aborted) location.replace('/');
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function useLanMaps() {
  const [maps, setMaps] = useState<Design[]>([]);
  const [selected, setSelected] = useState<Design | null>(null);
  const [shown, setShown] = useState<Design | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const refresh = useRef<(id?: string) => void>(() => {});

  useEffect(() => {
    const { gridState, mapStandIn, setMapStandIn } = useEditorStore.getState();
    let available: Design[] = [];
    let loaded: Design | null = null;
    let request: AbortController | undefined;
    let timer: number | undefined;

    const stop = () => {
      window.clearTimeout(timer);
      request?.abort();
      request = undefined;
    };

    async function sync(id?: string, quiet = false) {
      stop();
      if (document.hidden) return;
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 15000);
      if (!quiet) setBusy(true);
      let failure = loaded ? '离线，显示上次地图' : '无法连接电脑';
      try {
        if (!id) {
          const list = await readJson('/lan/maps', controller.signal) as { maps: Design[] };
          if (request !== controller) return;
          if (!Array.isArray(list.maps)) throw new Error('Invalid map list');
          available = list.maps;
          setMaps(available);
        }
        const wanted = id ?? fromHash();
        const next = available.find((map) => map.id === wanted) ?? available[0] ?? null;
        setSelected(next);
        if (next?.id !== loaded?.id) {
          loaded = null;
          setShown(null);
        }
        if (!next) {
          setMapStandIn(mapStandIn);
          setError('');
          return;
        }
        if (fromHash() !== next.id) history.replaceState(history.state, '', '#design=' + encodeURIComponent(next.id));
        if (!loaded || loaded.revision !== next.revision) {
          setBusy(true);
          failure = loaded ? '更新失败，显示上次地图' : '地图加载失败';
          const raw = await readJson('/lan/maps/' + encodeURIComponent(next.id), controller.signal);
          if (request !== controller) return;
          if (!loaded) failure = '无法读取地图';
          if (!gridState) throw new Error('Missing initial map');
          const { state } = loadParsedSave(parseSave(raw));
          // Stand-ins accept only camera gestures and keep both cameras on a revision change.
          setMapStandIn(standIn(gridState, state));
        }
        loaded = next;
        setShown(next);
        setError('');
      } catch {
        if (request === controller) setError(failure);
      } finally {
        window.clearTimeout(timeout);
        if (request === controller) {
          request = undefined;
          setBusy(false);
          timer = window.setTimeout(() => { void sync(undefined, true); }, 10000);
        }
      }
    }

    const resume = () => { void sync(); };
    refresh.current = (id) => { void sync(id); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('hashchange', resume);
    window.addEventListener('online', resume);
    resume();
    return () => {
      stop();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('hashchange', resume);
      window.removeEventListener('online', resume);
      setMapStandIn(mapStandIn);
    };
  }, []);
  return { maps, selected, shown, busy, error, refresh };
}

function updatedAt(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

function MapSurface() {
  const mode = useEditorStore((s) => s.viewMode);
  const view = useSyncExternalStore(onActiveViewChange, getActiveView);
  return (
    <div className="lan-map">
      <MapViews />
      {mode === '3d' && !view?.camera.tilt && <div className="lan-message" role="status">正在加载 3D 地图…</div>}
    </div>
  );
}

function ViewControls() {
  const mode = useEditorStore((s) => s.viewMode);
  const view = useSyncExternalStore(onActiveViewChange, getActiveView);
  const camera = view && (mode === '3d') === !!view.camera.tilt ? view.camera : null;
  const webgl = hasWebGL2();
  return (
    <div className="lan-controls" role="group" aria-label="地图视图">
      {(['2d', '3d'] as const).map((value) => (
        <button key={value} aria-pressed={mode === value} disabled={value === '3d' && !webgl}
          title={value === '3d' && !webgl ? '此设备不支持 WebGL 2' : undefined}
          onClick={() => useEditorStore.setState({ viewMode: value })}>{value.toUpperCase()}</button>
      ))}
      <span />
      <button aria-label="缩小" disabled={!camera} onClick={() => camera?.zoomStepAnimated(-1)}><MinusIcon /></button>
      <button aria-label="放大" disabled={!camera} onClick={() => camera?.zoomStepAnimated(1)}><PlusIcon /></button>
      <button aria-label="适应视图" disabled={!camera} onClick={() => camera?.fitToMap()}><FitIcon size={18} />适应</button>
    </div>
  );
}

export default function LanViewer() {
  const { maps, selected, shown, busy, error, refresh } = useLanMaps();
  const status = error || (shown ? updatedAt(shown.updated) + ' 更新' : busy ? '正在同步…' : '暂无设计');
  return (
    <main className="lan-viewer" lang="zh-CN">
      <header>
        <div className="lan-info">
          {selected ? (
            <label>
              <strong aria-hidden="true">{selected.title || '未命名设计'}</strong>
              <ChevronIcon size={18} />
              <select aria-label="切换设计" value={selected.id} onChange={(event) => refresh.current(event.target.value)}>
                {maps.map((map) => <option key={map.id} value={map.id}>{map.title || '未命名设计'}</option>)}
              </select>
            </label>
          ) : <strong>谷地工坊</strong>}
          <small role="status" className={error ? 'lan-error' : ''}>只读 · {status}</small>
        </div>
        <button aria-label="刷新" title="刷新" disabled={busy} onClick={() => refresh.current()}><ResetIcon /></button>
        <a href="/?editor=1" target="_blank" rel="noopener noreferrer" title="在新页面打开此设备的独立工坊">
          打开工坊<ExternalLinkIcon size={16} />
        </a>
      </header>
      <section className="lan-stage" aria-label="只读地图">
        {shown ? (
          <RenderBoundary key={shown.id} resetKey={shown.revision} fallback={(retry) => (
            <div className="lan-message">地图显示失败<button onClick={retry}>重试</button></div>
          )}>
            <MapSurface />
          </RenderBoundary>
        ) : (
          <div className="lan-message" role="status">
            {busy ? '正在读取地图…' : error ? <>{error}<button onClick={() => refresh.current()}>重试</button></> : (
              <><strong>还没有同步的地图</strong>请在电脑端工坊的工作区同步设计。同步后，地图会自动显示在这里。</>
            )}
          </div>
        )}
      </section>
      {shown && <ViewControls />}
    </main>
  );
}
