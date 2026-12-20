import { workStage } from '../../../shared/work-stage';
import { useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { GoalDetail, GoalRevision } from './types';
import { runUrl } from '../work-item';
import { createPortal } from 'react-dom';
import * as Tabs from '@radix-ui/react-tabs';
import type { GoalConfiguration } from '../../../shared/goal-configuration';
import { GoalControlsHost } from './GoalLifecycle';
import { GoalAction } from './GoalAction';
import { StageDocument } from './StageDocument';
import { Icon } from '../../components/icons/Icon';
import { FieldSelect } from '../../components/ui/FieldSelect';
const operationLabels: Record<string, string> = {
  'goal.outline_preview':'生成规划草案','goal.started':'确认启动',
  'goal.plan_message':'规划说明','goal.plan_failed':'规划失败','goal.plan_proposed':'推进计划建议',
  'goal.plan_adopted':'采用计划','goal.plan_progress':'推进状态变化',
  'goal.clarification_reopened': '退回需求澄清，保留原产出',
  'goal.alignment_opened': '开启对齐', 'goal.alignment_message': '对齐留言', 'goal.proposed': 'Codex 建议',
  'goal.alignment_confirmed': '确认修改', 'goal.alignment_failed': '对齐失败', 'goal.execution_started': '执行目标',
  'goal.content_submitted': '内容核验通过，已关联证据并提交目标验收',
  'goal.create': '新建目标', 'goal.edit': '编辑目标', 'goal.condition': '修改完成条件',
  'goal.details': '更新负责人及依赖', 'goal.context-add': '添加关联', 'goal.context-remove': '移除关联',
  'goal.submit': '提交验收', 'goal.confirm': '作出验收决定', 'goal.link': '关联事项', 'goal.evidence': '登记证据',
  'goal.pause': '暂停目标', 'goal.resume': '恢复目标', 'goal.terminate': '终止目标',
};

function Revision({ value }: { value: GoalRevision }) {
  return <dl><dt>标题</dt><dd>{value.title}</dd><dt>完成条件</dt><dd>{value.requirement}</dd>
    <dt>验证方式</dt><dd>{value.verification}</dd></dl>;
}

const kinds = {progress:'进展',background:'背景',discussion:'讨论',codex:'Codex 会话',document:'文档',decision:'决定',policy:'推进策略'};
type Entry = {id:string; source:string; goal_version:number; created_at:number};
type Journal = {
  context: (Entry & {kind:keyof typeof kinds; content:string;extensions_json?:string})[];
  progress: (Entry & {occurred_at:number; scenario:string; result:string; output:string})[];
};

async function request(url:string, options:RequestInit): Promise<Journal> {
  const response = await fetch(url,options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message ?? '目标记录读取失败');
  return data;
}

type JournalProps = {
  history?:{answer:string}[];
  id:string; version:number; sidebar:HTMLElement|null;
  references?:GoalDetail['context']; candidates?:GoalDetail['candidates'];
  operations?: GoalDetail['operations'];
  executions?: GoalDetail['executions']; children?:ReactNode; outlineId?:string;
};

function Source({source,kind,executions}:{source:string;kind?:string;executions:GoalDetail['executions']}) {
  if (executions.some(item => item.id === source)) return <Link to={runUrl(source)}>查看执行会话</Link>;
  const thread = source.match(/^(?:codex:\/\/threads\/)?([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/i);
  if (thread && kind !== 'policy' && kind !== 'decision') {
    return <a href={'codex://threads/'+thread[1]}>打开原始会话</a>;
  }
  if (/^https?:\/\//i.test(source)) return <a href={source} target="_blank" rel="noreferrer">查看来源</a>;
  if (thread) return <Link to="/now">查看关注项</Link>;
  return <small>{source.split('/').pop()}</small>;
}

export function GoalJournal({id,version,sidebar,references=[],candidates=[],operations=[],executions=[],children,outlineId,history}:JournalProps) {
  const host = useContext(GoalControlsHost);
  const [tab,setTab] = useState('context');
  const [revisions,setRevisions] = useState<GoalConfiguration[]>();
  const [historyError,setHistoryError] = useState('');
  const [data,setData] = useState<Journal>();
  const [kind,setKind] = useState('background');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [key,setKey] = useState(() => crypto.randomUUID());
  const path = '/goals/'+encodeURIComponent(id)+'/journal';
  useEffect(() => {
    const controller = new AbortController();
    request('/api/v2'+path,{signal:controller.signal}).then(setData).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  },[path]);
  const loadHistory = !!host && tab === 'progress' && !revisions;
  useEffect(() => {
    if (!loadHistory) return;
    const controller = new AbortController();
    setHistoryError('');
    fetch('/api/v2/goals/'+encodeURIComponent(id)+'/revisions',{signal:controller.signal})
      .then(async response => {
        if (!response.ok) throw new Error();
        const result: { revisions: GoalConfiguration[] } = await response.json();
        if (!controller.signal.aborted) setRevisions(result.revisions);
      }).catch(() => {
        if (!controller.signal.aborted) setHistoryError('目标版本记录读取失败，请重新打开变更记录。');
      });
    return () => controller.abort();
  },[id,loadHistory]);
  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    setBusy(true);
    setError('');
    try {
      const body = JSON.stringify({...fields,kind,version,operationKey:key,occurredAt:fields.time ? new Date(String(fields.time)).getTime() : null});
      setData(await request('/api/commands/v2'+path,{method:'POST',headers:{'Content-Type':'application/json'},body}));
      setKey(crypto.randomUUID());
      form.reset();
      setKind(tab==='docs'?'document':'background');
      form.closest('details')?.removeAttribute('open');
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  const links=references.filter(item=>item.kind==='document');
  const documents=data?.context.filter(item=>item.kind==='document')??[];
  const notes=new Map<string,Journal['context']>();
  for(const item of data?.context??[]){
    if(item.kind!=='policy'&&item.kind!=='background')continue;
    const key=item.kind+':'+item.content;
    const group=notes.get(key)??[];
    group.push(item);
    notes.set(key,group);
  }
  const reports=executions.filter(run=>run.has_report);
  const seenStages=new Set<number>();
  const planned=(data?.context??[]).flatMap(item=>{
    const ext=JSON.parse(item.extensions_json||'{}');
    if(ext?.type!=='goal.stageDraft'||ext.outlineId!==outlineId||seenStages.has(ext.stage)) return [];
    seenStages.add(ext.stage);
    return (ext.items as NonNullable<GoalDetail['stageDraft']>['items']).flatMap(w=>w.documents.map(title=>({
      title,stage:ext.stage,name:ext.title,work:w.name,draft:ext
    })));
  });
  const events = (data?.progress ?? []).map(item => ({
    time:item.occurred_at, key:item.id, version:item.goal_version, title:item.scenario,
    result:item.result, output:item.output, source:item.source,
  }));
  for (const item of data?.context ?? []) {
    const ext=JSON.parse(item.extensions_json || '{}');
    if (ext?.type==='goal.outline') {
      events.push({time:item.created_at,key:item.id,version:item.goal_version,source:item.source,
        title:'02 目标规划 · '+ext.employeeName+(ext.confirmed?' · 已确认':' · 草案'),result:item.content,output:''});
      continue;
    }
    if (ext?.type!=='goal.assessment' && ext?.type!=='goal.answers') continue;
    const answered=ext.type==='goal.answers';
    events.push({time:item.created_at,key:item.id,version:item.goal_version,source:item.source,
      title:answered?(ext.confirm===false?'01 已记录研判回答':'01 已完成目标研判'):'01 Brush 智能助理 · 目标研判'+(ext.round?' · 第 '+ext.round+' 轮':''),
      result:answered?item.content:[ext.result.achievementMode,ext.result.objective,...ext.result.questions.map((q:{question:string})=>q.question)].join('\n'),
      output:ext.match?'02 匹配负责数字员工 · '+ext.match:''});
  }
  for (const run of executions) {
    const { major, minor, status } = workStage(run);
    const title = [major, minor, status].join(' · ');
    const related = events.find(item => item.source === run.id);
    if (related) {
      related.title = title;
      if ('reopened' in run && run.reopened) related.output = '原报告保留，未决问题已转入澄清。';
    } else {
      events.push({time:run.created_at,key:run.id,version:run.version,title,
        result:run.error ?? '',output:'',source:run.id});
    }
  }
  function progress(changes=false) {
    const versions=changes?revisions??[]:[];
    const rows = (changes?[]:events).map(item => ({
      time:item.time, key:item.key, content:<>
        <small>{new Date(item.time).toLocaleString()} · v{item.version}</small>
        <strong>{item.title}</strong>{item.result && <p>{item.result}</p>}{item.output && <p>产出 · {item.output}</p>}
        <Source source={item.source} executions={executions} />
      </>,
    }));
    for (const row of changes?operations:[]) {
      if (row.action === 'goal.execution_started') continue;
      rows.push({time:row.occurred_at, key:'operation:'+row.sequence, content:<>
        <small>{new Date(row.occurred_at).toLocaleString()} · {row.actor}{row.detail.version && ' · v'+row.detail.version}</small>
        <strong>{operationLabels[row.action] ?? row.action}</strong>
        {row.detail.message && <p>{row.detail.message}</p>}{row.detail.reason && <p>{row.detail.reason}</p>}
        {row.detail.proposal && <><p>{row.detail.proposal.reply}</p><Revision value={row.detail.proposal} /></>}
        {row.detail.before && row.detail.after && <details><summary>查看修改前后</summary>
          <h4>修改前</h4><Revision value={row.detail.before} /><h4>修改后</h4><Revision value={row.detail.after} />
        </details>}
      </>});
    }
    for (const item of versions) {
      const previous = versions.find(entry => entry.revision === item.revision-1);
      const title = item.status === 'draft' ? (item.revision === 1 ? '新建目标草稿' : '修改目标草稿')
        : previous?.status === 'draft' ? '确认目标版本' : '调整目标';
      rows.push({time:item.updatedAt, key:'revision:'+item.revision, content:<>
        <small>{new Date(item.updatedAt).toLocaleString()} · {item.changeBasisRef.actor} · v{item.version}</small>
        <strong>{title}</strong><p>{item.changeBasisRef.reason}</p>
        <details><summary>查看此版本</summary>
          <p>{item.title}</p><p>{item.objective}</p><p>{item.scopeRef.includes}</p>
          {item.scopeRef.excludes && <p>排除 · {item.scopeRef.excludes}</p>}
        </details>
      </>});
    }
    rows.sort((a,b) => b.time-a.time);
    return <div className="goal-events">
      {rows.map(row => <section key={row.key}>{row.content}</section>)}
    </div>;
  }
  function library(){
    return <div className="resource-library">
      {(links.length>0||documents.length>0)&&<><h3>关联资料</h3>
        {links.map(link=><a key={link.reference} className="document-link" href={link.reference} target="_blank" rel="noreferrer">
          <Icon name="document"/><span>{link.label||link.reference}</span><Icon name="external"/></a>)}
        {documents.map(item=><details key={item.id}>
          <summary>{item.source.split('/').pop()||item.content.slice(0,40)}</summary><p>{item.content}</p>
          <Source source={item.source} executions={executions}/></details>)}</>}
      {planned.length>0&&<><h3>计划草稿</h3>
        {planned.map((doc,i)=><div key={i} className="draft-row">
          <StageDocument title={doc.title} stage={doc.draft} answers={history}/>
          <small>第 {doc.stage} 阶段 · {doc.name}</small></div>)}</>}
      {reports.length>0&&<><h3>执行报告</h3>
        {reports.map(run=>{
          const title=candidates.find(item=>item.case_id===run.id)?.work_title?.split(' · ').at(-1)?.trim().split(/\r?\n/)[0]
            ||workStage(run).minor||run.workflow_name||'执行报告';
          return <Link key={run.id} className="document-link" to={runUrl(run.id,'evidence')}>
            <Icon name="document"/><span><span className="report-title" title={title}>{title}</span>
              <small>{new Date(run.created_at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</small>
            </span><Icon name="external"/>
          </Link>
        })}</>}
    </div>
  }
  function addRecord(type:string){
    host?.reveal();
    setTab('context');
    setKind(type);
    const record=sidebar?.querySelector<HTMLDetailsElement>('details.goal-record');
    if(!record)return;
    record.open=true;
    requestAnimationFrame(()=>{record.scrollIntoView({block:'nearest'});record.querySelector('textarea')?.focus()});
  }
  return <>
    <section className="goal-timeline"><h3>进展时间轴</h3><button className="note-add" onClick={()=>addRecord('progress')}>＋ 添加进展</button>{progress()}</section>
    <div className="chat-pane"><button className="note-add" onClick={()=>addRecord('discussion')}>＋ 添加讨论</button>
      {data?.context.filter(item=>['discussion','codex','decision'].includes(item.kind)).map(item=>
        <section key={item.id}><small>{kinds[item.kind]} · {new Date(item.created_at).toLocaleString()}</small>
          <p>{item.content}</p><Source source={item.source} kind={item.kind} executions={executions}/></section>)}
      {operations.filter(op=>!op.detail.opening&&(op.detail.message||op.detail.proposal?.reply||op.detail.threadId)).map(op=>
        <section key={op.sequence}><small>{op.actor} · {new Date(op.occurred_at).toLocaleString()}</small>
          <p>{op.detail.message||op.detail.proposal?.reply||operationLabels[op.action]}</p>
          {op.detail.threadId&&<a href={'codex://threads/'+op.detail.threadId}>打开原始会话</a>}</section>)}
    </div>
    {sidebar && createPortal(<Tabs.Root value={tab} onValueChange={next=>{
      setTab(next);
      const record=sidebar.querySelector<HTMLDetailsElement>('.goal-record');
      if(record&&!busy){record.open=false;setKind(next==='docs'?'document':'background')}
    }}>
    <Tabs.List aria-label="目标资料">
      <Tabs.Trigger value="context">上下文</Tabs.Trigger>
      <Tabs.Trigger ref={host?.historyTab} value="progress">变更记录</Tabs.Trigger>
      <Tabs.Trigger value="docs">文档</Tabs.Trigger>
    </Tabs.List>
    <details className="goal-record" hidden={tab==='progress'}><summary title={tab==='docs'?'添加文档':'添加记录'} aria-label={tab==='docs'?'添加文档':'添加记录'}>
      {tab==='docs'?<Icon name="plus"/>:<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d="M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M16 5l3 3m-9 9-4 1 1-4L18 3a2.1 2.1 0 0 1 3 3Z"/></svg>}
    </summary>
      <form onSubmit={save}><fieldset disabled={busy}>
        <FieldSelect label="记录类型" compact value={kind} onChange={setKind} disabled={busy}
          options={Object.entries(kinds).map(([value, label]) => ({ value, label }))} />
        {kind === 'progress' && <>
          <label>发生时间<input required type="datetime-local" name="time" /></label>
          <label>场景<input required name="scenario" /></label>
          <label>产出<input required name="output" /></label>
        </>}
        {kind === 'policy' && <small>保存策略只记录要求，执行需要单独授权。</small>}
        <label>内容<textarea name="content" required /></label>
        <label>来源或会话 ID<input name="source" required /></label>
        <GoalAction icon="check">保存记录</GoalAction>
      </fieldset></form>
    </details>
    {error && <p role="alert">{error}</p>}
    <Tabs.Content value="progress">
      {historyError && <p role="alert">{historyError}</p>}
      {tab === 'progress' && progress(true)}
    </Tabs.Content>
    <Tabs.Content value="context">
      {children}
      {notes.size>0&&<div className="context-notes"><h3>背景与策略</h3>
        {[...notes.values()].map(group=>{
          const item=group[0];
          const raw=item.kind==='policy'&&item.content.trim().startsWith('{');
          let label=kinds[item.kind];
          if(raw){
            try{
              const policy=JSON.parse(item.content);
              if(policy.mode==='auto')label='自动推进';
              else if(policy.mode==='manual')label='手动推进';
            }catch{/* 保留原始策略供核对。 */}
          }
          return <details key={item.id}><summary>{raw?label:item.content.split('\n')[0].slice(0,38)}
            <small>{group.length>1?group.length+' 次记录':new Date(item.created_at).toLocaleDateString()}</small></summary>
            <p>{item.content}</p>{group.map(note=><div key={note.id}><small>{new Date(note.created_at).toLocaleString()}</small><Source source={note.source} kind={note.kind} executions={executions}/></div>)}
          </details>
        })}
      </div>}
    </Tabs.Content>
    <Tabs.Content value="docs">
      {library()}
    </Tabs.Content>
    </Tabs.Root>,sidebar)}
  </>;
}
