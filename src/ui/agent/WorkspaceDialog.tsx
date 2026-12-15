import { useEffect, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { applyProposal, openWorkspace, syncWorkspace, workspaceStatus, type WorkspaceStatus } from '../../agent/workspace';
import { copyText } from '../../platform/device/clipboard';
import { plainEscape } from '../../platform/input/back-stack';
import { cursors, z } from '../design/styles';
import { roleFont } from '../design/text-weight';
import { DANGER_INK } from '../design/tokens';
import { skin, windowInset } from '../design/window-skin';
import { ActionButton } from '../primitives/ActionButton';
import { ConfirmationContent, confirmationCardStyle } from '../primitives/ConfirmationContent';
import { ModalShell } from '../primitives/ModalShell';
import { Pill } from '../primitives/Pill';
import { WindowBody, WindowFooter, WindowHeader, windowColumn, windowFrame } from '../primitives/Window';
import { Away } from '../primitives/away';
import { useTransient } from '../primitives/use-transient';

const BACKDROP: CSSProperties = { zIndex: z.popover, pointerEvents: 'auto' };
const CARD: CSSProperties = { ...windowFrame, boxSizing: 'border-box' };
const BODY: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 12, overflowWrap: 'anywhere', lineHeight: 1.5,
};
const ROW: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8,
};
const NOTE: CSSProperties = { ...roleFont('note'), color: skin.muted, margin: 0, lineHeight: 1.5, overflowWrap: 'anywhere' };
const WARNING: CSSProperties = { ...NOTE, color: DANGER_INK };
const HEADING: CSSProperties = { ...roleFont('menu'), margin: 0, minWidth: 0 };
const SELECTABLE: CSSProperties = {
  ...roleFont('body'), color: skin.plateInk, margin: 0, whiteSpace: 'pre-wrap',
  cursor: cursors.text, userSelect: 'text', WebkitUserSelect: 'text',
};
const FOOT_ACTION: CSSProperties = { flex: '1 1 auto', maxWidth: '100%' };

function WorkspacePath({ path }: { path: string }) {
  const { value: copied, show } = useTransient<boolean>(2400);
  return (
    <div style={{ ...windowInset, ...ROW, padding: '10px 12px' }}>
      <span style={{ ...SELECTABLE, flex: '1 1 180px', minWidth: 0 }}>{path}</span>
      <Pill on="inset" aria-live="polite" data-testid="workspace-copy" onClick={async () => show(await copyText(path))}>
        {copied ? '已复制' : '复制路径'}
      </Pill>
      {copied === false && <p role="alert" style={WARNING}>复制失败，请选中路径手动复制。</p>}
    </div>
  );
}

function proposalProblem(status: WorkspaceStatus): string {
  if (status.conflict) return '磁盘和浏览器中的地图版本不一致。请先导出当前地图，再从工作区导入 map.json。';
  if (!status.pending) return '';
  if (status.pending.baseRevision === 'invalid') return '请让外部智能体修正提案，再刷新查看。';
  if (status.dirty) return '当前地图有未同步的改动，请先同步，再检查提案。';
  if (status.pending.baseRevision !== status.revision) {
    return '提案基于旧版地图，请让外部智能体读取最新的 map.json 后重新生成。';
  }
  return '';
}

function syncLabel({ revision, conflict, dirty, updated }: WorkspaceStatus): string {
  if (revision === null) return '尚未同步';
  if (conflict) return '版本冲突';
  if (dirty) return '待同步';
  if (!updated) return '已同步';
  const time = new Date(updated);
  return '已同步 · ' + (Number.isNaN(time.getTime()) ? updated : time.toLocaleString('zh-CN'));
}

type Action = 'refresh' | 'sync' | 'open' | 'apply';

/** Keep the design captured by the panel for the entire dialog, including confirmation. */
export function WorkspaceDialog({ id, onClose }: { id: string | null; onClose(): void }) {
  const [status, setStatus] = useState<WorkspaceStatus | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<Action | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setError('');
    setNotice('');
    setConfirming(false);
    if (!id) {
      setStatus(null);
      setBusy(null);
      if (id === '') setError('请先打开一个设计。');
      return;
    }
    let active = true;
    setBusy('refresh');
    void workspaceStatus(id).then((next) => {
      if (active) setStatus(next);
    }, (err: unknown) => {
      if (!active) return;
      setStatus(null);
      setError(err instanceof Error ? err.message : '读取工作区失败。');
    }).finally(() => { if (active) setBusy(null); });
    return () => { active = false; };
  }, [id, attempt]);

  function requestClose(): void {
    if (busy && busy !== 'refresh') return;
    if (confirming) setConfirming(false);
    else onClose();
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Tab') event.stopPropagation();
    if (plainEscape(event.nativeEvent)) {
      event.preventDefault();
      requestClose();
    }
  }

  async function perform(action: 'sync' | 'open' | 'apply'): Promise<void> {
    if (!id || !status || busy) return;
    setError('');
    setNotice('');
    setBusy(action);
    try {
      if (action === 'apply') {
        if (!confirming || !status.pending || proposalProblem(status)) return;
        // An external agent can replace proposal.json while the user is reading the confirmation.
        const latest = await workspaceStatus(id);
        if (latest.pending?.token !== status.pending.token || proposalProblem(latest)) {
          setStatus(latest);
          if (latest.pending?.token !== status.pending.token) setError('提案已变更，请重新查看。');
          return;
        }
        setStatus(await applyProposal(id, status.pending.token));
        setNotice('已应用提案并重新载入地图，旧版已备份。');
      } else if (action === 'sync') {
        const next = await syncWorkspace(id);
        setStatus(next);
        if (!next.conflict && !next.dirty) setNotice('已同步当前地图和专属会话。');
      } else {
        setStatus(await openWorkspace(id));
        setNotice('已在资源管理器中打开工作区。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '工作区操作失败，请刷新后重试。');
    } finally {
      setConfirming(false);
      setBusy(null);
    }
  }

  const problem = status && proposalProblem(status);
  const pending = status?.pending;
  const title = status?.title || '当前设计';
  const applying = busy === 'apply';

  return (
    <div style={{ display: 'contents' }} onKeyDown={onKeyDown}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <ModalShell open={id !== null} onClose={requestClose} size="panel" width={500} height={460}
        cardStyle={CARD} backdropStyle={BACKDROP} testId="agent-workspace-dialog">
        <Away style={{ ...windowColumn, gap: 12 }}>
          <WindowHeader title="工作区" close={{ label: '关闭', onPress: requestClose }}
            aside={<Pill data-testid="workspace-refresh" busy={busy === 'refresh'} disabled={!id || !!busy}
              onClick={() => setAttempt((n) => n + 1)}>刷新</Pill>} />
          <WindowBody contentStyle={BODY}>
            {status ? (
              <>
                <div style={ROW}>
                  <h3 style={HEADING}>{title}</h3>
                  <span style={NOTE}>{status.tasks} 项任务 · {syncLabel(status)}</span>
                </div>
                <WorkspacePath path={status.path} />
                <p style={NOTE}>
                  同步会保存地图和本设计的已结束任务，并开启自动同步。{status.revision === null && '首次打开文件夹也会同步。'}
                </p>
                {status.conflict && <p role="alert" style={WARNING}>{problem}</p>}
                <div style={{ ...BODY, gap: 6 }}>
                  <div style={ROW}>
                    <h3 style={HEADING}>地图提案</h3>
                    {pending && (
                      <Pill variant="active" aria-haspopup="dialog" data-testid="workspace-apply"
                        disabled={!!busy || !!problem} onClick={() => setConfirming(true)}>应用提案</Pill>
                    )}
                  </div>
                  {pending ? <p style={SELECTABLE}>{pending.summary}</p>
                    : <p style={NOTE}>暂无提案。外部智能体回传后，点击「刷新」查看。</p>}
                  {!status.conflict && problem && <p role="alert" style={WARNING}>{problem}</p>}
                </div>
                <p style={NOTE}>
                  在 Codex 中打开此文件夹，让它按 AGENTS.md 接着设计。下次工坊任务会把 HANDOFF.md 中的交接说明发给模型。
                </p>
              </>
            ) : busy === 'refresh' && <p role="status" style={NOTE}>正在读取工作区…</p>}
          </WindowBody>
          <WindowFooter
            lead={error ? <p role="alert" style={WARNING}>{error}</p> : notice && <p role="status" style={NOTE}>{notice}</p>}
            cancel={<ActionButton appearance="secondary" style={FOOT_ACTION} title="在资源管理器中打开工作区"
              data-testid="workspace-open" busy={busy === 'open'}
              disabled={!status || !!busy} onClick={() => void perform('open')}>打开文件夹</ActionButton>}
            primary={<ActionButton appearance="primary" style={FOOT_ACTION} data-testid="workspace-sync" busy={busy === 'sync'}
              disabled={!status || !!busy} onClick={() => void perform('sync')}>同步地图和会话</ActionButton>}
          />
        </Away>
      </ModalShell>
      <ModalShell open={id !== null && confirming} size="confirm" ariaLabel="应用地图提案？" onClose={requestClose}
        cardStyle={confirmationCardStyle} backdropStyle={BACKDROP}>
        <Away style={windowColumn}>
          <ConfirmationContent title="应用地图提案？" busy={applying}
            message="应用后会重新载入地图。旧版地图会保留备份，撤销历史将重置。"
            body={<p style={{ ...SELECTABLE, overflowWrap: 'anywhere' }}>{title} · {pending?.summary}</p>}
            cancelLabel="取消" confirmLabel="确认应用" confirmTestId="workspace-confirm-apply"
            onCancel={requestClose} onConfirm={() => void perform('apply')} />
        </Away>
      </ModalShell>
    </div>
  );
}
