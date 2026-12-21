import { Link } from 'react-router';
import { useMemo, type ReactNode, type RefObject } from 'react';
import { Panorama, type PanoramaHandle } from '../../components/data-display/panorama/Panorama';
import type { ExecutionView } from '../../../shared/execution';
import { panoramaGraph, ExecutionAction, RecoveryHistory, PanoramaNodeDetails } from '../../modules/execution';
import { DeliveryHistory } from '../../modules/artifact';
import { IssueDelivery } from '../issues/IssueDelivery';

const routeNames:Record<string,string>={issue:'问题处理',work:'通用工作',goal:'目标',requirement:'需求',knowledge:'知识',notice:'同步',followup:'跟进'};
const disposition:Record<string,string>={create:'已受理',clarify:'待确认',ignore:'已记录',link:'已关联'};

function RoutingDetails({result,id}:{result:string;id:string}) {
  const {source,items}=JSON.parse(result);
  if (!source || !Array.isArray(items)) return null;
  return <section className="review-report" aria-label="事项去向">
    {source.reference && <p>{source.employee} · {source.skill} · <a href={source.reference} target="_blank" rel="noreferrer">查看原文</a></p>}
    {items.map((item:{title:string;route:string;outcome:string;reason:string;quote:string;inputId?:string})=><details key={item.title}>
      <summary>{item.title} · {routeNames[item.route]} · {disposition[item.outcome]}</summary>
      <p>{item.reason}</p><blockquote>{item.quote}</blockquote>
      {item.inputId && item.inputId!==id && <Link to={'/panorama?input='+encodeURIComponent(item.inputId)}>查看该事项</Link>}
    </details>)}
  </section>;
}

export function ExecutionPanoramaContent({ view, refresh, step, panorama, signalDetails, locateInCanvas }: {
  locateInCanvas?: boolean;
  view: ExecutionView; refresh: () => void; step?: string | null; panorama?: RefObject<PanoramaHandle | null>;
  signalDetails?: ReactNode;
}) {
  const graph = useMemo(() => panoramaGraph(view), [view]);
  const history = view?.handover;
  const shownVersion = view?.work && ['completed', 'awaiting_acceptance'].includes(view.work.status)
    ? view.work.delivery?.version : undefined;
  const previousDeliveries = view?.deliveries?.filter(item => item.version !== shownVersion) ?? [];
  const assessed=view.jobs.find(job=>job.kind==='assessment');
  const focus = step==='assessment'?assessed?.id:graph.nodes.find(node=>node.id===step)?.id;
  const current = history?.steps.find(step => step.status === 'checking')?.key ?? view?.jobs.find(job => ['running','unknown','failed','waiting','blocked'].includes(job.status))?.id
    ?? (view?.work && ['awaiting_acceptance','completed'].includes(view.work.status) ? 'review' : view?.jobs.find(job => job.status === 'queued')?.id ?? (assessed?.result_json && JSON.parse(assessed.result_json).items ? assessed.id : 'signal'));
  return <>
      <Panorama key={JSON.stringify([view.input.id, focus])} ref={panorama} graph={graph} currentIds={[current]} initialId={focus}
        canvasLabel="真实执行画布" onRefresh={refresh} locateInCanvas={locateInCanvas}
        renderDetails={facts => {
          const selected = facts.id;
          const job = view.jobs.find(job => job.id === selected);
          return <>
            {job?.kind==='assessment' && job.result_json && <RoutingDetails result={job.result_json} id={view.input.id} />}
            {selected === 'signal' && signalDetails}
            {selected === 'review' && !history && <IssueDelivery view={view}>
              {view.work?.status === 'awaiting_acceptance' && <ExecutionAction key={view.work.revision}
                work={view.work} refresh={refresh} />}
            </IssueDelivery>}
            {job && ['waiting','failed','unknown'].includes(job.status) &&
              <section className="panorama-human-action">
                {job.reason && job.reason !== facts.summary && <p>{job.reason}</p>}
                <ExecutionAction key={selected + ':' + job.revision} job={job} refresh={refresh} />
              </section>}
            {history && <><h3 className="panorama-models-heading">证据来源</h3>
              {history.steps.find(step => step.key === selected)?.sources.map(source =>
                <p className="handover-source" key={source}>{source}</p>)}</>}
          </>;
        }}
        drawer={{
          label: history ? '查看证据来源' : '查看步骤详情',
          available: node => !!history || node.id !== 'review',
          render: node => <PanoramaNodeDetails view={view} selected={node.id} />,
        }}
        detailFooter={history ? <div className="panorama-owner-key"><h3>接管分工</h3><p>需求推进员工负责研发、测试、发布准备和验收，可按需协作。生产由人发布。</p></div> : undefined}
      />
      <RecoveryHistory events={view.events} />
      {previousDeliveries.length > 0 && <details className="issue-delivery">
        <summary>历史交付（{previousDeliveries.length}）</summary>
        <DeliveryHistory deliveries={previousDeliveries} />
      </details>}
  </>;
}
