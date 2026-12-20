import type {EventSubscriber} from '../../../brush-infrastructure/events/subscriber';
import {failedRead,retryRead,event,interruptedReads} from '../../../brush-infrastructure/outadaptor/repository/execution';
import {boundSkill} from '../../common/skill/index';
import type {DatabaseSync} from 'node:sqlite';
import {referenceSource} from '../../common/connector/index';
import type {AnalysisExecutor} from './executors';
import {currentReference} from '../../../brush-infrastructure/outadaptor/repository/execution';
import {EvidenceRequest} from '../../../brush-domain/execution/valueobject/EvidenceRequest';
import type {V2Storage} from '../../../brush-infrastructure/persistence/sqlite/storage';
import {transaction} from '../../../brush-infrastructure/persistence/sqlite/transaction';
import {acquireReference} from '../../common/context/index';

export const evidenceExecutor:AnalysisExecutor={
  manifest:{id:'builtin:reference@1',implementationVersion:'1.0.0',hostContractVersion:1,effect:'analysis'},
  async execute(db,_root,job) {
    const input=currentReference(db,job);
    const work=JSON.parse(job.request_json).work;
    const request=EvidenceRequest.from(input.data) ?? EvidenceRequest.from(work?.input?.data);
    if (!request) throw Error('缺少本次取证授权。');
    const {output,employee,receipt,source}=await acquireReference(db,request.reference,input.text,
      {correlation:job.input_id},()=>currentReference(db,job));
    if (work?.sourceHash && output.hash!==work.sourceHash) throw Error('原件在研判后发生变化，请重新核对。');
    return {output:{summary:employee.name+' 使用 '+receipt.skill.id+' 读取'+source+'，取得 '+output.count+' 条记录。',
      evidence:[output.title,request.reference,output.content],limitations:['仅覆盖授权范围，取证成功不代表问题已解决。'],
      receipt,sourceHash:output.hash}};
  }
};

// Only a failed read with a different registered adapter can resume once. No writes or unknown effects.
export const recoverRead:EventSubscriber={
  id:'reference.recovery@1',types:['task.failed'],
  consume(db,failed) {
    if (failed.version!==1) return;
    const {revision}=JSON.parse(failed.payload_json);
    const prior=failedRead(db,failed.subject_id,revision,evidenceExecutor.manifest.id);
    if (!prior || prior.input_id!==failed.correlation_id) return;
    const request=EvidenceRequest.from(JSON.parse(String(prior.snapshot_json)).data);
    if (!request) return;
    let skill:string;
    try {skill=referenceSource(request.reference).skill;} catch {return;}
    if (request.canRecover(Number(prior.attempts),prior.priorSkill,skill) && retryRead(db,failed.subject_id,revision))
      event(db,failed.correlation_id,'reference_recovery',{previous:prior.priorSkill,skill,revision});
  }
};

const resumeWindow=60*60*1000;
export async function resumeAuthorizedReads(storage:V2Storage,now=Date.now()) {
  const executor=evidenceExecutor.manifest.id;
  const candidates=storage.withDatabase(db=>interruptedReads(db,executor,now-resumeWindow));
  for (const row of candidates) {
    const jobId=String(row.id),revision=Number(row.revision);
    const request=EvidenceRequest.from(JSON.parse(String(row.snapshot_json)).data);
    if (!request) continue;
    let source;
    try {source=referenceSource(request.reference);} catch {continue;}
    const skillId=source.skill;
    const authorized=(db:DatabaseSync)=>{
      const current=failedRead(db,jobId,revision,executor);
      if (!current || current.snapshot_json!==row.snapshot_json || current.input_id!==row.input_id ||
          current.priorSkill!==skillId || !current.failureReceipt) return false;
      const {employeeId,skill}=JSON.parse(String(current.failureReceipt));
      if (!employeeId || skill?.id!==skillId) return false;
      try {
        const binding=boundSkill(db,employeeId,skillId);
        return binding.version===skill.version && binding.sha256===skill.sha256;
      } catch {return false;}
    };
    if (!source.canResume || !storage.withDatabase(authorized)) continue;
    const started=Date.now();
    try {
      if (!await source.canResume(String(row.reason),request.reference)) continue;
    } catch {continue;}
    storage.withDatabase(db=>transaction(db,()=>{
      if (!authorized(db)) return;
      const since=now+(Date.now()-started)-resumeWindow;
      if (!interruptedReads(db,executor,since).some(item=>item.id===jobId && item.revision===revision)) return;
      if (retryRead(db,jobId,revision))
        event(db,String(row.input_id),'reference_access_restored',{jobId,revision,skill:skillId});
    }));
  }
}
