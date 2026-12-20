export function emit(db,type,subject,correlation,payload,at=Date.now()){
  const result=db.prepare(`INSERT INTO log_timeline(stream,type,version,subject_id,correlation_id,payload_json,occurred_at)
    VALUES('domain',?,1,?,?,?,?)`).run(type,subject,correlation,JSON.stringify(payload),at);
  return {sequence:Number(result.lastInsertRowid),type,version:1,subject_id:subject,correlation_id:correlation,
    payload_json:JSON.stringify(payload),occurred_at:at};
}
export function jobChanged(db,job){
  if(job.input_id)emit(db,job.kind+'.'+job.status,job.id,job.input_id,{revision:job.revision,workId:job.work_id});
}
export function signalRouted(db,delivery){
  emit(db,'signal.delivery.'+delivery.status,delivery.id,delivery.signal_id,{revision:delivery.revision});
}
export function deliveryChanged(db,submission){
  const work=db.prepare('SELECT input_id FROM biz_work_item WHERE id=?').get(submission.work_item_id);
  emit(db,'delivery.'+submission.status,submission.work_item_id,work.input_id,
    {deliveryVersion:submission.subject_version},submission.decided_at??submission.created_at);
}
export function signalReceived(db,fact){
  emit(db,'signal.received',fact.id,fact.id,{sourceId:fact.sourceId},fact.receivedAt);
}
