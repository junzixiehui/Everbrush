import type {Matter} from '../../../brush-domain/workitem/entity/SignalMatters';
import {routeChild,saveRoutes,signalForInput} from '../../../brush-infrastructure/outadaptor/repository/execution';
import {EvidenceRequest} from '../../../brush-domain/execution/valueobject/EvidenceRequest';
import {issueFor} from '../../business/issue/index';
import {emit} from '../../../brush-infrastructure/events/record.js';
import { admitWork } from '../../execution/workitem/admit';
import { workItems } from '../../../brush-infrastructure/outadaptor/repository/workitem';
import type { DatabaseSync } from 'node:sqlite';
import { validateAssessment } from '../../signal/processing/contracts';
import { assertSignal, record } from '../../signal/ingress/validation';
import { enqueue, event, waitForAssessment, isExecutionWork, type Job } from '../../../brush-infrastructure/outadaptor/repository/execution';
import { executionTargets } from './target';


type Source={title:string;hash:string;reference?:string;employee?:string;receipt?:string;skill?:string};

// The caller owns the transaction across every branch, its decision and outbox events.
export function routeMatters(database:DatabaseSync,job:Job,decisions:readonly Matter[],source:Source,projectCatalog?:DatabaseSync) {
  assertSignal(database.isTransaction,'TRANSACTION_REQUIRED','分流必须和研判在同一事务中完成。');
  const request=JSON.parse(job.request_json);
  const parentSignal=request.rootSignalId ?? signalForInput(database,job.input_id);
  const routes=decisions.map((item,index)=>{
    const single=decisions.length===1;
    const branch=single ? job : item.outcome==='ignore' ? null : routeChild(database,job,{
      ...request,originalText:request.originalText??request.text,text:item.title,rootSignalId:parentSignal,parentInputId:job.input_id,matter:item,
    },item,item.title);
    const route={...item,inputId:branch?.input_id??null};
    event(database,job.input_id,'matter_routed',{...route,index,hash:source.hash});
    emit(database,'matter.routed',job.id+'-'+job.revision+'-'+index,job.input_id,{revision:1,route:item.route,
      outcome:item.outcome,inputId:route.inputId});
    if (branch) routeOne(database,branch,item,projectCatalog,source.hash);
    return route;
  });
  saveRoutes(database,job,{...(routes.length===1?routes[0]:{outcome:'split',reason:'已拆分 '+routes.length+' 个事项'}),
    items:routes,source});
}

export function routeOne(database:DatabaseSync,job:Job,value:unknown,projectCatalog?:DatabaseSync,sourceHash?:string) {
  const result = validateAssessment(value);
  event(database, job.input_id, 'assessment_decision', result);
  if (result.outcome === 'clarify') {
    waitForAssessment(database,job,result.question); return;
  }
  if (result.outcome === 'link') {
    assertSignal(isExecutionWork(database,result.existingWorkId), 'UNKNOWN_WORK', '研判建议关联的工作不存在，不能自动合并。');
    event(database, job.input_id, 'work_linked', { workId: result.existingWorkId }); return;
  }
  if (result.outcome === 'ignore') return;
  const request = JSON.parse(job.request_json);
  const evidence=EvidenceRequest.from(request.data);
  const projectId=sourceHash && record(value).projectId;
  const { options, selected } = evidence || sourceHash ? {options:[],selected:projectId?{projectId,repository:null}:null} : executionTargets(database, request, projectCatalog);
  if (!selected && options.length) {
    const question = '这件工作应归哪个项目，在哪个仓库执行？';
    waitForAssessment(database,job,question,{...result,targetSelection:true});
    event(database, job.input_id, 'execution_target_requested', { question });
    return;
  }
  const issue=issueFor(job.input_id,request.text,result.issueKind);
  const criteria=[...new Set([...result.completionCriteria,...(issue?.criteria??[])])];
  const workId = admitWork(workItems(database), {
    inputId: job.input_id, title: result.title, criteria, status: 'planning',
  });
  enqueue(database, job.input_id, 'planning', { workId, title: result.title, completionCriteria: criteria, input: request, sourceHash, target: selected ?? null, authority: 'analysis_only' }, workId);
  emit(database,'work.admitted',workId,job.input_id,{revision:1});
  event(database, job.input_id, 'work_admitted', { workId, title: result.title, target: selected ?? null, authority: 'analysis_only' });
}
