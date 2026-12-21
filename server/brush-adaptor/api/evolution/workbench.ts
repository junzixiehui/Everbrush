import { createHash } from 'node:crypto';
import {actionQuery,appendAction,findPreview,savePreview} from '../../../brush-infrastructure/outadaptor/repository/evolution';
import { canonicalize } from 'json-canonicalize';
import type { DatabaseSync } from 'node:sqlite';
import type { Hono } from 'hono';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import { observe, issueList, employeeHealth } from '../../../brush-engine/evolution/inspection';
import { dispatchIssue, linkedWork } from '../../../brush-engine/evolution/dispatch';
import { matchEvolution } from '../../../brush-engine/evolution/matching';
import { resolveChatModel } from '../../../brush-infrastructure/outadaptor/runtime/runtime-settings';
import {issueChanges,recordChange} from '../../../brush-application/usecase/evolution/release';

const employeeIds=['self-evolution','product-evolution'];
function text(value:unknown, limit:number) {
  if(typeof value!=='string'||!value.trim()||value.length>limit) throw Error(`请输入1至${limit}字内容`);
  return value.trim();
}
function requestKey(value:unknown) {
  if(typeof value!=='string'||!/^[a-f0-9-]{36}$/i.test(value)) throw Error('需要有效请求标识');
  return value;
}
function issueFor(storage:V2Storage,id:string) {
  const issue=storage.withDatabase(db=>db.prepare('SELECT * FROM biz_evolution_issue WHERE id=?').get(id));
  if(!issue||issue.project_id!=='everbrush') throw Error('此事项仅可查看，不允许跨项目派发');
  return issue;
}
function priorAction(storage:V2Storage,id:string,input:string) {
  const row=storage.withDatabase(db=>db.prepare(actionQuery+' AND correlation_id=?').get(id));
  if(row&&row.input_json!==input) throw Error('请求标识已被其他内容使用');
  return row;
}
function saveAction(storage:V2Storage,id:string,kind:string,issueId:string,input:string,workId:string|null) {
  storage.withDatabase(db=>appendAction(db,id,kind,issueId,input,workId,Date.now()));
  return {issueId,workId};
}

export function previewEvolution(db:DatabaseSync,storage:V2Storage,input:Record<string,unknown>,root=process.cwd()) {
  const id=requestKey(input.requestId),request=text(input.request,1500);
  const prior=storage.withDatabase(db=>findPreview(db,id));
  if(prior){if(prior.request!==request)throw Error('预览标识内容已变化');return {...prior,matches:JSON.parse(String(prior.matches_json))};}
  const employees=db.prepare("SELECT id,name,responsibility FROM cfg_digital_employee WHERE retired_at IS NULL AND enabled=1 AND id IN ('self-evolution','product-evolution')").all();
  const {owner,matches,basis}=matchEvolution(db,storage,root,request);
  storage.withDatabase(db=>savePreview(db,id,request,owner,matches));
  return {id,request,owner,matches,employees,basis};
}

export function confirmEvolution(db:DatabaseSync,storage:V2Storage,root:string,input:Record<string,unknown>) {
  const id=requestKey(input.requestId),previewId=requestKey(input.previewId),encoded=canonicalize(input);
  const previous=priorAction(storage,id,encoded);
  if(previous)return {issueId:previous.issue_id,workId:previous.work_id};
  const preview=storage.withDatabase(db=>findPreview(db,previewId));
  if(!preview)throw Error('预览不存在，请重新预览');
  const consumed=storage.withDatabase(db=>db.prepare(actionQuery+" AND type='start' AND json_extract(payload_json,'$.previewId')=? LIMIT 1").get(previewId));
  if(consumed){const prior=JSON.parse(String(consumed.input_json));if(prior.owner!==input.owner||prior.existingIssueId!==input.existingIssueId)throw Error('预览已确认，变更选择须重新预览');return {issueId:consumed.issue_id,workId:consumed.work_id};}
  if(!employeeIds.includes(String(input.owner)))throw Error('请显式选择责任员工');
  const matches=JSON.parse(String(preview.matches_json)) as {id:string;kind?:string}[];
  let issueId:string;
  if(input.existingIssueId||matches.some(match=>match.kind==='exact'||!match.kind)){
    if(!matches.some(match=>match.id===input.existingIssueId))throw Error('存在重复事项，请选择原事项续接');
    issueId=String(input.existingIssueId);
    const issue=issueFor(storage,issueId);
    if(['resolved','excluded'].includes(String(issue.status)))throw Error('已解决或排除事项仅供查看');
    if(issue.owner!==input.owner)throw Error('续接必须保留原责任员工');
  }else{
    issueId=String(storage.withDatabase(v2=>observe(v2,{project:'everbrush',subject:'request/'+createHash('sha256').update(String(preview.request)).digest('hex'),
      category:'manual',title:String(preview.request),owner:input.owner as 'self-evolution'|'product-evolution',source:'preview/'+previewId,
      evidence:{request:preview.request},criteria:'核对实际结果、来源与局限，实施需另行授权。'})));
  }
  const issue=issueFor(storage,issueId);
  if(issue.owner!==input.owner)throw Error('事项已存在，请保留原责任员工');
  const history=linkedWork(db,issueId);
  const latest=history.find(work=>work.workId===previewId)||history[0];
  const workId=latest?String(latest.workId):['resolved','excluded'].includes(String(issue.status))?null:dispatchIssue(db,storage,root,issueId,'analyze',String(preview.request),undefined,previewId);
  return saveAction(storage,id,'start',issueId,encoded,workId);
}

export function discussEvolution(db:DatabaseSync,storage:V2Storage,root:string,input:Record<string,unknown>,model?:string) {
  const id=requestKey(input.requestId),issueId=text(input.issueId,120),message=text(input.message,1800),encoded=canonicalize(input);
  const previous=priorAction(storage,id,encoded);
  if(previous)return {issueId:previous.issue_id,workId:previous.work_id};
  const issue=issueFor(storage,issueId);
  if(['resolved','excluded'].includes(String(issue.status)))throw Error('已关闭事项只读');
  if(['improving','verifying','monitoring'].includes(String(issue.status)))throw Error('改善或复验中，请在原执行处理，讨论不改变现有调度');
  const conversation=storage.withDatabase(db=>db.prepare(actionQuery+" AND subject_id=? AND type='discuss' ORDER BY occurred_at DESC LIMIT 8").all(issueId));
  const history=linkedWork(db,issueId);
  const context=conversation.reverse().map(row=>({message:JSON.parse(String(row.input_json)).message,
    result:String(history.find(work=>work.workId===row.work_id)?.result||'未形成回复').slice(0,1800)}));
  const workId=dispatchIssue(db,storage,root,issueId,'analyze',JSON.stringify({history:context,message}),undefined,id,model);
  return saveAction(storage,id,'discuss',issueId,encoded,workId);
}

export function decideEvolution(db:DatabaseSync,storage:V2Storage,root:string,input:Record<string,unknown>) {
  const id=requestKey(input.requestId),issueId=text(input.issueId,120),encoded=canonicalize(input);
  const previous=priorAction(storage,id,encoded);
  if(previous)return {issueId:previous.issue_id,workId:previous.work_id};
  const issue=issueFor(storage,issueId);
  if(['resolved','excluded'].includes(String(issue.status)))throw Error('已关闭事项只读');
  if(['improving','verifying','monitoring'].includes(String(issue.status)))throw Error('改善或复验中，不能通过讨论决定改变调度');
  if(!['proceed','defer'].includes(String(input.direction)))throw Error('请显式选择方向');
  const message=storage.withDatabase(db=>db.prepare(actionQuery+" AND correlation_id=? AND subject_id=? AND type='discuss'").get(String(input.messageId),issueId));
  if(!message||JSON.parse(String(message.input_json)).message!==input.reason)throw Error('理由必须与已发送消息一致，修改后请重新发送');
  const answer=linkedWork(db,issueId).find(work=>work.workId===message.work_id);
  if(answer?.executionStatus!=='completed'||!answer.result)throw Error('需要该讨论的真实完成回复，失败请重新发送');
  let response:Record<string,unknown>;try{response=JSON.parse(String(answer.result));}catch{throw Error('讨论回复格式不完整，请核对原执行');}
  if(!response.summary&&!response.recommendation)throw Error('讨论尚无有效回复');
  const decided=storage.withDatabase(db=>db.prepare(actionQuery+" AND subject_id=? AND type='decision' AND json_extract(payload_json,'$.messageId')=? AND json_extract(payload_json,'$.direction')=? ORDER BY occurred_at DESC LIMIT 1").get(issueId,String(input.messageId),String(input.direction)));
  if(decided)return {issueId,workId:decided.work_id};
  const recovered=linkedWork(db,issueId).find(work=>work.workId===id);
  if(recovered){if(input.direction!=='proceed'||!String(recovered.purpose).includes('显式决定理由：'+String(input.reason)+'。'))throw Error('请求标识的原规划与当前决定不一致');return saveAction(storage,id,'decision',issueId,encoded,id);}
  if(linkedWork(db,issueId).some(work=>['queued','running'].includes(String(work.executionStatus))))throw Error('存在在途工作，请先处理原执行；暂缓不会强制终止运行');
  const workId=input.direction==='proceed'?dispatchIssue(db,storage,root,issueId,'analyze',
    '仅作只读规划，不实施不写入。显式决定理由：'+text(input.reason,1800)+'。前轮员工回复作为证据：'+String(answer.result).slice(0,6000),undefined,id):null;
  return saveAction(storage,id,'decision',issueId,encoded,workId);
}

export function authorizeEvolution(db:DatabaseSync,storage:V2Storage,root:string,input:Record<string,unknown>) {
  const id=requestKey(input.requestId),issueId=text(input.issueId,120),directive=text(input.directive,1800),encoded=canonicalize(input);
  const previous=priorAction(storage,id,encoded);
  if(previous)return {issueId:previous.issue_id,workId:previous.work_id};
  if(input.approved!==true)throw Error('实施必须显式授权');
  issueFor(storage,issueId);
  const workId=dispatchIssue(db,storage,root,issueId,'implement',directive,undefined,id);
  return saveAction(storage,id,'implement',issueId,encoded,workId);
}

export function registerEvolutionWorkbench(app:Hono,db:DatabaseSync,storage:V2Storage,root:string) {
  app.get('/api/evolution/candidates',context=>context.json(db.prepare(`SELECT id,title,content,verification FROM biz_improvement_proposal
    WHERE issue_id IS NULL AND decision_json IS NULL AND status='pending' AND (project_id IS NULL OR project_id='everbrush')
    ORDER BY created_at DESC,id`).all()));
  app.get('/api/evolution/workbench',context=>context.json({
    capturedAt:Date.now(),health:employeeHealth(db,storage,root),
    issues:issueList(storage).map(issue=>({...issue,...issueChanges(db,String(issue.id)),displayName:storage.withDatabase(v2=>{
      const input=v2.prepare(`SELECT json_extract(snapshot_json,'$.text') AS text FROM run_execution_input
        WHERE json_extract(snapshot_json,'$.handover.requirementId')=?
        AND json_extract(snapshot_json,'$.handover.projectId')=? ORDER BY created_at DESC LIMIT 1`)
        .get(String(issue.subject).split('/')[0],String(issue.project_id));
      return typeof input?.text==='string'?input.text:undefined;
    }),work:linkedWork(db,String(issue.id)),
      actions:storage.withDatabase(db=>db.prepare(actionQuery+' AND subject_id=? ORDER BY occurred_at,correlation_id').all(issue.id)),
      evidence:storage.withDatabase(db=>db.prepare('SELECT * FROM log_evolution_occurrence WHERE issue_id=? ORDER BY created_at').all(issue.id))})),
  }));
  for(const [route,command] of Object.entries({change:(input:Record<string,unknown>)=>recordChange(db,input),
    preview:(input:Record<string,unknown>)=>previewEvolution(db,storage,input),
    confirm:(input:Record<string,unknown>)=>confirmEvolution(db,storage,root,input),
    discuss:async (input:Record<string,unknown>)=>discussEvolution(db,storage,root,input,await resolveChatModel(db,input.model)),
    decide:(input:Record<string,unknown>)=>decideEvolution(db,storage,root,input)})) {
    app.post('/api/commands/evolution-'+route,async context=>{
      try{const input=await context.req.json();if(!input||Array.isArray(input)||typeof input!=='object')throw Error('输入无效');return context.json(await command(input),202);}
      catch(error){return context.json({message:(error as Error).message},409);}
    });
  }
}
