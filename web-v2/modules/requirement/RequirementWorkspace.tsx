import {OrcaComposer} from '../../components/ui/OrcaComposer';
import {ChatModel, useChatModel} from '../../components/ui/ChatModel';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { Link } from 'react-router';
import { createPortal } from 'react-dom';
import type { RequirementDetail } from '../../../shared/requirements';
import { FieldSelect } from '../../components/ui/FieldSelect';
import { RequirementMessages, type RequirementChatItem } from './RequirementMessages';
import { Icon } from '../../components/icons/Icon';
import { executionLabels } from '../execution/panorama/panorama-presentation';

type Turn = { id: string; prompt: string; answer: string; status: string; error?: string; created_at: number };
type Document = { id: string; title: string; kind: string; content: string; sync_status: string; source_url?: string; created_at: number };
type Change = { at: number | null; actor: string; title: string; turn?: Turn };

function ChangeHistory({ workspace }: { workspace: Workspace & { history?: Change[] } }) {
  const changes: Change[] = [...(workspace.history ?? [])];
  const turnIds = new Set(workspace.turns.map(turn => turn.id));
  for (const turn of workspace.turns) {
    const scheduled = turn.id.startsWith('followup:');
    const action = turn.prompt.match(/^(提测|排期|开发|测试验收|上预发布|上线|技术方案)：/)?.[1];
    changes.push({ at: turn.created_at, actor: scheduled ? 'AI 定时跟进' : '人工发起 · AI 处理',
      title: scheduled ? '核对需求阶段' : action ? '请求' + action : turn.prompt.slice(0, 45), turn });
  }
  for (const doc of workspace.documents) {
    changes.push({ at: doc.created_at, actor: turnIds.has(doc.id) ? 'AI' : '人工',
      title: '添加文档 · ' + doc.title + (doc.sync_status === 'synced' ? '（已同步 需求管理平台）' : '') });
  }
  if (!changes.length) return null;
  return <div className="requirement-history">{changes.sort((a,b) => (b.at ?? 0) - (a.at ?? 0)).map(({at, actor, title, turn}, index) => {
    const label = <><small>{actor} · {at ? new Date(at).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai'}) : '时间未记录'}</small>{title}</>;
    return turn ? <details className="requirement-document" key={turn.id}>
      <summary>{label} · {turn.status === 'completed' ? '已回复' : turn.status === 'failed' ? '处理失败' : '处理中'}</summary>
      <p>{turn.prompt}</p><MarkdownContent>{turn.answer || turn.error || '正在处理…'}</MarkdownContent>
    </details> : <div key={index} className="requirement-document">{label}</div>;
  })}</div>;
}
type Workspace = { turns: Turn[]; items?: RequirementChatItem[]; documents: Document[]; employee?:{id:string;name:string} };
async function request<T>(url: string, body?: object): Promise<T> {
  const response = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message ?? '操作失败，请重试。');
  return result;
}
export function requirementStages(requirement: RequirementDetail) {
  const source = requirement.issueTracker;
  if (!source) return null;
  const state = source.state;
  const current = /上线|投产|发布/.test(state) ? 5 : /测试|提测|验收/.test(state) ? 4 : /开发|实现/.test(state) ? 3
    : /技术方案/.test(state) ? 2 : /评审/.test(state) ? 1 : /新建|创建/.test(state) ? 0 : -1;
  const date = (value?: number) => value ? new Date(value).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '待确定';
  const stages = [
    { name: '需求创建', caption: source.createdAt ? date(source.createdAt) + ' 创建' : '' },
    { name: '需求评审', caption: '' }, { name: '技术方案', caption: '' },
    { name: '需求开发', caption: source.schedule?.development ? date(source.schedule.development) + ' 计划开始' : '' },
    { name: '需求提测', caption: source.schedule?.test ? date(source.schedule.test) + ' 计划提测' : '' },
    { name: '需求上线', caption: source.schedule?.release ? date(source.schedule.release) + ' 计划上线' : '' },
  ];
  return { stages, current, date };
}

export function RequirementTimeline({ requirement }: { requirement: RequirementDetail }) {
  const timeline = requirementStages(requirement);
  const source = requirement.issueTracker;
  if (!timeline || !source) return null;
  const { stages, current, date } = timeline;
  return <section className="requirement-progress"><ol className="requirement-stages">{stages.map((stage, index) => <li key={stage.name} aria-current={index === current ? 'step' : undefined}>
    <span>{stage.name}</span>{stage.caption && <small title={stage.caption}>{stage.caption.split(' ')[0]}{index>0&&<><br/>计划</>}</small>}
  </li>)}</ol>
  {!!source.schedule?.items?.length&&<section className="requirement-schedule"><h3>排期任务</h3><ol>{source.schedule.items.map(item => <li key={item.id}>
    <small>{date(item.start)}{item.end ? ' — ' + date(item.end) : ''}</small>
    <strong>{item.title}</strong><span>{({DESIGNING:'设计',DEVELOPING:'开发',TESTING:'测试',PUBLISHING:'发布'} as Record<string,string>)[item.stage] ?? item.stage} · {item.assigned}{item.effort ? ' · ' + item.effort + (item.effortUnit ?? '') : ''}</span>
  </li>)}</ol></section>}</section>;
}

export function RequirementWorkspace({ requirement, projectName, resourceTarget, chatVisible, onChat, onUpdated }: { requirement: RequirementDetail; projectName:(id:string)=>string; resourceTarget: HTMLElement | null; chatVisible: boolean; onChat: () => void; onUpdated: () => void }) {
  const [workspace, setWorkspace] = useState<Workspace>({ turns: [], documents: [] });
  const [draft, setDraft] = useState('');
  const [tab, setTab] = useState('history');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [plan, setPlan] = useState<Turn>();
  const [adding, setAdding] = useState(false);
  const [docError,setDocError]=useState('');
  const [readError,setReadError]=useState('');
  const documentKey = useRef(crypto.randomUUID());
  const pending = useRef<{ id: string; message: string; action: string; planId?: string; model?: string } | undefined>(undefined);
  const chatModel = useChatModel('requirement:' + requirement.id);
  const transcript = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const observedCompletion = useRef('');
  useEffect(() => {
    const last = workspace.turns.at(-1);
    const signature = last ? last.id + ':' + last.status + ':' + last.answer : '';
    if(last && last.status !== 'running' && observedCompletion.current !== signature) {
      observedCompletion.current = signature; onUpdated();
    }
  }, [workspace.turns, onUpdated]);
  useLayoutEffect(() => {
    if (chatVisible && followLatest.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [chatVisible, workspace.turns, workspace.items]);
  const endpoint = '/api/v2/requirements/' + requirement.id + '/workspace';
  const active = workspace.turns.some(turn => turn.status === 'running');
  useEffect(() => {
    let cancelled = false;
    let timer:ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const value = await request<Workspace>(endpoint);
        if (!cancelled) {setWorkspace(value);setReadError('')}
      } catch (error) { if (!cancelled) setReadError((error as Error).message); }
      finally { if(!cancelled)timer=setTimeout(refresh,2500); }
    }
    if(!busy)void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [endpoint,busy]);
  async function send(action = 'chat', message = draft, planId?: string, model = chatModel.selected) {
    if (busy || active || !message.trim()) return;
    if (chatModel.unavailable && model === chatModel.selected) {
      setError('所选模型不可用，请重新选择模型。');
      return;
    }
    onChat();
    const previous = pending.current;
    const input = previous && previous.action === action && previous.message === message && previous.planId === planId && previous.model === model
      ? previous : { id: crypto.randomUUID(), action, message, planId, model };
    pending.current = input;
    setBusy(true); setError('');
    try {
      const url = '/api/commands/v2/requirements/' + requirement.id + '/chat';
      const { preview } = await request<{ preview?: { target: string; impact: string; version: string; token: string } }>(url, input);
      if (preview) {
        if (!window.confirm([message, requirement.title, preview.target, preview.version, preview.impact, '确认执行？'].join('\n'))) {
          pending.current = undefined;
          return;
        }
        await request(url, { ...input, approval: preview.token });
      }
      setWorkspace(await request<Workspace>(endpoint));
      pending.current = undefined; if(message===draft)setDraft('');
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  const state = requirement.issueTracker?.state ?? '';
  const testDue = !!requirement.issueTracker?.schedule?.test && requirement.issueTracker.schedule.test < Date.now() + 86400000 && /开发|实现/.test(state);
  const selectedDoc = workspace.documents.find(item => item.id === selected);
  const latest=workspace.turns.at(-1);
  useEffect(()=>{if(plan&&latest?.id!==plan.id)setPlan(undefined)},[latest?.id,plan]);
  const stageTurns=workspace.turns.filter(turn => /^(提测|排期|开发|测试验收|上预发布|上线)：|定时核对/.test(turn.prompt));
  return <div className="requirement-bottom">
    <section className="requirement-conversation" aria-label="需求跟进">
      <div className="requirement-transcript" ref={transcript} onScroll={event => {
        const element = event.currentTarget;
        if (!element.clientHeight) return;
        followLatest.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        setShowLatest(!followLatest.current);
      }}>{workspace.turns.map(turn => <RequirementMessages key={turn.id} turn={turn}
        items={(workspace.items ?? []).filter(item => item.turnId === turn.id)} employee={workspace.employee?.name ?? '需求推进员工'} />)}</div>
      {showLatest && <button className="quiet requirement-jump-latest" onClick={() => {
        followLatest.current = true; setShowLatest(false);
        transcript.current?.scrollTo({top:transcript.current.scrollHeight,behavior:'smooth'});
      }}>回到最新消息 ↓</button>}
      {chatVisible && !requirement.archived && !plan && latest?.status==='completed' && latest.answer && latest.prompt==='请根据当前需求给出下一步计划。' &&
        <button className="quiet" onClick={()=>setPlan(latest)}>按此计划推进</button>}
      {plan && chatVisible && latest?.id===plan.id && <section className="requirement-write-confirmation">
        <p>按上方这轮计划处理当前需求。输入不完整的操作将先补齐信息，实际写入通过相应技能执行并回读。</p>
        <button className="button" disabled={busy || active} onClick={() => {
          void send('execute', '确认按所选计划推进当前需求，缺少输入先向我说明。', plan.id); setPlan(undefined);
        }}>确认执行</button><button className="quiet" onClick={() => setPlan(undefined)}>取消</button>
      </section>}
      {!requirement.archived && !plan && <><div className="req-tools">
        <details><summary>阶段操作</summary><div className="requirement-shortcuts">
        <button disabled={busy || active} onClick={() => void send('schedule', '预览排期')}>排期</button>
        <button disabled={busy || active} onClick={() => void send('design', '请按技术方案技能编写当前需求方案。')}>编写技术方案</button>
        <button disabled={busy || active} onClick={() => void send('develop', '开发：请按确认的方案开始或继续当前需求开发。')}>开发</button>
        <button disabled={busy || active} onClick={() => void send('verify', '测试验收：请验证当前需求版本并回填验收证据。')}>测试验收</button>
        <button disabled={busy || active} onClick={() => void send('submitTest', '预览提测')}>提测</button>
        <button disabled={busy || active} onClick={() => void send('preRelease', '预览预发布')}>上预发布</button>
        <button disabled={busy || active} title="核对上线条件，不执行发布" onClick={() => void send('launchCheck', '上线：请核对当前需求的上线条件，列出已有证据和待确认项。仅检查，不执行发布。')}>上线</button>
        </div></details>
        <button disabled={busy || active} onClick={() => void send('plan', '请根据当前需求给出下一步计划。')}>下一步计划</button>
      </div>
      {testDue && <p role="status">已临近计划提测时间。请先核对开发、联调、自测及流水线证据。</p>}
      <form className="requirement-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
        <OrcaComposer id="requirement-message" label="跟进当前需求" action="发送" placeholder="与需求跟进员工沟通…" onFocus={onChat} value={draft} change={setDraft} send={()=>void send()} max={6000} disabled={busy||active}
          blocked={chatModel.unavailable} context={<ChatModel model={chatModel} disabled={busy||active}/>} controls={
          <div className="requirement-composer-footer">
            {workspace.employee ? <a href={'/people#/?' + new URLSearchParams({ id: workspace.employee.id })}
              title="查看负责员工详情">{workspace.employee.name}</a> : <span role="status">未读取到负责员工</span>}
          </div>}/>
      </form></>}
      {error && <p role="alert">{error}</p>}
      {readError && <p role="alert">沟通和资料读取失败，正在重试。{readError}</p>}
      {pending.current && !busy && <button disabled={active} onClick={() => {const item=pending.current;if(item)void send(item.action,item.message,item.planId,item.model)}}>重试原消息</button>}
    </section>
    {resourceTarget && createPortal(<aside className="requirement-resources">
      <div className="goal-tabs" role="tablist" aria-label="需求资料">
        <button role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>操作记录</button>
        <button role="tab" aria-selected={tab === 'documents'} onClick={() => setTab('documents')}>文档</button>
        <button role="tab" aria-selected={tab === 'work'} onClick={() => setTab('work')}>事项{requirement.work.length?' '+requirement.work.length:''}</button>
        <button role="tab" aria-selected={tab === 'groups'} onClick={() => setTab('groups')}>群聊</button></div>
      {tab === 'history' ? <div role="tabpanel"><ChangeHistory workspace={workspace} /></div> : tab === 'documents' ? <div role="tabpanel">
        {!requirement.archived&&!adding&&<button className="add-doc" title="添加文档" onClick={()=>{setAdding(true);setDocError('');setSelected(undefined)}}><Icon name="plus"/>添加文档</button>}
        {docError&&<p role="alert">{docError}</p>}
        {adding && <form className="goal-edit" onSubmit={async event => {
          event.preventDefault(); const fields = Object.fromEntries(new FormData(event.currentTarget));
          setBusy(true); setDocError('');
          try {
            await request('/api/commands/v2/requirements/' + requirement.id + '/documents', { ...fields, id: documentKey.current });
            documentKey.current = crypto.randomUUID(); setAdding(false); setWorkspace(await request<Workspace>(endpoint));
          } catch (error) { setDocError((error as Error).message); }
          finally { setBusy(false); }
        }}><fieldset disabled={busy}>
          <label>名称<input name="title" required maxLength={200} /></label>
          <FieldSelect label="类型" name="kind" options={['产品文档','技术方案','验收文档','依赖方案'].map(value => ({value,label:value}))} />
          <label>来源链接<input name="url" type="url" /></label>
          <label>正文<textarea name="content" rows={5} maxLength={100000} /></label>
          <button className="button">保存</button><button type="button" onClick={()=>{setAdding(false);setDocError('')}}>取消</button>
        </fieldset></form>}
        {requirement.issueTracker?.documents?.map(item => <a key={item.url} className="requirement-document" href={item.url} target="_blank" rel="noreferrer">
          <small>{item.kind} · 需求管理平台 ↗</small><span>{item.title}</span>
          {(item.creator || item.updater) && <small>创建 {item.creator || '待核对'} · 更新 {item.updater || '待核对'}</small>}</a>)}
        {workspace.documents.map(item => <div key={item.id}><button className="requirement-document" aria-expanded={selected===item.id} onClick={() => {setSelected(selected===item.id?undefined:item.id);setDocError('')}}>
          <small>{item.kind} <Icon name={selected===item.id?'collapse':'expand'}/></small><span>{item.title}</span></button>
        {selectedDoc?.id===item.id && <section className="requirement-document-content">
          {item.source_url && <a href={item.source_url} target="_blank" rel="noreferrer">打开来源 ↗</a>}
          <MarkdownContent>{item.content}</MarkdownContent>
        </section>}
        </div>)}
      </div> : tab === 'groups' ? <div role="tabpanel">{requirement.issueTracker?.groups?.map(group => <div className="requirement-document" key={group.id}><span>{group.name}</span><small>群 ID {group.id}</small></div>)}{!requirement.issueTracker?.groups?.length && <p className="copy">未关联群聊，提测通知将跳过。</p>}</div> : <div role="tabpanel">
        {requirement.work.map(item => <section key={item.id}>
          <Link className="requirement-document" to={item.href}><strong>{item.title}</strong><small>{projectName(item.projectId)} · {executionLabels[item.status]??item.status}{item.handover && ' · 查看执行全景 →'}</small></Link>
          {item.handover?.steps.map(step => <Link className="requirement-document" key={step.key} to={item.href + '&step=' + step.key}>
            <small>{{ recorded: '历史证据', checking: '待核对', planned: '未执行' }[step.status]} · {workspace.employee?.name ?? '需求推进员工'}</small>
            <span>{step.title}</span></Link>)}
        </section>)}
        {requirement.work.length<requirement.workIds.length&&<p role="status">部分关联事项暂不可读取。</p>}
        {!!stageTurns.length&&<details><summary>阶段沟通记录</summary>
          {stageTurns.map(turn => <details className="requirement-document" key={turn.id}><summary>{turn.prompt.includes('：') ? turn.prompt.split('：')[0] : '阶段跟进'} · {turn.status === 'completed' ? '已处理，查看结果' : turn.status === 'failed' ? '处理失败' : '执行中'}</summary><MarkdownContent>{turn.answer || turn.error || '正在处理…'}</MarkdownContent></details>)}
        </details>}</div>}
    </aside>, resourceTarget)}
  </div>;
}
