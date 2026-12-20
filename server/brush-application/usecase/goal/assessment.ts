import type { DatabaseSync } from 'node:sqlite';
import { findSource } from '../../../brush-engine/common/connector/index';
import { assessGoal, assessWithContext, refreshContext } from '../../../brush-engine/business/goal/assessment';
import { GoalError } from '../../../brush-engine/business/goal/legacy';

export function assess(database:DatabaseSync, input:Record<string,unknown>) {
  if (input.action === 'assess') {
    if (input.refreshContext===true) return refreshContext(database,input);
    if (input.sources===undefined) return assessGoal(database,input);
    if (input.originalOnly===true || !Array.isArray(input.sources)) throw new GoalError('请核对研判范围和材料来源。');
  } else if (input.action !== 'acquire-context') throw new GoalError('不支持的研判操作。');
  const ids = Array.isArray(input.sources) ? [...new Set(input.sources)] : [input.source];
  if (!ids.length) throw new GoalError('请选择已接入的材料来源。');
  const sources = ids.map(id=>{
    const source=findSource(id);
    if (!source) throw new GoalError('请选择已接入的材料来源。');
    return source;
  });
  return assessWithContext(database,input,sources.length===1?sources[0]:sources);
}
