export function freezeWorkflow(db,run) {
  if(run.parent_run_id){
    const parent=db.prepare('SELECT status FROM run_execution WHERE id=?').get(run.parent_run_id);
    if(parent?.status!=='waiting_specialist')throw Error('父执行未等待协作任务');
  }
  const definitions=Object.create(null),agents=Object.create(null);
  const workflow=db.prepare("SELECT snapshot_json FROM sys_object_version WHERE workflow_id=?");
  const agent=db.prepare("SELECT snapshot_json FROM sys_object_version WHERE agent_id=?");
  function visit(id) {
    if(definitions[id])return;
    const version=workflow.get(id);
    if(!version)throw Error('工作流版本不存在 '+id);
    const row=JSON.parse(version.snapshot_json),definition=JSON.parse(row.definition_json);
    definitions[id]={workflowKey:row.workflow_key,name:row.name,definition};
    for(const step of definition.steps??[]){
      if(step.workflowVersionId)visit(step.workflowVersionId);
      const key=typeof step==='string'?step+'-v1':step.agentVersionId;
      if(!key||agents[key])continue;
      const record=agent.get(key);
      if(!record)throw Error('Agent 版本不存在 '+key);
      const a=JSON.parse(record.snapshot_json);
      agents[key]={agentKey:a.agent_key,revision:a.revision,displayName:a.display_name,instructions:a.instructions,role:a.role,skills:JSON.parse(a.skills_json)};
    }
  }
  const rootVersionId=run.workflow_version_id;
  visit(rootVersionId);
  const saved=db.prepare(`UPDATE run_execution SET flow_workflow_key=?,flow_source_kind='legacy_at_start',
    flow_snapshot_json=?,flow_captured_at=? WHERE id=? AND flow_snapshot_json IS NULL`)
    .run(definitions[rootVersionId].workflowKey,JSON.stringify({format:1,rootVersionId,definitions,agents}),run.created_at,run.id);
  if(!saved.changes) throw Error('执行快照已冻结');
}
export function checkChildren(db, row) {
  if (row.status !== 'waiting_specialist' && db.prepare(`SELECT 1 FROM run_execution
    WHERE parent_run_id=? AND status NOT IN ('failed','succeeded','cancelled') LIMIT 1`).get(row.id)) {
    throw Error('Parent run still has an open specialist');
  }
}

