import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {EvidenceRequest} from '../../../brush-domain/execution/valueobject/EvidenceRequest';
import {activeAssessment,saveAssessmentMaterial,event,type Job} from '../../../brush-infrastructure/outadaptor/repository/execution';
import {executionProjects} from '../../../brush-infrastructure/outadaptor/repository/execution-projects';
import {referenceSource} from '../../common/connector/index';
import {acquireReference} from '../../common/context/index';
import {assertSignal,checkedJson,SignalError,transaction} from '../../signal/ingress/validation';

export async function prepareAssessment(db:DatabaseSync,job:Job,attempt:string,context:{knownWorks:unknown[]}) {
  const request=JSON.parse(job.request_json);
  const evidence=EvidenceRequest.from(request.data);
  if (request.data?.autoAssess!==true || (evidence && !referenceSource(evidence.reference).beforeAssessment)) return;
  const guard=()=>assertSignal(activeAssessment(db,job,attempt),'ASSESSMENT_STALE','本次读取授权已失效。');
  try {
    guard();
    const read=evidence ? await acquireReference(db,evidence.reference,request.text,{correlation:job.input_id},guard) : null;
    const content=read?.output.content ?? request.originalText ?? request.text;
    const material={content,hash:read?.output.hash ?? createHash('sha256').update(content).digest('hex'),
      ...(read ? {reference:evidence!.reference,title:read.output.title,employee:read.employee.name,receipt:read.receipt} : {}),
      projects:executionProjects(db,db).map(({id,name})=>({id,name}))};
    checkedJson(material);
    transaction(db,()=>{
      guard();
      saveAssessmentMaterial(db,attempt,material);
      if (read) event(db,job.input_id,'assessment_material_read',{hash:material.hash,receipt:read.receipt.id,skill:read.receipt.skill.id});
    });
    return {...context,material};
  } catch(error) {
    if (error instanceof SignalError) throw error;
    throw new SignalError(422,'MATERIAL_READ_FAILED','研判前无法读取原件。'+(error as Error).message);
  }
}
