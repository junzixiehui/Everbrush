import { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Link } from 'react-router';
import type { RequirementDetail } from '../../../shared/requirements';
import { Panorama, type PanoramaNode, type PanoramaGraph } from '../../components/data-display/panorama/Panorama';
import { Icon } from '../../components/icons/Icon';
import { executionLabels } from '../execution/panorama/panorama-presentation';
import { requirementStages } from './RequirementWorkspace';
import '../goal/panorama.css';

function progress(requirement: RequirementDetail) {
  const source = requirement.issueTracker;
  const acceptance = requirement.acceptance;
  const timeline = requirementStages(requirement);
  const nodes: PanoramaNode[] = [{
    id: 'requirement', kind: '需求', title: requirement.title, summary: requirement.scope,
    status: 'recorded', statusLabel: source?.state || (requirement.archived ? '已归档' : '已记录'),
    next: '核对需求范围、关联目标和工作进度。',
  }];
  let current = 'requirement';
  timeline?.stages.forEach(({name, caption}, index) => {
    const active = index === timeline.current;
    const id = 'stage-' + index;
    if (active) current = id;
    nodes.push({ id, kind: '推进阶段', title: name,
      status: active ? 'recorded' : 'planned',
      statusLabel: active ? source!.state : timeline.current < 0 ? '待核对' : index < timeline.current ? '之前阶段' : '后续阶段',
      summary: caption, next: active ? '核对排期和实际交付记录。' : undefined });
  });
  nodes.push({ id: 'acceptance', kind: '验收', title: '整体验收',
    status: acceptance?.verdict ?? 'pending', owner: acceptance?.actor,
    statusLabel: acceptance ? acceptance.verdict === 'accepted' ? '验收通过' : '验收退回' : '暂无结论',
    summary: acceptance?.evidence,
    next: requirement.archived ? '需求已归档，仅供查阅。' :
      !acceptance && !requirement.goals.some(goal => goal.status === 'confirmed') ? '先在需求详情关联并确认需求目标。' :
      !acceptance ? '对照需求目标与交付证据，在需求详情中验收。' :
      acceptance.verdict === 'returned' ? '按退回意见补齐交付。' : '查看验收依据。',
  });
  if (acceptance) current = 'acceptance';
  const graph: PanoramaGraph = { nodes, edges: nodes.slice(1).map((node, i) => ({ from: nodes[i].id, to: node.id })) };
  return { graph, current };
}

function Records({ requirement }: { requirement: RequirementDetail }) {
  return <>
    {requirement.goals.map(goal => <section key={goal.id}><h3>
      <Link to={'/goals?' + new URLSearchParams({ goal: goal.id })}>{goal.title} ↗</Link></h3>
      <p>需求目标 · {goal.status === 'confirmed' ? '已确认' : '草稿'}</p><p>{goal.objective}</p></section>)}
    {requirement.work.map(work => <section key={work.id}>
      <Link to={work.href}>{work.title} · {executionLabels[work.status] ?? work.status} ↗</Link>
      {work.handover?.steps.map(step => <details key={step.key}>
        <summary>{step.title} · {executionLabels[step.status] ?? step.status}</summary>
        <p>{step.summary}</p><p>{step.next}</p><p>{step.sources.join('、')}</p>
      </details>)}
    </section>)}
  </>;
}

export function RequirementPanorama({ requirement, refresh, readError }: {
  requirement: RequirementDetail; refresh: () => void; readError: string;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    function closeDrawer(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Element)) return;
      const close = event.target.closest('.panorama-drawer')?.querySelector<HTMLButtonElement>('header button');
      if (!close) return;
      event.preventDefault();
      event.stopPropagation();
      close.click();
    }
    window.addEventListener('keydown', closeDrawer, true);
    return () => window.removeEventListener('keydown', closeDrawer, true);
  }, [open]);
  const { graph, current } = useMemo(() => progress(requirement), [requirement]);
  const source = requirement.issueTracker;
  return <Dialog.Root open={open} onOpenChange={value => { setOpen(value); if (value) refresh(); }}>
    <Dialog.Trigger className="requirement-more" title="推进全景" aria-label="推进全景"><Icon name="flow"/></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay style={{position:'fixed', inset:0, background:'#12132460', zIndex:500}}/>
      <Dialog.Content className="gp-dialog" aria-describedby={undefined}>
        <header><div><Dialog.Title>推进全景</Dialog.Title><p>{requirement.title}</p></div>
          <Dialog.Close title="关闭推进全景" aria-label="关闭推进全景"><Icon name="close"/></Dialog.Close></header>
        {readError && <div role="alert">刷新失败，当前显示上次读取的需求。{readError} <button onClick={refresh}>重试</button></div>}
        <div className="gp-content" data-detail-scroll>
          <Panorama graph={graph} currentIds={[current]} canvasLabel="需求推进关系图" onRefresh={refresh}
            renderDetails={() => <Records requirement={requirement}/>}
            drawer={{ label: '查看需求记录', render: node => <article style={{padding:20,overflow:'auto',overflowWrap:'anywhere'}}>
              <p>{node.statusLabel} · {node.summary || requirement.title}</p>
              {source && <p>最近同步 {new Date(source.lastReadAt).toLocaleString('zh-CN')} · {source.state}</p>}
              {source?.schedule?.items?.map(item => <p key={item.id}>{item.title} · {item.assigned}
                {item.start && ' · ' + new Date(item.start).toLocaleDateString('zh-CN')}
                {item.end && ' 至 ' + new Date(item.end).toLocaleDateString('zh-CN')}</p>)}
              {node.id === 'acceptance' && requirement.acceptance && <section>
                <h3>验收时的目标和事项</h3>
                <p>{requirement.acceptance.actor} · {new Date(requirement.acceptance.recordedAt).toLocaleString('zh-CN')}</p>
                {requirement.acceptance.goals.map(goal => <p key={goal.id}>{goal.title} · 版本 {goal.version}</p>)}
                {requirement.acceptance.work.map(item => <p key={item.id}>{item.title} · 修订 {item.revision}</p>)}
              </section>}
              <Records requirement={requirement}/>
            </article> }}/>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
