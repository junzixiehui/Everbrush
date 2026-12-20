import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { GoalAction } from './GoalAction';
import { Icon } from '../../components/icons/Icon';
import { FieldSelect } from '../../components/ui/FieldSelect';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { conditionProgress, currentEvidence, goalReadOnly, localDate, statuses, verdictLabels, type Candidate, type Condition, type Evidence, type GoalDetail, type RunCommand, type Work } from './types';

type GoalCommands = { detail: GoalDetail; run: RunCommand; busy: boolean };
type ConditionCommands = GoalCommands & { conditionId: string };

export function GoalConditions({ detail, work, run, busy, configured }: GoalCommands & { work: Work[]; configured?: boolean }) {
  const [editing, setEditing] = useState<Condition | 'new'>();
  const editable = !configured && !goalReadOnly(detail.goal);
  const current = editing === 'new' ? undefined : editing;
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void run('condition', { criterionId: current?.id, requirement: fields.get('requirement'), verification: fields.get('verification'),
      required: fields.get('required') === 'on' }).then(success => { if (success) setEditing(undefined); });
  }
  const form = <form className="goal-edit" key={current?.id ?? 'new'} onSubmit={save}>
    <label>完成条件<input autoFocus name="requirement" required maxLength={500} defaultValue={current?.requirement} /></label>
    <label>如何验证<input name="verification" required maxLength={500} defaultValue={current?.verification} /></label>
    <label className="goal-checkbox"><input type="checkbox" name="required" defaultChecked={current?.required !== 0} />必需</label>
    <GoalAction icon="check" disabled={busy}>保存条件</GoalAction><GoalAction icon="close" type="button" onClick={() => setEditing(undefined)}>取消</GoalAction>
  </form>;
  return <section id="goal-conditions" tabIndex={-1} className="goal-panel goal-results">
    <div className="goal-conditions-header"><h3>完成条件 <small>{detail.conditions.length}</small></h3>
      {editable && <GoalAction icon="plus" type="button" disabled={busy || Boolean(editing)} onClick={() => setEditing('new')}>新增完成条件</GoalAction>}
    </div>
    {editable && editing === 'new' && form}
    {detail.conditions.map(condition => {
      const evidence = currentEvidence(detail, condition.id);
      const verified = evidence.some(item => item.verdict === 'supports') && !evidence.some(item => item.verdict === 'contradicts');
      return <section className="goal-condition" key={condition.id}>
        <div className="goal-condition-heading"><div><h4>{condition.requirement}</h4><p>{condition.verification}</p></div>
          <span className="goal-badge">{condition.required ? '必需' : '可选'} · {verified ? '已验证' : '待验证'}</span>
          {editable && <GoalAction icon="settings" type="button" onClick={() => setEditing(condition)}>编辑</GoalAction>}</div>
        {editable && current?.id === condition.id && form}
        <GoalWork conditionId={condition.id} detail={detail} work={work} run={run} busy={busy} />
        <GoalEvidence conditionId={condition.id} detail={detail} run={run} busy={busy} />
      </section>;
    })}
  </section>;
}

function GoalWork({ detail, work, run, busy, conditionId }: ConditionCommands & { work: Work[] }) {
  const [adding, setAdding] = useState(false);
  const links = detail.links.filter(link => link.criterion_id === conditionId);
  const available = work.filter(item => !links.some(link => link.work_id === item.id));
  return <div className="goal-condition-content"><h5>关联事项</h5>
    {links.map(link => <div className="goal-related-row" key={link.work_id}><span>
      {link.case_id ? <Link to={'/runs?' + new URLSearchParams({ case: link.case_id })}>{link.title}</Link> : link.title}
      <small>{link.project_name} · {workStatuses[link.status] || statuses[link.status] || link.status}</small></span></div>)}
    {!goalReadOnly(detail.goal) && (adding ? <form className="goal-edit" onSubmit={event => {
      event.preventDefault();
      void run('link', { criterionId: conditionId, workId: new FormData(event.currentTarget).get('workId') })
        .then(success => { if (success) setAdding(false); });
    }}><FieldSelect label="事项" name="workId" required placeholder="选择事项"
      options={available.map(item => ({ value: item.id, label: item.title, detail: item.project_name }))} />
      <GoalAction icon="check" disabled={busy}>关联事项</GoalAction><GoalAction icon="close" type="button" onClick={() => setAdding(false)}>取消</GoalAction></form>
      : available.length > 0 && <GoalAction icon="plus" type="button" onClick={() => setAdding(true)}>关联事项</GoalAction>)}
  </div>;
}

const workStatuses: Record<string, string> = { pending: '待执行', active: '进行中', completed: '已完成' };
function CopyOutput({body}:{body:string}) {
  const [label,setLabel]=useState('复制产出文档');
  return <><button className="output-copy" title={label} aria-label={label}
    onClick={async()=>{
      try { await navigator.clipboard.writeText(body); setLabel('已复制'); }
      catch { setLabel('复制失败，请选择正文复制'); }
      setTimeout(()=>setLabel('复制产出文档'),2200);
    }}><Icon name={label==='已复制'?'check':'copy'}/></button>{label.startsWith('复制失败')&&<p role="alert">{label}</p>}</>;
}

function OutputDocument({goalId,item,label,expanded=false}:{goalId:string;item:Candidate;label:string;expanded?:boolean}) {
  const [content,setContent]=useState<string>();
  const [failed,setFailed]=useState(false);
  async function load() {
    setFailed(false);
    try {
      const response=await fetch(artifactUrl(goalId,item.artifact_id));
      if(!response.ok) throw Error();
      const artifact=await response.json();
      let body=artifact.content;
      if (typeof body !== 'string' || !body.trim()) throw Error();
      if (body.trimStart().startsWith('{')) {
        const report=JSON.parse(body);
        body=report.recommendation || report.summary;
      }
      if(typeof body!=='string'||!body.trim()) throw Error();
      setContent(body);
    } catch {setFailed(true)}
  }
  return <details className="gp-report" open={expanded} onToggle={e=>{if(e.currentTarget.open && !content) void load()}}>
    <summary>{label}</summary>
    {content ? <>
      <CopyOutput body={content}/>
      <MarkdownContent disallowedElements={['img']}>{content}</MarkdownContent>
    </> :
      failed ? <p role="alert">文档读取失败。<button onClick={load}>重试</button> <a href={artifactUrl(goalId,item.artifact_id)} target="_blank" rel="noreferrer">查看原始记录</a></p> : '正在读取…'}
  </details>;
}

export function GoalOutputs({detail}:{detail:GoalDetail}) {
  const approved=detail.history.find(h=>h.verdict==='accepted' && h.subject_version===detail.goal.version);
  const accepted=new Set(approved ? (JSON.parse(approved.manifest_json) as Snapshot).evidence.map(e=>e.artifact_id) : []);
  const docs=new Map(detail.candidates.map(c=>[c.artifact_id,c]));
  const outputs=(detail.deliveries??[]).flatMap(receipt=>
    [...docs.values()].filter(item=>item.work_id===receipt.work_id).map(item=>({receipt,item})));
  const previous=(detail.previousDeliveries??[]).flatMap(receipt=>
    [...docs.values()].filter(item=>item.work_id===receipt.work_id).map(item=>({receipt,item})));
  const displayed=new Set([...outputs,...previous].map(({item})=>item.artifact_id));
  const reports=[...docs.values()].filter(item=>!displayed.has(item.artifact_id));
  const title=(item:Candidate)=>item.work_title.startsWith(detail.goal.title+' · ')
    ? item.work_title.slice(detail.goal.title.length+3) : item.work_title;
  if(!detail.pendingDocuments?.length&&!docs.size)return null;
  return <section className="goal-outputs"><h3>产出文档</h3>
    {detail.pendingDocuments?.map(doc=><details key={doc.run_id} className="gp-report" open>
      <summary>{[doc.verdict && doc.verdict!=='pass'?'复核未通过':'待你验收',doc.period_key].filter(Boolean).join(' · ')}</summary>
      <CopyOutput body={doc.body}/>
      <MarkdownContent disallowedElements={['img']}>{doc.body}</MarkdownContent>
    </details>)}
    {outputs.map(({receipt,item},index)=><OutputDocument key={item.artifact_id} goalId={detail.goal.id}
      item={item} expanded={!detail.pendingDocuments?.length && index===0} label={[title(item),'已验收',receipt.period_key,localDate(receipt.decided_at)].filter(Boolean).join(' · ')}/>)}
    {previous.length>0 && <details className="gp-report">
      <summary>历史交付（{previous.length}）</summary>
      {previous.map(({receipt,item})=><OutputDocument key={item.artifact_id} goalId={detail.goal.id} item={item}
        label={['计划第 '+receipt.plan_version+' 版',receipt.period_key,localDate(receipt.decided_at)].filter(Boolean).join(' · ')}/>)}
    </details>}
    {reports.length>0 && <details className="gp-report" key={detail.goal.id}>
      <summary>过程报告与凭证（{reports.length}）</summary>
      {reports.map(item=><OutputDocument key={item.artifact_id} goalId={detail.goal.id} item={item}
        label={(accepted.has(item.artifact_id)?'目标验收凭证 · ':'')+title(item)}/>)}
    </details>}
  </section>;
}

type Snapshot = { conditions: Condition[]; evidence: (Evidence & Candidate)[] };
function artifactUrl(goalId: string, artifactId: string) {
  return '/api/goals/' + encodeURIComponent(goalId) + '/artifacts/' + encodeURIComponent(artifactId);
}
function SnapshotContents({ manifest, goalId }: { manifest: string; goalId: string }) {
  const { conditions, evidence } = JSON.parse(manifest) as Snapshot;
  return <ul>{conditions.map(condition => <li key={condition.id}>{condition.requirement}
    <ul>{evidence.filter(item => item.criterion_id === condition.id).map(item => <li key={item.id}>
      {verdictLabels[item.verdict]} · {item.work_title} · {item.explanation}
      <a href={artifactUrl(goalId, item.artifact_id)} target="_blank" rel="noreferrer"> 查看交付原文</a>
      <details><summary>引用版本</summary><code>{item.content_hash}</code></details>
    </li>)}</ul></li>)}</ul>;
}

export function GoalAcceptance({ detail, run, busy }: GoalCommands) {
  const progress = conditionProgress(detail);
  const [rejecting, setRejecting] = useState(false);
  const pending = detail.history.find(item => item.subject_version === detail.goal.version && !item.verdict && item.superseded_at === null);
  const history = detail.history.filter(item => item.verdict);
  const canSubmit = Boolean(progress.total && progress.total === progress.verified);
  const canPrepare = detail.goal.status !== 'completed' && !goalReadOnly(detail.goal);
  return <section id="goal-acceptance" tabIndex={-1} className="goal-panel goal-related"><h3>目标整体验收</h3>
    {pending && <><p>待 {detail.goal.owner} 确认 · 版本 {pending.subject_version}</p><SnapshotContents manifest={pending.manifest_json} goalId={detail.goal.id} />
      <div className="actions"><GoalAction icon="check" disabled={busy} onClick={() => void run('confirm', { snapshotId: pending.id, accepted: true })}>确认整体验收</GoalAction>
        <GoalAction icon="close" disabled={busy} onClick={() => setRejecting(!rejecting)}>退回</GoalAction></div>
      {rejecting && <form className="goal-edit" onSubmit={event => {
        event.preventDefault();
        void run('confirm', { snapshotId: pending.id, accepted: false, reason: new FormData(event.currentTarget).get('reason') })
          .then(success => { if (success) setRejecting(false); });
      }}><label>退回原因<input name="reason" required maxLength={500} /></label><GoalAction icon="check" disabled={busy}>确认退回</GoalAction></form>}</>}
    {canPrepare && !canSubmit && <p className="goal-acceptance-guidance">
      {progress.total ? `还有 ${progress.total - progress.verified} 项必需条件待验证。请在对应条件下补充或更新证据。`
        : '请先添加至少一项必需完成条件，再登记证据。'}
    </p>}
    {canPrepare && <GoalAction icon="send" disabled={busy || !canSubmit}
      onClick={() => void run('submit')}>{pending ? '重新提交验收' : '提交整体验收'}</GoalAction>}
    <details className="goal-acceptance-history"><summary>验收历史{history.length > 0 && `（${history.length}）`}</summary>
      {history.map(item => <details key={item.id}>
        <summary>版本 {item.subject_version} · {item.verdict === 'accepted' ? '已确认' : '已退回'} · {item.decided_by} · {localDate(item.decided_at)}</summary>
        {item.reason && <p>{item.reason}</p>}
        <SnapshotContents manifest={item.manifest_json} goalId={detail.goal.id} />
      </details>)}
    </details>
  </section>;
}

function GoalEvidence({ detail, run, busy, conditionId }: ConditionCommands) {
  const [adding, setAdding] = useState(false);
  const candidates = detail.candidates.filter(item => item.criterion_id === conditionId);
  const evidence = detail.evidence.filter(item => item.criterion_id === conditionId);
  return <div className="goal-condition-content"><h5>证据与核验</h5>
    {evidence.map(item => {
      const source = candidates.find(candidate => candidate.artifact_id === item.artifact_id);
      return <div className="goal-related-row" key={item.id}><span>{item.explanation}
        {source && <a href={artifactUrl(detail.goal.id, item.artifact_id)} target="_blank" rel="noreferrer"> 查看交付原文</a>}</span>
        <span className="goal-badge">{source ? verdictLabels[item.verdict] : '需重新核验'}</span></div>;
    })}
    {!evidence.length && <p className="goal-empty">{candidates.length ? '有可用交付物，请登记能证明此条件的证据。'
      : detail.links.some(link => link.criterion_id === conditionId) ? '关联事项还没有可用于核验的交付物。' : '请先关联事项，再从交付物中选择证据。'}</p>}
    {!goalReadOnly(detail.goal) && (adding ? <form className="goal-edit" onSubmit={event => {
      event.preventDefault();
      void run('evidence', { ...Object.fromEntries(new FormData(event.currentTarget)), criterionId: conditionId })
        .then(success => { if (success) setAdding(false); });
    }}><FieldSelect label="事项证据" name="artifactId" required placeholder="选择证据"
      options={candidates.map(item => ({ value: item.artifact_id, label: item.work_title, detail: item.kind + ' · ' + item.content_hash.slice(0, 8) }))} />
      <FieldSelect label="结论" name="verdict" options={Object.entries(verdictLabels).map(([value, label]) => ({ value, label }))} />
      <label>判断依据<input name="explanation" required maxLength={500} /></label><GoalAction icon="check" disabled={busy}>保存证据</GoalAction>
      <GoalAction icon="close" type="button" onClick={() => setAdding(false)}>取消</GoalAction></form>
      : candidates.length > 0 && <GoalAction icon="plus" type="button" onClick={() => setAdding(true)}>登记证据</GoalAction>)}
  </div>;
}
