import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { currentDesignId, MEMORY_LIMIT, readMemory, saveMemory, type MemoryScope } from '../../agent/memory';
import { plainEscape } from '../../platform/input/back-stack';
import { useEditorStore } from '../../state/store';
import { z } from '../design/styles';
import { roleFont } from '../design/text-weight';
import { DANGER_INK } from '../design/tokens';
import { skin } from '../design/window-skin';
import { ActionButton } from '../primitives/ActionButton';
import { ConfirmationContent, confirmationCardStyle } from '../primitives/ConfirmationContent';
import { ModalShell } from '../primitives/ModalShell';
import { SegmentedControl } from '../primitives/SegmentedControl';
import { TextField } from '../primitives/TextField';
import { WindowBody, WindowFooter, WindowHeader, windowColumn, windowFrame } from '../primitives/Window';
import { Away } from '../primitives/away';
import { useComposition } from './composer/use-composition';

type Notes = Record<MemoryScope, string>;
const SCOPES: readonly MemoryScope[] = ['project', 'global'];
const LABEL: Notes = { project: '当前设计', global: '全局' };
const EMPTY: Notes = { project: '', global: '' };
const SWITCHED = '设计已切换，无法保存。请先复制需要保留的内容，再重新打开记忆。';

// The expanded composer is itself portaled above ordinary windows.
const BACKDROP: CSSProperties = { zIndex: z.popover, pointerEvents: 'auto' };
const CARD: CSSProperties = { ...windowFrame, boxSizing: 'border-box' };
const BODY: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 10, minHeight: '100%', boxSizing: 'border-box',
};
const NOTE: CSSProperties = { margin: 0, ...roleFont('note'), lineHeight: 1.5, color: skin.muted, overflowWrap: 'anywhere' };

/** The panel captures the design when pressed. A status-card flip must not replace the editor. */
export function MemoryDialog({ id, onClose }: { id: string | null; onClose(): void }) {
  const [scope, setScope] = useState<MemoryScope>('project');
  const [original, setOriginal] = useState<Notes | null>(null);
  const [draft, setDraft] = useState<Notes>(EMPTY);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [switched, setSwitched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  // A switch during the first write also invalidates the second, even if the user switches back.
  const writable = useRef(false);
  const composition = useComposition();

  useEffect(() => {
    setScope('project');
    setOriginal(null);
    setDraft(EMPTY);
    setError('');
    setDiscard(false);
    setSwitched(false);
    if (id === null) return;
    if (!id) { setError('请先打开一个设计。'); return; }

    let active = true;
    writable.current = true;
    const checkDesign = () => {
      if (writable.current && currentDesignId() !== id) {
        writable.current = false;
        setSwitched(true);
      }
    };
    const unsubscribe = useEditorStore.subscribe(checkDesign);
    checkDesign();
    void readMemory(id).then((notes) => {
      if (!active) return;
      setOriginal(notes);
      setDraft(notes);
    }, (err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : '读取记忆失败。');
    });
    return () => { active = false; writable.current = false; unsubscribe(); };
  }, [id, attempt]);

  const changed = SCOPES.filter((key) => original && draft[key] !== original[key]);
  const dirty = changed.length > 0;
  const over = changed.find((key) => draft[key].length > MEMORY_LIMIT);
  const canSave = dirty && !over && !switched && !saving;
  const problem = switched ? SWITCHED : over
    ? `「${LABEL[over]}」超出 ${draft[over].length - MEMORY_LIMIT} 字，请删减后保存。` : error;

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function requestClose(): void {
    if (saving) return;
    if (dirty) setDiscard(true);
    else onClose();
  }

  async function save(): Promise<void> {
    if (!id || !original || !canSave || discard) return;
    setSaving(true);
    setError('');
    // Each file has its own conflict check. A retry must skip a file already saved.
    let saved = '';
    for (const key of changed) {
      if (!writable.current || currentDesignId() !== id) {
        setSwitched(true);
        setSaving(false);
        return;
      }
      try {
        await saveMemory(id, key, draft[key], original[key]);
        setOriginal((notes) => notes && { ...notes, [key]: draft[key] });
        saved += `「${LABEL[key]}」已保存。`;
      } catch (err) {
        setScope(key);
        setError(`${saved}「${LABEL[key]}」${err instanceof Error ? err.message : '保存失败。'}`);
        setSaving(false);
        return;
      }
    }
    setSaving(false);
    onClose();
  }

  function onKeyDown(event: KeyboardEvent): void {
    // Let the window's focus trap handle Tab. Keep editing and IME keys off the map.
    if (event.key !== 'Tab') event.stopPropagation();
    if (composition.owns(event)) return;
    if (plainEscape(event.nativeEvent)) {
      event.preventDefault();
      if (discard) setDiscard(false);
      else requestClose();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!event.repeat) void save();
    }
  }

  return (
    <div style={{ display: 'contents' }} {...composition.bind} onKeyDown={onKeyDown}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <ModalShell open={id !== null} onClose={requestClose} size="panel" width={500} height={460}
        cardStyle={CARD} backdropStyle={BACKDROP} testId="agent-memory-dialog">
        <Away style={{ ...windowColumn, gap: 12 }}>
          <WindowHeader title="记忆" close={{ label: '关闭', onPress: requestClose }} />
          <WindowBody contentStyle={BODY}>
            <SegmentedControl<MemoryScope> idPrefix="agent-memory" value={scope} options={SCOPES}
              onChange={setScope} unavailable={() => saving}
              render={(key) => <>{LABEL[key]}{changed.includes(key) && ' *'}</>} />
            <p style={NOTE}>
              记忆文件保存在本机。使用本机 Magpie 时，每次任务都会把两份记忆发给模型。你可以让智能体更新记忆。
            </p>
            {original ? (
              <>
                <TextField key={scope} label={`${LABEL[scope]}记忆（Markdown）`} rows={4} spellCheck={false} autoComplete="off"
                  value={draft[scope]} readOnly={saving || switched} danger={draft[scope].length > MEMORY_LIMIT}
                  onChange={(text) => setDraft({ ...draft, [scope]: text })}
                  style={{ flex: '1 0 112px', minWidth: 0 }} textStyle={{ lineHeight: 1.6 }} />
                <div style={{ ...NOTE, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 4 }}>
                  <span title={scope === 'project' ? id + '.md' : 'global.md'}>
                    {scope === 'project' ? '当前设计 · ' + id?.slice(0, 8) : '所有设计共享 · global.md'}
                  </span>
                  <span style={{ fontVariantNumeric: 'tabular-nums', color: draft[scope].length > MEMORY_LIMIT ? DANGER_INK : undefined }}>
                    {draft[scope].length} / {MEMORY_LIMIT} 字
                  </span>
                </div>
              </>
            ) : !problem && <p role="status" style={NOTE}>正在读取记忆…</p>}
          </WindowBody>
          <WindowFooter
            lead={problem && <p role="alert" style={{ ...NOTE, color: DANGER_INK }}>{problem}</p>}
            cancel={<ActionButton appearance="secondary" disabled={saving} onClick={requestClose}>取消</ActionButton>}
            primary={!original && error && id && !switched ? (
              <ActionButton appearance="primary" onClick={() => setAttempt((n) => n + 1)}>重新读取</ActionButton>
            ) : (
              <ActionButton appearance="primary" busy={saving} disabled={!canSave} onClick={() => void save()}>
                {changed.length > 1 ? '保存两份' : '保存'}
              </ActionButton>
            )}
          />
        </Away>
      </ModalShell>
      <ModalShell open={id !== null && discard} size="confirm" ariaLabel="放弃未保存的改动？" onClose={() => setDiscard(false)}
        cardStyle={confirmationCardStyle} backdropStyle={BACKDROP}>
        <Away style={windowColumn}>
          <ConfirmationContent title="放弃未保存的改动？" cancelLabel="继续编辑" confirmLabel="放弃改动"
            onCancel={() => setDiscard(false)} onConfirm={onClose} />
        </Away>
      </ModalShell>
    </div>
  );
}
