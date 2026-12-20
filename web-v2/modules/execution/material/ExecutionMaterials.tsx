import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { MarkdownContent } from '../../../components/markdown/MarkdownContent';
import type { Artifact, CaseDetail, DeliveryHistory, DiagnosisResult, Evidence } from '../../../../shared/contracts';
import { api } from '../../../infrastructure/http';
import { MarkdownDocument } from '../../../components/markdown/MarkdownDocument';
import { displayTime } from '../../../shared/utils/displayTime';
import { ReadableMaterial, readStructuredContent } from './ReadableMaterial';
import { Icon } from '../../../components/icons/Icon';

const names: Record<string, string> = { 'delegation-input': '用户原始交办', 'planning-prd': '文档需求快照',
  'failure-log': '单测失败日志', 'notification-archive': '原通知档案',
  'coordination-observation': '项目推进上下文' };
export const materialLabel = (item: Evidence) => item.label || names[item.id] || item.path.split('/').at(-1) || item.id;
function isMarkdownMaterial(item: Evidence) {
  return (item as Artifact).storage === 'database' || /\.(md|markdown)$/i.test(item.path)
    || item.id === 'planning-prd' || item.id.startsWith('km-') || item.category === 'skill';
}
function materialMarkdown(item: Evidence) {
  if ((item as Artifact).storage === 'database') {
    const result: DiagnosisResult = JSON.parse(item.content || '{}');
    return [result.summary, result.recommendation,
      result.cause && '## 分析依据\n\n' + result.cause,
      result.limitations && '## 未解决事项\n\n' + result.limitations].filter(Boolean).join('\n\n');
  }
  const content = item.content ?? '';
  if (isMarkdownMaterial(item)) return content;
  const fences = content.match(/`{3,}/g) ?? [];
  const fence = '`'.repeat(fences.reduce((length, match) => Math.max(length, match.length + 1), 3));
  return `${fence}text\n${content}\n${fence}`;
}
function documentName(item: Evidence) {
  return (item as Artifact).storage === 'database' ? '历史交付报告.md' : materialLabel(item);
}
export function MaterialFiles({ caseId, items, kind, snapshotId, inline = false, fileRows = false }: {
  caseId: string; items: Evidence[]; kind: 'artifacts' | 'evidence'; snapshotId?: string; inline?: boolean; fileRows?: boolean;
}) {
  const [opened, setOpened] = useState<Evidence>();
  const [expanded, setExpanded] = useState<Evidence>();
  const [loading, setLoading] = useState('');
  const [error, setError] = useState<{ id: string; message: string }>();
  const request = useRef<AbortController>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [previewPath, setPreviewPath] = useState('');
  const documentRequest = useRef(0);
  useEffect(() => () => request.current?.abort(), [caseId, kind, snapshotId]);
  const hasLibrary = kind === 'artifacts' && items.length > 1;
  const structured = opened && !isMarkdownMaterial(opened) ? readStructuredContent(opened.content ?? '', opened.category === 'context') : undefined;
  const fullscreen = opened && (fileRows || (!structured && (hasLibrary || isMarkdownMaterial(opened))));
  const read = (id: string, signal?: AbortSignal) => api<Evidence>(`/api/cases/${caseId}/${kind}/${encodeURIComponent(id)}`
    + (snapshotId ? '?' + new URLSearchParams({ snapshot: snapshotId }) : ''), { signal });
  async function show(id: string, button: HTMLButtonElement) {
    request.current?.abort();
    if (fileRows) {
      setExpanded(undefined);
      if (expanded?.id === id || loading === id) {
        setLoading('');
        return;
      }
    }
    const controller = new AbortController();
    request.current = controller;
    trigger.current = button;
    setLoading(id); setError(undefined);
    try {
      const material = await read(id, controller.signal);
      if (!controller.signal.aborted) {
        if (fileRows) setExpanded(material);
        else { setOpened(material); setPreviewPath(material.path); }
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError({ id, message: (failure as Error).message });
    } finally {
      if (!controller.signal.aborted) setLoading('');
    }
  }
  return <>{items.map(item => fileRows ? <div className="delivery-file-entry" key={item.id}>
    <button type="button" className="delivery-file-row" aria-busy={loading === item.id}
      aria-expanded={expanded?.id === item.id} onClick={event => void show(item.id, event.currentTarget)}>
      <span className="delivery-file-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6" /></svg></span>
      <span className="delivery-file-label"><strong>{materialLabel(item)}</strong>
        {loading === item.id ? <small>正在加载…</small> : kind === 'artifacts' && (item as Artifact).createdAt != null
          ? <small>归档 · {displayTime((item as Artifact).createdAt)}</small> : item.category === 'skill' && <small>已加载技能</small>}</span>
      <span aria-hidden="true">›</span>
    </button>
    {expanded?.id === item.id && <div className="delivery-inline-preview">
      <div className="delivery-inline-toolbar">
        <button type="button" className="ui-icon-action" aria-haspopup="dialog"
          title="全屏预览" aria-label={`全屏预览 ${materialLabel(expanded)}`} onClick={event => {
          trigger.current = event.currentTarget;
          setPreviewPath(expanded.path);
          setOpened(expanded);
        }}><Icon name="fullscreen" /></button>
      </div>
      {isMarkdownMaterial(expanded) ? <MarkdownContent disallowedElements={['img']}
        components={{ a: ({ children }) => <span>{children}</span> }}>
        {materialMarkdown(expanded).trim()}
      </MarkdownContent> : <p className="live-copy material-preview-body">
        {expanded.content?.trim() || ''}
      </p>}
    </div>}
    {error?.id === item.id && <p role="alert">{error.message}</p>}</div> : <article className="material-file" key={item.id}>
    <div>{inline ? <button type="button" className="space-file-name" aria-busy={loading === item.id}
      onClick={event => void show(item.id, event.currentTarget)}>{materialLabel(item)}{loading === item.id ? ' · 正在加载…' : ''}</button>
      : <strong>{materialLabel(item)}</strong>}<small>{kind === 'artifacts'
      ? (item as Artifact).storage === 'database' ? '历史结果 · 数据库归档，未记录独立文件' : '本次生成 · 已归档'
      : item.category === 'skill' ? '实际加载的技能' : '输入或参考资料'}</small><code>{item.path}</code></div>
    {!inline && <button className="button" aria-busy={loading === item.id} onClick={event => void show(item.id, event.currentTarget)}>{loading === item.id ? '正在加载…' : '查看内容'}</button>}
    {error?.id === item.id && <p role="alert">{error.message}</p>}
  </article>)}
    <Dialog.Root open={!!opened} onOpenChange={open => { if (!open) { documentRequest.current += 1; setOpened(undefined); } }}><Dialog.Portal>
      <Dialog.Overlay className="evidence-overlay" /><Dialog.Content className={fullscreen ? `evidence-dialog markdown-fullscreen${fileRows ? ' delivery-document-preview' : ''}` : 'evidence-dialog material-preview'}
        onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}>
        <Dialog.Title className={fullscreen ? 'document-accessible-label' : undefined}>{opened ? materialLabel(opened) : '文件内容'}</Dialog.Title>
        <Dialog.Close className="document-close" aria-label="关闭预览">×</Dialog.Close>
        {fullscreen ? <><Dialog.Description className="document-accessible-label">本次归档资料的全屏预览。</Dialog.Description>
          {fileRows && <details className="delivery-preview-path"><summary>归档路径</summary><code>{previewPath}</code></details>}</> : <>
        <Dialog.Description className="live-copy">{!structured && <>{opened?.path}<br /></>}展示本次归档内容，原文件后续修改不影响此版本。</Dialog.Description>
        <details><summary>版本指纹</summary><code className="live-copy">{opened?.sha256}</code>{opened?.revision && <p>{opened.revision}</p>}</details>
        {structured && <details><summary>归档来源</summary><code className="live-copy">{opened?.path}</code></details>}
        </>}
        {opened && (structured ? <ReadableMaterial data={structured} original={opened.content ?? ''} /> : fullscreen && (hasLibrary || isMarkdownMaterial(opened)) ? <MarkdownDocument name={documentName(opened)} library={hasLibrary ? {
          selectedId: opened.id,
          documents: items.map(item => ({ id: item.id, name: materialLabel(item) })),
          read: async id => {
            const requestId = ++documentRequest.current;
            const material = await read(id);
            if (fileRows && requestId === documentRequest.current) setPreviewPath(material.path);
            const content = materialMarkdown(material);
            return content;
          },
        } : undefined}>{materialMarkdown(opened) || ''}</MarkdownDocument> : (
          <p className="live-copy material-preview-body">{opened.content}</p>
        ))}
      </Dialog.Content></Dialog.Portal></Dialog.Root>
  </>;
}
export function ExecutionMaterials({ detail, evidenceIds, snapshot, view, artifactRows = false }: {
  detail: CaseDetail; evidenceIds?: string[]; snapshot?: DeliveryHistory['snapshots'][number]; view?: 'inputs' | 'delivery'; artifactRows?: boolean;
}) {
  const artifacts = snapshot?.artifacts ?? detail.artifacts;
  const evidence = snapshot?.sourceEvidence ?? detail.evidence;
  if (evidenceIds) return evidence.some(item => evidenceIds.includes(item.id))
    ? <MaterialFiles caseId={detail.id} kind="evidence" items={evidence.filter(item => evidenceIds.includes(item.id))} />
    : null;
  return <>{view !== 'inputs' && <section className="execution-progress-card"><h3>产物 · {artifacts.length}</h3>
    {!artifacts.length && <p className="copy muted">本次运行尚未登记生成的产物文件。</p>}
    <MaterialFiles key={snapshot?.id ?? detail.id} caseId={detail.id} kind="artifacts" items={artifacts} snapshotId={snapshot?.id} fileRows={artifactRows} />
  </section>}{view !== 'delivery' && <section className="execution-progress-card"><h3>证据 · 输入、参考资料与技能（{evidence.length}）</h3>
    {!snapshot && <div><h4>用户输入 / 原始信号</h4><p className="live-copy">{detail.signal.content}</p></div>}
    <MaterialFiles key={snapshot?.id ?? detail.id} caseId={detail.id} kind="evidence" items={evidence} snapshotId={snapshot?.id} />
  </section>}</>;
}
