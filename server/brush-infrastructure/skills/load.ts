import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export function loadBuiltinSkill(name:'goal-assessment'|'goal-planning'|'stage-planning'|'discover-work') {
  const content=readFileSync(new URL('./'+name+'/SKILL.md',import.meta.url),'utf8');
  const version=content.match(/^version: (\d+\.\d+\.\d+)$/m)?.[1];
  if (!version || !content.includes('\nname: '+name+'\n')) throw new Error('内置技能名称或版本无效');
  return {content,skill:{name,version,sha256:createHash('sha256').update(content).digest('hex')}};
}
