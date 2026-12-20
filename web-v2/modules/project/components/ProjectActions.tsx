import type { WorkspaceProject } from '../../../../shared/overview';
import { projectActions } from '../../../../shared/project-actions';
import { InfoDialog, runUrl } from '../../work-item/parts';

export function ProjectActions({ project }: { project: WorkspaceProject }) {
  const checkpoints=project.checkpoints ?? [];
  return <section className="material-preview-body"><div className="project-action-tags" role="group" aria-label={project.name + '常用操作'}>
    {projectActions.map(action => {
      return <span key={action.id} className="project-action-unavailable" role="button" aria-disabled="true">{action.label}</span>;
    })}
  </div>
  {!!project.workReports?.length && <details>
    <summary>历史分析记录（{project.workReports.length}）</summary>
    {project.workReports.map(report=><p key={report.id}><a href={runUrl(report.id)}>
      {new Date(report.occurred_at).toLocaleString()} · {report.status==='completed'?'已完成':report.status==='failed'?'失败':report.status}
    </a></p>)}
  </details>}
  {checkpoints.map(item=><article key={item.id}>
    <h3>{item.title}</h3>
    <p>{item.requirement}</p>
    <p>{item.owner || '负责人待确认'} · {item.requiredBy ? new Date(item.requiredBy).toLocaleDateString() : '日期待确认'}</p>
    {item.dependencies.map(edge=><p key={edge.predecessorId}>前置条件 · {checkpoints.find(m=>m.id===edge.predecessorId)?.title} · {edge.condition}</p>)}
    {item.workId && <a href={'/spaces?project='+encodeURIComponent(project.id)+'&work='+encodeURIComponent(item.workId)}>查看关联工作</a>}
    {item.goalId && <a href={'/goals#/goals?id='+encodeURIComponent(item.goalId)}>查看关联目标</a>}
  </article>)}</section>;
}
