export const goalContextKinds = {
  project: '项目', issueTracker: '需求管理平台', group: '群聊', branch: '仓库分支', document: '文档',
};

export type GoalContextKind = keyof typeof goalContextKinds;
export type GoalContextReference = { kind: GoalContextKind; reference: string; label: string | null; project_name: string | null };
