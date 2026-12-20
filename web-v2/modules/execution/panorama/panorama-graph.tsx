import type { PanoramaEdge, PanoramaNode } from '../../../components/data-display/panorama/Panorama';
import type { ExecutionView } from '../../../../shared/execution';
import { executionLabels, nodeFacts } from './panorama-presentation';

export function panoramaGraph(view: ExecutionView) {
  const nodes: PanoramaNode[] = [];
  const edges: PanoramaEdge[] = [];
  const completed = new Set<string>();
  function add(id: string) {
    const facts = nodeFacts(view, id);
    if (['succeeded', 'completed', 'recorded'].includes(facts.status)) completed.add(id);
    nodes.push({ ...facts, id, statusLabel: executionLabels[facts.status] ?? facts.status });
  }
  function connect(from: string, to: string) {
    edges.push({ from, to, appearance: completed.has(from) ? 'complete' : 'pending' });
  }
  if (view.handover) {
    const { steps } = view.handover;
    steps.forEach((step, index) => {
      add(step.key);
      if (index) connect(steps[index - 1].key, step.key);
    });
    return { nodes, edges };
  }
  add('signal');
  const assessment = view.jobs.find(job => job.kind === 'assessment');
  if (!assessment) return { nodes, edges };
  add(assessment.id);
  connect('signal', assessment.id);
  if (!view.work) return { nodes, edges };
  add('work');
  connect(assessment.id, 'work');
  const planning = view.jobs.find(job => job.kind === 'planning');
  if (planning) {
    add(planning.id);
    connect('work', planning.id);
  }
  const tasks = view.jobs.filter(job => job.kind === 'task');
  const taskIds = new Map(tasks.map(task => [task.task_key, task.id]));
  const prerequisites = new Set<string>();
  for (const job of tasks) add(job.id);
  for (const job of tasks) {
    const { dependsOn }: { dependsOn: string[] } = JSON.parse(job.request_json);
    if (!dependsOn.length && planning) connect(planning.id, job.id);
    for (const key of dependsOn) {
      const dependency = taskIds.get(key);
      if (dependency) {
        prerequisites.add(dependency);
        connect(dependency, job.id);
      }
    }
  }
  if (tasks.length) {
    add('review');
    for (const job of tasks) if (!prerequisites.has(job.id)) connect(job.id, 'review');
  }
  return { nodes, edges };
}
