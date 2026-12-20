import type {DatabaseSync} from 'node:sqlite';
import {StudioError} from './studio';

function linked(database:DatabaseSync,query:string,id:string){
  if(database.prepare(query).get(id))throw new StudioError('为保留现有配置与历史，请先解除关联后再删除。');
}

export function deleteConfiguration(database:DatabaseSync,kind:string,id:string) {
  if(kind==='employee'){
    linked(database,`SELECT 1 FROM cfg_digital_employee e WHERE e.id=? AND
      (e.retired_at IS NOT NULL OR json_array_length(e.files_json)+json_array_length(e.workflow_ids)
      +json_array_length(e.workflow_version_ids)+json_array_length(e.skill_ids)>0
      OR EXISTS(SELECT 1 FROM biz_project p,json_each(p.employee_ids) member WHERE member.value=e.id)
      OR EXISTS(SELECT 1 FROM biz_assignment a WHERE a.employee_id=e.id))`,id);
    if(!database.prepare('DELETE FROM cfg_digital_employee WHERE id=?').run(id).changes)throw new StudioError('员工不存在。');
    return;
  }
  if(kind==='project'){
    linked(database,`SELECT 1 FROM biz_goal g,json_each(g.contexts_json) c WHERE json_extract(c.value,'$.project_id')=?`,id);
    database.prepare(`UPDATE cfg_signal_source SET bindings_json=(SELECT json_group_array(json(value)) FROM json_each(bindings_json)
      WHERE json_extract(value,'$.project_id') IS NOT ?) WHERE EXISTS(SELECT 1 FROM json_each(bindings_json)
      WHERE json_extract(value,'$.project_id')=?)`).run(id,id);
    if(!database.prepare('DELETE FROM biz_project WHERE id=?').run(id).changes)throw new StudioError('项目不存在。');
    return;
  }
  if(kind!=='agent'&&kind!=='workflow')throw new StudioError('配置对象类型无效。');
  if(kind==='agent'){
    linked(database,`SELECT 1 FROM cfg_workflow w,json_each(w.nodes_json) node WHERE json_extract(node.value,'$.agent_version_id')=?`,id);
    linked(database,`SELECT 1 FROM sys_object_version w,json_each(json_extract(w.snapshot_json,'$.definition_json'),'$.steps') step
      WHERE w.object_type='workflow' AND CASE WHEN step.type='text' THEN step.value||'-v1'
        ELSE json_extract(step.value,'$.agentVersionId') END=?`,id);
  }else{
    linked(database,`SELECT 1 FROM cfg_digital_employee e,json_each(e.workflow_version_ids) j WHERE j.value=?`,id);
    linked(database,`SELECT 1 FROM sys_object_version w,json_each(json_extract(w.snapshot_json,'$.definition_json'),'$.steps') step
      WHERE w.object_type='workflow' AND step.type='object' AND json_extract(step.value,'$.workflowVersionId')=?`,id);
  }
  const column=kind==='agent'?'agent_id':'workflow_id';
  if(!database.prepare(`DELETE FROM sys_object_version WHERE object_type=? AND ${column}=?`).run(kind,id).changes)
    throw new StudioError('配置对象不存在。');
}
