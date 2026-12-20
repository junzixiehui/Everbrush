import { chineseNames } from '../../../../shared/skill-names';
import { maintainerSkills } from '../../../../shared/maintainer-skills';
import { hyperframesSkills, hyperframesSource } from '../../../../shared/hyperframes-skills';
import type { Capability, CapabilityMetadata, WorkflowRole } from '../../../../shared/toolbox';

type CatalogEntry = [roles: WorkflowRole[], sourceLabel: string, ownership: CapabilityMetadata['ownership'], scope: CapabilityMetadata['scope'], priority?: CapabilityMetadata['priority']];

const entries: Record<string, CatalogEntry> = {
};

export function capabilityMetadata(item: Capability): CapabilityMetadata {
  if (item.source === hyperframesSource) {
    return {
      chineseName: hyperframesSkills.find(([id]) => id === item.id)?.[1] ?? 'HyperFrames 视频制作',
      roles: item.id === 'hyperframes-creative' ? ['规划'] : ['执行'],
      sourceLabel: 'HeyGen HyperFrames', ownership: '非自建', scope: '非公司', priority: 'P2',
    };
  }
  const maintained = maintainerSkills.get(item.id);
  const [roles, sourceLabel, ownership, scope, priority = 'P2'] = entries[item.id]
    ?? (maintained ? [[maintained.role], 'GitHub', '非自建', '非公司']
      : item.source ? [['执行'], item.source.startsWith('https://github.com/') ? 'GitHub' : '外部来源', '待确认', '待确认']
      : [['执行'], '待确认', '待确认', '待确认', 'P3']);
  return {
    chineseName: chineseNames[item.id] ?? maintained?.chineseName ?? (/\p{Script=Han}/u.test(item.name) ? item.name : item.category + ' · ' + item.name),
    roles, sourceLabel, ownership, scope, priority,
  };
}
