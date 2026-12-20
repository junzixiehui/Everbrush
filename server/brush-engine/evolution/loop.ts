import type {DatabaseSync} from 'node:sqlite';
import {actionQuery} from '../../brush-infrastructure/outadaptor/repository/evolution';

import type { V2Storage } from '../../brush-infrastructure/persistence/sqlite/storage';
import { dispatchIssue, linkedWork } from './dispatch';
import { employeeHealth, inspectContracts, issueList, observe } from './inspection';

// Local replay checks reproducibility only, not long-term business impact.
export const replayWindow = 60_000;
type Row = Record<string, unknown>;
export function nextStep(history: Row[], lastSeen:number, now:number) {
  const latest=history[0];
  if(!latest) return 'idle';
  if(latest.executionStatus==='failed') return 'improving';
  if(latest.executionStatus!=='completed') return 'idle';
  if(latest.phase==='implement') return 'verify';
  if(latest.phase!=='verify') return 'idle';
  const implementation=history.find(row=>row.phase==='implement');
  if(!implementation || latest.baseline!==implementation.workId || lastSeen>Number(implementation.createdAt)) return 'improving';
  const passed=(row:Row)=>{
    const result=JSON.parse(String(row.result||'{}'));
    return Number(row.successfulCommands)>0 && result.verification==='pass' && Array.isArray(result.checks) &&
      result.checks.some((check:unknown)=>typeof check==='string' && check.trim()) && result.evidenceIds?.includes('delegation-input');
  };
  if(!passed(latest)) {
    if(!latest.supplement && !latest.repeat && JSON.parse(String(latest.result||'{}')).verification==='insufficient') return 'supplement';
    const failed=JSON.parse(String(latest.result||'{}')).verification==='fail';
    return failed && !implementation.repairOf && implementation.workStatus==='completed' &&
      Number(latest.successfulCommands)>0 ? 'repair' : 'improving';
  }
  if(!latest.repeat) return now-Number(latest.finishedAt)>=replayWindow?'repeat':'monitoring';
  const first=history[1];
  if(!first || first.phase!=='verify' || first.baseline!==latest.baseline || first.repeat ||
      first.runId===latest.runId || !passed(first) || Number(latest.createdAt)-Number(first.finishedAt)<replayWindow) return 'improving';
  return [implementation,first,latest].every(row=>row.workStatus==='completed')?'resolved':'monitoring';
}

export function advanceEvolution(db:DatabaseSync,storage:V2Storage,root:string) {
  for(const issue of issueList(storage)) {
    if(issue.project_id!=='ai-work-os') continue;
    const id=String(issue.id);
    const decision=storage.withDatabase(db=>db.prepare(actionQuery+" AND subject_id=? AND type='decision' ORDER BY occurred_at DESC,correlation_id DESC LIMIT 1").get(id));
    if(decision && JSON.parse(String(decision.input_json)).direction==='defer' && Number(issue.last_seen)<=Number(decision.created_at)
      && !linkedWork(db,id).some(work=>work.phase==='implement'&&Number(work.createdAt)>Number(decision.created_at))) continue;
    const set=(status:string)=>storage.withDatabase(v2=>v2.prepare(
      'UPDATE biz_evolution_issue SET status=?,resolved_at=? WHERE id=? AND status=? AND status<>?')
      .run(status,status==='resolved'?Date.now():null,id,issue.status,status));
    try {
      const history=linkedWork(db,id);
      if(issue.status==='recurred' || (issue.status==='pending' && issue.category==='employee-health')) {
        if(!history.length || Number(history[0].createdAt)<Number(issue.last_seen)) dispatchIssue(db,storage,root,id,'analyze','');
        continue;
      }
      if(!['improving','verifying','monitoring'].includes(String(issue.status))) continue;
      const step=nextStep(history,Number(issue.last_seen),Date.now());
      if(step==='resolved'){
        const work=history.find(row=>row.phase==='implement');
        if(!work)continue;
        db.prepare('UPDATE biz_improvement_proposal SET evaluation_ref=? WHERE issue_id=? AND work_item_id=?')
          .run(String(history[0].runId),id,work.workId!);
        const releases=db.prepare(`SELECT r.status FROM biz_capability_release r JOIN biz_improvement_proposal p ON p.id=r.proposal_id
          WHERE p.issue_id=? AND p.work_item_id=?`).all(id,work.workId!);
        if(releases.some(r=>r.status==='rolled_back')){set('improving');continue;}
        if(!releases.length||releases.some(r=>r.status!=='verified')){set('monitoring');continue;}
      }
      if(step==='repair') {
        if(issue.status!=='improving') {set('improving');continue;}
        const implementation=history.find(row=>row.phase==='implement')!;
        dispatchIssue(db,storage,root,id,'implement',String(implementation.purpose),String(history[0].workId));
      } else if(step==='verify' || step==='repeat' || step==='supplement') {
        if(step==='supplement' && issue.status==='monitoring') {set('improving');continue;}
        if(step==='repeat' && issue.status!=='monitoring') {set('monitoring');continue;}
        dispatchIssue(db,storage,root,id,'verify','');
        set('verifying');
      } else if(step!=='idle') set(step);
    } catch(error) {console.error('evolution.advance',id,(error as Error).message);}
  }
}

export function inspectEvolution(db:DatabaseSync,storage:V2Storage,root:string) {
  inspectContracts(storage);
  for(const person of employeeHealth(db,storage,root).people) {
    if(!person.enabled) continue;
    const issues=[...person.issues];
    if(!person.workflows && !person.usable) issues.push('工作流和可用技能均为空');
    if(!issues.length) continue;
    storage.withDatabase(v2=>observe(v2,{project:'ai-work-os',subject:person.id,category:'employee-health',
      title:String(person.name)+'体检异常 · '+issues.join('，'),owner:'self-evolution',
      evidence:{issues},source:'health/'+Math.floor(Date.now()/86400000)+'/'+JSON.stringify(issues),
      criteria:'核对员工是否需要该能力、绑定是否可用，并以真实场景重放。'}));
  }
}
