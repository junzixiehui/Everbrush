import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { knowledgeDocuments, type KnowledgeCard, type KnowledgeDirectory, type KnowledgeDraft, type KnowledgeKind } from '../../../../shared/knowledge-cards';
import { api } from '../../../infrastructure/http';
import { FieldSelect } from '../../../components/ui/FieldSelect';
import { knowledgeCardApi } from './api';

export type EditorMode = 'direct' | 'manual' | 'review';
type SkillSource = { name: string; path: string };
const options = (Object.keys(knowledgeDocuments) as KnowledgeKind[]).map(value => ({
  value, label: knowledgeDocuments[value].label, detail: knowledgeDocuments[value].file,
}));

export function CollectSkillDialog({ onClose, onSaved, onRestoreFocus }: {
  onClose: () => void; onSaved: (result: { count: number; existing: boolean }) => void; onRestoreFocus: () => void;
}) {
  const [skills, setSkills] = useState<SkillSource[]>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<SkillSource[]>('/api/studio/knowledge-cards/sources', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setSkills(result); })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [attempt]);
  async function collect(path: string) {
    setSelected(path);
    setError('');
    setBusy(true);
    try {
      onSaved(await api('/api/commands/knowledge-cards/collect-skill', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }),
      }));
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  const filtered = (skills ?? []).filter(skill => (skill.name + ' ' + skill.path).toLowerCase().includes(query.trim().toLowerCase()));
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" />
      <Dialog.Content className="command-dialog knowledge-editor" onCloseAutoFocus={event => {
        event.preventDefault(); onRestoreFocus();
      }}>
        <Dialog.Title>从本地技能收集</Dialog.Title>
        <Dialog.Description>选中技能后自动提取原则、方法和经验，生成待验收卡片。</Dialog.Description>
        <div className="knowledge-source-picker">
          <label>搜索本地技能<input type="search" disabled={busy} value={query} onChange={event => {
            setSelected(''); setError(''); setQuery(event.target.value);
          }} /></label>
          <FieldSelect label="本地技能" disabled={!filtered.length || busy} value={selected}
            onChange={path => void collect(path)} placeholder={!skills ? error ? '技能列表加载失败' : '正在读取技能' : '请选择技能'}
            options={filtered.slice(0, 60).map(skill => ({ value: skill.path, label: skill.name, detail: skill.path }))} />
          {filtered.length > 60 && <p className="muted">输入技能名称可缩小范围。</p>}
        </div>
        {busy && <p role="status">正在读取技能并生成卡片…</p>}
        {error && <p role="alert">{error}</p>}
        <div className="actions"><Dialog.Close className="quiet" disabled={busy}>关闭</Dialog.Close>
          {error && <button className="button primary" type="button" onClick={() => {
            if (selected) void collect(selected);
            else setAttempt(value => value + 1);
          }}>重试</button>}</div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function KnowledgeCardEditor({ mode, card, directories, directoryId, kind, onClose, onSaved, onRestoreFocus }: {
  mode: EditorMode; card?: KnowledgeCard; directories: KnowledgeDirectory[]; directoryId: string;
  kind: KnowledgeKind; onClose: () => void;
  onSaved: (target?: { directoryId: string; kind: KnowledgeKind }, advance?: boolean) => void;
  onRestoreFocus: () => void;
}) {
  const [draft, setDraft] = useState<KnowledgeDraft>(card ?? { title: '', body: '', source: '', reference: '', applicability: '', kind });
  const [target, setTarget] = useState(card?.directoryId ?? directoryId);
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const staged = card?.status === 'publishing';
  const manual = mode === 'manual';
  const titles = { direct: '写入当前文档', manual: '新增卡片', review: '审核与归类' };
  function update<Key extends keyof KnowledgeDraft>(key: Key, value: KnowledgeDraft[Key]) {
    setDraft(current => ({ ...current, [key]: value }));
  }
  async function removeAndAdvance() {
    if (!card || busy) return;
    setBusy(true);
    setError('');
    try {
      await knowledgeCardApi.close(card.id);
      onSaved(undefined, true);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  async function save(decision: 'accepted' | 'returned' | 'rejected' = 'accepted', advance = false) {
    if (busy) return;
    const publish = mode === 'direct' || (mode === 'review' && decision === 'accepted');
    if (manual && (!draft.title.trim() || !draft.source.trim() || !draft.reference.trim())) return setError('请填写标题、来源和参考。');
    if (![draft.title, draft.body, draft.source, draft.reference, draft.applicability].some(value => value.trim())) return setError('请至少填写一项内容。');
    if (publish && !target) return setError('请选择目标目录。');
    setBusy(true);
    setError('');
    try {
      await api(card ? '/api/commands/knowledge-cards/' + encodeURIComponent(card.id) + '/review' : '/api/commands/knowledge-cards', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, requestId, decision, directoryId: publish ? target : undefined }),
      });
      onSaved(publish ? { directoryId: target, kind: draft.kind } : undefined, advance);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" />
      <Dialog.Content className="command-dialog knowledge-editor" onCloseAutoFocus={event => {
        event.preventDefault();
        onRestoreFocus();
      }}>
        <Dialog.Title>{titles[mode]}</Dialog.Title>
        <Dialog.Description>{mode === 'direct' ? '各项选填。填写任一项后可保存到当前 Markdown。'
          : manual ? '标题、来源和参考必填。保存后进入收集卡片。' : '确认卡片内容和写入位置。'}</Dialog.Description>
        <form onSubmit={event => { event.preventDefault(); void save(); }}>
          <fieldset disabled={busy || staged} className="knowledge-editor-fields">
            {mode === 'review' && <FieldSelect label="目标目录" value={target} disabled={busy || staged}
              onChange={setTarget} options={directories.map(directory => ({ value: directory.id, label: directory.name }))} />}
            {mode !== 'direct' && <FieldSelect label={mode === 'review' ? '目标文档' : '知识类型'} value={draft.kind}
              disabled={busy || staged} onChange={value => update('kind', value)} options={options} />}
            <label>标题{manual && <small>必填</small>}<input required={manual} maxLength={120} value={draft.title} onChange={event => update('title', event.target.value)} /></label>
            <label>正文（Markdown）<textarea maxLength={24000} value={draft.body} onChange={event => update('body', event.target.value)} /></label>
            <label>来源{manual && <small>必填</small>}<input required={manual} placeholder="例如文档、会话或验收记录" maxLength={4096} value={draft.source} onChange={event => update('source', event.target.value)} /></label>
            <label>参考{manual && <small>必填</small>}<input required={manual} placeholder="链接、文件路径或原文依据" maxLength={4096} value={draft.reference} onChange={event => update('reference', event.target.value)} /></label>
            <label>适用对象<input placeholder="领域、项目、技能或工作流环节" maxLength={2000} value={draft.applicability} onChange={event => update('applicability', event.target.value)} /></label>
          </fieldset>
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <Dialog.Close type="button" className="quiet" disabled={busy}>取消</Dialog.Close>
            {mode === 'review' && !staged && <>
              <button type="button" className="quiet" disabled={busy} onClick={() => void save('returned')}>退回补充</button>
              <button type="button" className="quiet" disabled={busy} onClick={() => void save('rejected')}>拒绝</button>
            </>}
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? '正在保存…' : mode === 'review' ? staged ? '重试写入' : '通过并写入' : mode === 'direct' ? '保存并写入' : '保存卡片'}
            </button>
            {card && <>
              <button type="button" className="quiet" disabled={busy || staged} onClick={() => void removeAndAdvance()}>删除下一个</button>
              <button type="button" className="button primary" disabled={busy} onClick={() => void save('accepted', true)}>采纳下一个</button>
            </>}
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
