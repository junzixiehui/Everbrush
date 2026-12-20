import {SignalMatters} from '../../../brush-domain/workitem/entity/SignalMatters';
import {assessmentMaterial,type Job} from '../../../brush-infrastructure/outadaptor/repository/execution';
import {assertSignal,record,text,SignalError} from '../../signal/ingress/validation';
import type {DatabaseSync} from 'node:sqlite';
import {validateAssessment} from '../../signal/processing/contracts';
import {routeMatters,routeOne} from '../routing/matters';

export function applyAssessment(database: DatabaseSync, job: Job, value: unknown, projectCatalog?: DatabaseSync,attempt?:string) {
  const material=attempt && assessmentMaterial(database,attempt,job.id);
  if (!material) return routeOne(database,job,value,projectCatalog);
  const request=JSON.parse(job.request_json);
  const items=record(value).items;
  assertSignal(Array.isArray(items) && (!request.matter || items.length===1),'INVALID_ITEMS','研判需要返回独立事项。');
  const decisions=items.map(raw=>{
    const item=record(raw);
    return {...validateAssessment(item),route:text(item.route,'业务去向',32),quote:text(item.quote,'原文依据',500),
      projectId:typeof item.projectId==='string'?item.projectId:''};
  });
  let batch:SignalMatters;
  try {
    batch=new SignalMatters(decisions,material.content,new Set(material.known.map((w:{id:string})=>w.id)),
      new Set(material.projects.map((p:{id:string})=>p.id)));
  } catch(error) {throw new SignalError(422,'INVALID_ITEMS',(error as Error).message);}
  const source=material.receipt ? {title:material.title,reference:material.reference,hash:material.hash,
    employee:material.employee,skill:material.receipt.skill.id,receipt:material.receipt.id} : {title:'信号正文',hash:material.hash};
  routeMatters(database,job,batch.items,source,projectCatalog);
}
