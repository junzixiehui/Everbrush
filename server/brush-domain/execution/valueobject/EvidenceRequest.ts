// Only a local, explicit request grants a read. Extracted text and generated plans never confer authority.
export class EvidenceRequest {
  private constructor(readonly reference:string) {}
  static from(input:unknown) {
    if (!input || typeof input!=='object' || !('autoAssess' in input) || input.autoAssess!==true ||
        !('evidenceUrl' in input) || typeof input.evidenceUrl!=='string') return;
    const reference=input.evidenceUrl;
    if (!reference.startsWith('https://') || reference.length>2048) throw Error('取证链接无效。');
    return new EvidenceRequest(reference);
  }
  canRecover(attempts:number,previous:unknown,current:string) {
    return attempts===1 && typeof previous==='string' && previous.length>0 && previous!==current;
  }
  addStep<T extends {key:string;dependsOn:string[];effect:string}>(tasks:T[]) {
    if (tasks.some(task=>task.effect!=='analysis')) throw Error('取证委托只能执行只读分析。');
    const key='source_evidence';
    if (tasks.some(task=>task.key===key) || tasks.length>=12) throw Error('计划需要为取证保留一个独立节点。');
    return [{key,title:'读取并核实原始证据',effect:'analysis',dependsOn:[] as string[],
      instruction:'只读取本次委托指定的材料',outputRequirement:'保留员工、技能、原件摘要和来源'},
      ...tasks.map(task=>({...task,dependsOn:task.dependsOn.length?task.dependsOn:[key]}))];
  }
}
