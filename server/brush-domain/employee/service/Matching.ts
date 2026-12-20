export interface Match {
  projectId?: string;
  requested?: string;
  requiredSkills?: readonly string[];
  workflow?: string;
  fallbackWorkflow?: string;
}

export function validMatch(criteria:Match) {
  const {projectId,requested,requiredSkills=[],workflow,fallbackWorkflow} = criteria;
  return ![projectId,requested,workflow,fallbackWorkflow,...requiredSkills].some(s=>s!==undefined && !s.trim());
}

export function eligible(id:string,flows:string[],project:{employees:string[];defaultId:string|null}|null,criteria:Match) {
  if (criteria.requested && id!==criteria.requested) return false;
  if (criteria.workflow && !flows.includes(criteria.workflow)) return false;
  if (!project) return true;
  const assigned=criteria.requested??project.defaultId;
  const member=project.employees.includes(id);
  if (assigned!=null) return member && id===assigned;
  const fallback=!!criteria.fallbackWorkflow && flows.includes(criteria.fallbackWorkflow);
  return project.employees.length===0 ? fallback :
    member && (project.employees.length===1 || !criteria.fallbackWorkflow || fallback);
}

export function responsibilityMatch(objective:string) {
  const terms=[...new Set(objective.toLowerCase().match(/[a-z0-9]{2,}|[\p{Script=Han}]{2,}/gu)??[])];
  const fragments=new Set(terms.flatMap(t=>/^[a-z0-9]+$/.test(t)?[t]:Array.from({length:t.length-1},(_,i)=>t.slice(i,i+2))));
  return (duties:string)=>[...fragments].filter(t=>duties.toLowerCase().includes(t));
}

type Candidate={employee:{id:unknown};overlap:string[];workload:number};
export const bySuitability=(a:Candidate,b:Candidate)=>b.overlap.length-a.overlap.length ||
  a.workload-b.workload || String(a.employee.id).localeCompare(String(b.employee.id));
