import type { DatabaseSync } from 'node:sqlite';
import {Issue,issueKind} from '../../../brush-domain/workitem/entity/Issue';
import {issueCandidates,issueForInput} from '../../../brush-infrastructure/outadaptor/repository/issues';
import {emit} from '../../../brush-infrastructure/events/record.js';
import type {EventSubscriber} from '../../../brush-infrastructure/events/subscriber';

export function issueFor(id:string,text:unknown,category:unknown) {
  const kind=issueKind(String(text??''),category);
  return kind ? new Issue(id,kind) : undefined;
}

export function issues(db:DatabaseSync) {
  const rows=issueCandidates(db).flatMap(({category,outcome,primaryInput,...row})=>{
    const issue=issueFor(String(row.id),row.text,category);
    return issue && outcome!=='ignore' ? [{...row,issueKind:issue.kind,primaryInput:String(primaryInput??row.id)}] : [];
  });
  const grouped=new Map<string,typeof rows>();
  for (const row of rows) {
    const group=grouped.get(row.primaryInput)??[];
    group.push(row);
    grouped.set(row.primaryInput,group);
  }
  return [...grouped.values()].map(group=>({
    ...(group.find(row=>row.id===row.primaryInput)??group[0]),
    signals:group.map(row=>({id:row.id,signalId:row.signalId,text:row.text}))
  }));
}

export const issueSubscriber:EventSubscriber={
  id:'issue.delivery@1',
  types:['work.admitted','delivery.pending','delivery.returned','delivery.accepted'],
  consume(db,event) {
    const row=issueForInput(db,event.correlation_id);
    if (!row || event.version!==1) return;
    const issue=issueFor(event.correlation_id,row.text,row.category);
    const type=issue?.transition(event.type);
    if (issue && type) emit(db,type,event.subject_id,issue.inputId,{
      kind:issue.kind,sourceSequence:event.sequence,deliveryVersion:JSON.parse(event.payload_json).deliveryVersion
    });
  }
};
