import type {DatabaseSync} from 'node:sqlite';
import {actionQuery,appendAction} from '../../../brush-infrastructure/outadaptor/repository/evolution';
import {localProfile} from '../../../../shared/navigation.js';


function field(value:unknown,limit=300){
 if(typeof value!=='string'||!value.trim()||value.length>limit)throw Error('请填写完整的版本、范围和凭据引用');
 return value.trim();
}

export function issueChanges(db:DatabaseSync,issueId:string){
 
 const proposals=db.prepare(`SELECT id,title,content,verification,status,work_item_id,target_type,target_id,evaluation_ref
  FROM biz_improvement_proposal WHERE issue_id=? ORDER BY created_at DESC,rowid DESC`).all(issueId);
 const releases=db.prepare(`SELECT r.* FROM biz_capability_release r JOIN biz_improvement_proposal p ON p.id=r.proposal_id
  WHERE p.issue_id=? ORDER BY r.created_at DESC,r.rowid DESC`).all(issueId);
 return {proposals,releases};
}

// Record confirmed facts only. No deployment or rollback is executed by this command.
export function recordChange(db:DatabaseSync,input:Record<string,unknown>){
 const issueId=field(input.issueId),proposalId=field(input.proposalId),id=field(input.requestId);
 if(!/^[0-9a-f-]{36}$/i.test(id)||input.confirmed!==true)throw Error('需要明确确认和有效请求标识');
 const action=field(input.action);
 const encoded=JSON.stringify({...input,actor:localProfile.mis});
 db.exec('BEGIN IMMEDIATE');
 try{
  const previous=db.prepare(actionQuery+' AND correlation_id=?').get(id);
  if(previous){
   if(previous.input_json!==encoded)throw Error('该请求已用于另一项操作');
  }else{
   const issue=db.prepare("SELECT * FROM biz_evolution_issue WHERE id=? AND project_id='ai-work-os'").get(issueId);
   if(!issue)throw Error('该项目仅支持查看');
   const proposal=db.prepare('SELECT * FROM biz_improvement_proposal WHERE id=?').get(proposalId);
   if(!proposal)throw Error('未找到改进建议');
   if(action==='attach'){
    if(['excluded','resolved'].includes(String(issue.status)))throw Error('已关闭的进化项不能追加候选');
    const changed=db.prepare(`UPDATE biz_improvement_proposal SET issue_id=?,project_id=?,status='approved',actor=?,decided_at=?
      WHERE id=? AND issue_id IS NULL AND (project_id IS NULL OR project_id=?) AND status='pending' AND decision_json IS NULL`)
      .run(issueId,issue.project_id!,localProfile.mis,Date.now(),proposalId,issue.project_id!);
    if(!changed.changes)throw Error('候选已处理、保存中或属于其他项目');
   }else{
    if(proposal.issue_id!==issueId||!proposal.work_item_id||!proposal.evaluation_ref)throw Error('请先完成该项改进的独立复验');
    if(action==='approve'){
     if(issue.status!=='monitoring')throw Error('当前不在观察阶段');
     const latest=db.prepare('SELECT id FROM biz_improvement_proposal WHERE issue_id=? AND work_item_id IS NOT NULL ORDER BY created_at DESC,rowid DESC LIMIT 1').get(issueId);
     if(latest?.id!==proposalId)throw Error('请使用最新的实施结果');
     const baseline=field(input.previousVersion),version=field(input.version),scope=field(input.scope);
     if(db.prepare("SELECT 1 FROM biz_capability_release WHERE proposal_id=? AND scope=?").get(proposalId,scope))
      throw Error('该范围已经登记，请核对原发布记录');
     if(version===baseline||proposal.candidate_version && (proposal.candidate_version!==version||proposal.baseline_version!==baseline))throw Error('版本未变化或与本轮已登记版本不符');
     db.prepare(`INSERT INTO biz_capability_release(id,proposal_id,target_type,target_id,previous_version,release_version,scope,
      evaluation_ref,approval_ref,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,'approved',?)`)
      .run(id,proposalId,proposal.target_type!,proposal.target_id!,baseline,version,scope,proposal.evaluation_ref!,id,Date.now());
     db.prepare('UPDATE biz_improvement_proposal SET baseline_version=?,candidate_version=? WHERE id=?').run(baseline,version,proposalId);
    }else{
     const key=field(input.releaseId),ref=field(input.evidence,1200);
     const release=db.prepare('SELECT * FROM biz_capability_release WHERE id=? AND proposal_id=?').get(key,proposalId);
     if(!release)throw Error('未找到该方案的发布记录');
     if(action==='activate'&&release.status==='approved'&&issue.status==='monitoring'){
      db.prepare("UPDATE biz_capability_release SET status='monitoring',activation_ref=?,released_at=? WHERE id=?").run(ref,Date.now(),key);
     }else if(action==='verify'&&release.status==='monitoring'&&issue.status==='monitoring'){
      if(ref===release.activation_ref)throw Error('请单独提供观察期达标证据');
      db.prepare("UPDATE biz_capability_release SET status='verified',observation_json=? WHERE id=?")
       .run(JSON.stringify({evidence:ref,criteria:issue.criteria,actor:localProfile.mis,at:Date.now()}),key);
     }else if(action==='rollback'&&['monitoring','verified'].includes(String(release.status))){
      db.prepare("UPDATE biz_capability_release SET status='rolled_back',rollback_ref=? WHERE id=?").run(ref,key);
      db.prepare("UPDATE biz_evolution_issue SET status='improving' WHERE id=?").run(issueId);
     }else throw Error('发布状态已变化，请刷新后核对');
    }
   }
   appendAction(db,id,action,issueId,encoded,proposal.work_item_id??null,Date.now());
  }
  db.exec('COMMIT');
  return {issueId,proposalId,id};
 }catch(error){db.exec('ROLLBACK');throw error;}
}
