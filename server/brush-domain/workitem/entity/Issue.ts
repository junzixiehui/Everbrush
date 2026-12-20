// 问题沿用工作项身份。分类只决定处理职责，不能扩大授权。
export const issueKinds=['咨询','客诉','告警','故障'] as const;
export type IssueKind=typeof issueKinds[number];

export function issueKind(text:string,decision:unknown):IssueKind|undefined {
  const tag=text.trimStart().match(/^【(咨询|客诉|告警|故障)(?:排查|处理|答疑)?】/)?.[1];
  return issueKinds.find(kind=>kind===(tag??decision));
}

export class Issue {
  constructor(readonly inputId:string,readonly kind:IssueKind) {}
  get criteria() {
    switch(this.kind) {
      case '咨询':return ['给出可核实的答复、依据和适用范围'];
      case '客诉':return ['说明排查证据、影响范围和处理建议，提供答复草稿，未核实的事实单独列明'];
      default:return ['说明影响、定位依据和恢复验证结果，缺少恢复证据时标明未验证'];
    }
  }
  // 只追踪工作交付。验收报告不会产生客户反馈或系统恢复的事实。
  transition(type:string) {
    switch(type) {
      case 'work.admitted':return 'issue.admitted';
      case 'delivery.returned':return 'issue.reopened';
      case 'delivery.pending':return 'issue.review_requested';
      case 'delivery.accepted':return 'issue.delivery_accepted';
    }
  }
}
