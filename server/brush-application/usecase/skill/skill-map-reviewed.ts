import { skillDomains, skillStages, type SkillDomain, type SkillStage } from '../../../../shared/skill-map';

// Each row lists skills that share a primary stage in the named domain.
// Names were checked against their discovered descriptions and installation variants.
const groups: Partial<Record<SkillDomain, Partial<Record<SkillStage, string>>>> = {
};

const secondaryStages: Partial<Record<string, SkillStage[]>> = {
};

export const reviewedSkills = new Map<string, { domain: SkillDomain; stages: SkillStage[] }>();
for (const domain of skillDomains) {
  for (const stage of skillStages) {
    for (const name of groups[domain]?.[stage]?.split(' ') ?? []) {
      if (reviewedSkills.has(name)) throw new Error('技能归类存在重复定义：' + name);
      reviewedSkills.set(name, { domain, stages: [stage, ...(secondaryStages[name] ?? [])] });
    }
  }
}
