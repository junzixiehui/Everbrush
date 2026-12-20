import { ObjectId } from '../../components/data-display/ObjectId';
import { FieldSelect } from '../../components/ui/FieldSelect';
import { GoalAction, GoalOutputs } from '../../modules/goal';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { Icon } from '../../components/icons/Icon';
import { goalApi, GoalJournal, GoalContextPanel, GoalLifecycle, goalReadOnly, goalStatus, localDate, statuses, type Goal, type GoalDetail, type GoalIndex, V2Goals } from '../../modules/goal';

function GoalForm({ goal, busy, onSave, onCancel }: {
  goal?: Goal; busy: boolean; onSave: (fields: object) => void; onCancel: () => void;
}) {
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSave(Object.fromEntries(new FormData(event.currentTarget)));
  }
  return <form className="goal-edit" onSubmit={save}>
    <label>目标名称<input autoFocus name="title" required maxLength={60} defaultValue={goal?.title} /></label>
    <label>目标期限<input type="date" name="deadline" defaultValue={goal ? localDate(goal.deadline) : ''} /></label>
    <GoalAction icon="check" disabled={busy}>保存</GoalAction><GoalAction icon="close" type="button" onClick={onCancel}>取消</GoalAction>
  </form>;
}

export function GoalsPage() {
  return <V2Goals execution={(id, configured, reload, sidebar, version) =>
    <ExistingGoalDetail key={id} selected={id} configured={configured} reload={reload} sidebar={sidebar} version={version} />} />;
}

function ExistingGoalDetail({selected, configured, reload, sidebar, version}: {
  selected: string; configured: boolean; reload: () => void; sidebar: HTMLElement|null; version:number;
}) {
  const [params] = useSearchParams();
  const [index, setIndex] = useState<GoalIndex>();
  const [detail, setDetail] = useState<GoalDetail>();
  const [editing, setEditing] = useState<'edit'>();
  const editTrigger = useRef<HTMLButtonElement>(null);
  const [share, setShare] = useState<{ goalId: string; url: string; copied: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const requestedId = params.get('id');
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const [detailError, setDetailError] = useState<{ id: string; message: string }>();
  const legacySection = params.get('tab');
  const current = detail?.goal.id === selected ? detail : undefined;
  const projects=current?.context.filter(item=>item.kind==='project' && item.project_name) ?? [];
  const missing=current?.stageDraft?.items.filter(item=>item.method==='缺少能力') ?? [];
  const lastTurn = current?.operations.find(row => ['goal.plan_message','goal.plan_proposed','goal.plan_failed'].includes(row.action));
  const executionActive = current?.executions.some(item => ['queued', 'running'].includes(item.status)) ||
    !!current?.progression || (lastTurn?.action === 'goal.plan_message' && Date.now()-lastTurn.occurred_at < 120000);
  useEffect(() => {
    if (!current || (!requestedId && !legacySection)) return;
    const frame = requestAnimationFrame(() => {
      if((legacySection==='evidence'||legacySection==='work')&&configured){
        document.querySelector<HTMLButtonElement>('.goal-summary-title .gp-trigger')?.click();
        return;
      }
      const target = legacySection === 'work' ? document.getElementById('goal-conditions')
        : legacySection === 'evidence' ? document.getElementById('goal-acceptance') : detailHeading.current;
      target?.focus({ preventScroll: true });
      if (legacySection === 'work' || legacySection === 'evidence') {
        target?.scrollIntoView({ block: 'start' });
      } else if (matchMedia('(max-width: 780px)').matches) {
        target?.closest('.goal-detail')?.scrollIntoView({ block: 'start' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [configured,current?.goal.id, legacySection, requestedId]);
  useEffect(() => { setEditing(undefined); setError(''); }, [selected]);
  useEffect(() => {
    const controller = new AbortController();
    goalApi.list(controller.signal).then(result => {
      if (!controller.signal.aborted) setIndex(result);
    }).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setDetailError(undefined);
    const timer = executionActive ? window.setInterval(refresh, 5000) : undefined;
    function refresh() {
      goalApi.detail(selected!, controller.signal).then(result => {
        if (!controller.signal.aborted) { setDetail(result); setDetailError(undefined); }
      }).catch(error => {
        if (!controller.signal.aborted) setDetailError({ id: selected!, message: error.message });
      });
    }
    refresh();
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [selected, revision, executionActive]);
  async function run(action: string, input: object = {}) {
    setBusy(true);
    setError('');
    try {
      const { id } = ['accept','return-delivery','retry-execution'].includes(action)
        ? await goalApi.workDecision(action,input).then(()=>({id:selected}))
        : await goalApi.command({ action, id: selected, version: current?.goal.version, ...input });
      if (id === selected) reload();
      if (action === 'create' || action === 'edit') setEditing(undefined);
      setRevision(value => value + 1);
      return true;
    } catch (error) {
      setError((error as Error).message);
      setRevision(value => value + 1);
      return false;
    } finally {
      setBusy(false);
    }
  }
  function cancelEditing() {
    setEditing(undefined);
    requestAnimationFrame(() => editTrigger.current?.focus());
  }
  async function shareGoal() {
    if (!selected) return;
    const url = new URL(location.href);
    url.hash = '/goals?' + new URLSearchParams({ id: selected });
    try {
      await navigator.clipboard.writeText(url.href);
      setShare({ goalId: selected, url: url.href, copied: true });
    } catch {
      setShare({ goalId: selected, url: url.href, copied: false });
    }
  }
  return <>
    {error && <p role="alert">{error} <button className="ui-icon-action" title="刷新数据" aria-label="刷新数据" onClick={() => { setError(''); setRevision(value => value + 1); }}><Icon name="refresh" /></button></p>}
    {!index ? !error && <p role="status">正在读取目标…</p> : <section className="goal-detail">
          {current ? <>
            {!configured && <header><div><h2 ref={detailHeading} tabIndex={-1}>{current.goal.title + ' · ' + statuses[goalStatus(current.goal)]}</h2>
              {!configured && <><p>{current.goal.owner}{current.goal.deadline === null ? '' : ' · 截止 ' + localDate(current.goal.deadline)}</p><ObjectId label="目标 ID" value={current.goal.id} /></>}</div>
              <div className="goal-heading-actions">
                {!goalReadOnly(current.goal) && <GoalAction icon="settings" onClick={event => { editTrigger.current = event.currentTarget; setEditing('edit'); }}>编辑目标</GoalAction>}</div></header>}
            {share?.goalId === current.goal.id &&
              (share.copied ? <p role="status">已复制目标链接。</p> : <label className="goal-share-link">手动复制目标链接
                <input readOnly value={share.url} onFocus={event => event.currentTarget.select()} /></label>)}
            {editing === 'edit' && !goalReadOnly(current.goal) && <GoalForm goal={current.goal} busy={busy} onSave={fields => void run('edit', fields)} onCancel={cancelEditing} />}
            <GoalLifecycle detail={current} run={run} busy={busy} error={error} copy={() => void shareGoal()} />
            <div className="overview-pane">
            {!goalReadOnly(current.goal) && !current.progression && projects.length===0 &&
              <form className="goal-edit" key={selected} onSubmit={event=>{
                event.preventDefault();
                void run('context-add',{kind:'project',reference:new FormData(event.currentTarget).get('reference')});
              }}>
                <p role="status">还没有关联执行项目，无法生成规划。选择负责这项目标的项目，保存后在推进全景中继续。</p>
                <FieldSelect name="reference" label="执行项目" required placeholder="选择项目"
                  options={index.projects.map(item=>({value:item.id,label:item.name}))}/>
                <button disabled={busy || !index.projects.length}>保存关联</button>
              </form>}
            {projects.length>1 && <p role="alert">执行项目不唯一，请在上下文中管理关联，只保留一个执行项目。</p>}
            {missing.length>0 && <section role="status"><strong>部分工作缺少能力</strong>
              {missing.map(item=><p key={item.number}>{item.name} · {item.reason}</p>)}
              <p>{current.progression?'受阻工作和依赖它的步骤正在等待。':'请在推进全景中核对可先启动的工作，或补齐能力后重新拆解。'}</p></section>}
            </div>
            <div className="overview-pane"><GoalOutputs detail={current} /></div>
            <GoalJournal operations={current.operations} history={current.assessment?.history} outlineId={current.outline?.id} key={current.stageDraft?.threadId??(current.outline ? current.outline.id+String(current.outline.confirmed) : current.assessment?.assessmentId+':'+!!current.assessment?.answers)} id={selected} version={version} sidebar={sidebar} references={current.context} candidates={current.candidates} executions={current.executions}>
              <GoalContextPanel goalId={current.goal.id} references={current.context} projects={index.projects} run={run} busy={busy} editable={!goalReadOnly(current.goal)} />
            </GoalJournal>
          </> : detailError?.id === selected && detailError ? <p role="alert">无法读取目标详情。{detailError.message}
            {' '}<GoalAction icon="refresh" onClick={() => setRevision(value => value + 1)}>重试读取</GoalAction></p>
          : <p role="status">正在读取目标详情…</p>}
        </section>}
  </>;
}
