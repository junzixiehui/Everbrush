import { boundSkill } from '../skill/index';
import type { DatabaseSync } from 'node:sqlite';

import {candidates,workloadOf} from '../../../brush-infrastructure/outadaptor/repository/employee-match';
import {validMatch,eligible,responsibilityMatch,bySuitability,type Match} from '../../../brush-domain/employee/service/Matching';
export type {Match};

export function matchEmployees(db:DatabaseSync, criteria:Match) {
  if (!validMatch(criteria)) return [];
  const pool=candidates(db,criteria.projectId,criteria.requiredSkills);
  if (!pool) return [];
  return pool.employees.flatMap(({workflow_version_ids,id,name,responsibility})=>
    eligible(String(id),JSON.parse(String(workflow_version_ids)),pool.project,criteria)?[{id,name,responsibility}]:[]);
}

export function recommendEmployees(db:DatabaseSync, criteria: Match, objective:string) {
  const overlapFor=responsibilityMatch(objective);
  const active=workloadOf(db);
  return matchEmployees(db,criteria).flatMap(employee=>{
    const id=String(employee.id);
    const duties=String(employee.responsibility).toLowerCase();
    const overlap=overlapFor(duties);
    const workload=active(id);
    try {
      const skills=(criteria.requiredSkills??[]).map(skill=>boundSkill(db,id,skill));
      return [{employee,skills,overlap,workload}];
    } catch(error) {
      if (criteria.requested || (error as {code?:string}).code?.includes('SQLITE')) throw error;
      return [];
    }
  }).sort(bySuitability);
}
