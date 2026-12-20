export const destinations=['issue','work','goal','requirement','knowledge','followup','notice'] as const;
export type Matter = {
  title:string; route:string; outcome:string; reason:string; quote:string; question:string;
  completionCriteria:string[]; existingWorkId:string; issueKind?:string; projectId:string;
};
const compact=(text:string)=>text.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();

// Material may support a decision, but cannot grant authority for another operation.
export class SignalMatters {
  constructor(readonly items:readonly Matter[],body:string,known:Set<string>,projects:Set<string>) {
    if (!items.length || items.length>12) throw Error('每次研判需给出 1 至 12 个独立事项。');
    const titles=new Set<string>();
    const source=compact(body);
    for (const item of items) {
      const key=compact(item.title);
      if (!key || titles.has(key)) throw Error('事项缺少标题或重复。');
      titles.add(key);
      if (!destinations.some(route=>route===item.route)) throw Error('未登记的路由。');
      if (!compact(item.quote) || !source.includes(compact(item.quote))) throw Error('事项依据与原文不符。');
      if (item.projectId && !projects.has(item.projectId)) throw Error('项目超出候选范围。');
      if (item.outcome==='link' && !known.has(item.existingWorkId)) throw Error('关联工作不在候选范围内。');
      if ((item.route==='issue')!==!!item.issueKind) throw Error('问题分类与路由不一致。');
      if (item.outcome==='create' && !['issue','work'].includes(item.route))
        throw Error('该事项需要先确认，不能自动派工。');
      if (item.outcome==='clarify' && !item.question.trim()) throw Error('待确认事项缺少问题。');
    }
  }
}
