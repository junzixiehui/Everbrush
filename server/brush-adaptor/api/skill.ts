import type {Hono} from 'hono';
import {bindSkill} from '../../brush-infrastructure/outadaptor/repository/skill';
import type {DatabaseSync} from 'node:sqlite';
import type {V2Storage} from '../../brush-infrastructure/persistence/sqlite/storage';
import {initializeEmployeeSkills,listRegisteredSkills,registerSkill} from '../../brush-engine/common/skill/index';
import {readFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';

export function registerSkillApi(app:Hono,storage:V2Storage,legacy:DatabaseSync,root:string) {
  initializeEmployeeSkills(storage,root);
  app.get('/api/v2/skills',context=>context.json({...listRegisteredSkills(storage),
    employees:legacy.prepare('SELECT id,name FROM cfg_digital_employee WHERE retired_at IS NULL ORDER BY name').all(),
    workflowSkills:legacy.prepare(`SELECT DISTINCT n.workflow_id,w.name AS workflow_name,j.value AS skill_ref
      FROM (SELECT o.id AS workflow_id,json_extract(j.value,'$.node_key') AS node_key,json_extract(j.value,'$.name') AS name,json_extract(j.value,'$.node_type') AS node_type,json_extract(j.value,'$.business_task_id') AS business_task_id,json_extract(j.value,'$.executor_kind') AS executor_kind,json_extract(j.value,'$.agent_version_id') AS agent_version_id,json_extract(j.value,'$.executor_ref') AS executor_ref,json_extract(j.value,'$.sub_workflow_id') AS sub_workflow_id,json_extract(j.value,'$.input_mapping_json') AS input_mapping_json,json_extract(j.value,'$.config_json') AS config_json,json_extract(j.value,'$.agent_capability') AS agent_capability,json_extract(j.value,'$.human_gate_kind') AS human_gate_kind,json_extract(j.value,'$.human_gate_instruction') AS human_gate_instruction FROM cfg_workflow o,json_each(o.nodes_json) j WHERE 1) n JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') a ON a.id=n.agent_version_id
      JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') w ON w.id=n.workflow_id,json_each(a.skills_json) j
      UNION SELECT w.id,w.name,CASE WHEN s.type='object' THEN json_extract(s.value,'$.executorRef') END FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') w,json_each(w.definition_json,'$.steps') s
      WHERE CASE WHEN s.type='object' THEN json_extract(s.value,'$.executorKind') END='tool'`).all(),
  }));
  app.get('/api/v2/skills/:id/document',context=>{
    const skill=storage.withDatabase(database=>database.prepare('SELECT * FROM cfg_skill WHERE path IS NOT NULL AND id=?').get(context.req.param('id')));
    if(!skill) return context.json({error:{message:'技能未登记。'}},404);
    try {
      if(statSync(String(skill.path)).size>256*1024) throw Error('技能文件超过预览限制。');
      const content=readFileSync(String(skill.path),'utf8');
      if(createHash('sha256').update(content).digest('hex')!==skill.sha256) throw Error('技能版本已变化，请刷新登记。');
      return context.json({name:skill.name,content});
    } catch(error) {return context.json({error:{message:(error as Error).message}},409);}
  });
  app.post('/api/commands/v2/skills',async context=>{
    const input=await context.req.json().catch(()=>null);
    if(typeof input?.id!=='string' || typeof input?.path!=='string' || typeof input?.scope!=='string' ||
      input.enabled!==undefined && typeof input.enabled!=='boolean') return context.json({error:{message:'技能登记参数不完整。'}},400);
    try {return context.json(registerSkill(storage,input,root));}
    catch(error) {return context.json({error:{message:(error as Error).message}},400);}
  });
  app.post('/api/commands/v2/employee-skills',async context=>{
    const input=await context.req.json().catch(()=>null);
    if(typeof input?.employeeId!=='string' || typeof input?.skillId!=='string' || typeof input?.bind!=='boolean') return context.json({error:{message:'请选择员工和技能。'}},400);
    if(!legacy.prepare('SELECT 1 FROM cfg_digital_employee WHERE id=? AND retired_at IS NULL').get(input.employeeId)) return context.json({error:{message:'员工不存在。'}},404);
    return storage.withDatabase(database=>{
      if(!database.prepare('SELECT 1 FROM cfg_skill WHERE path IS NOT NULL AND id=?').get(input.skillId)) return context.json({error:{message:'技能未登记。'}},404);
      bindSkill(database,input.employeeId,input.skillId,input.bind);
      return context.json({employeeId:input.employeeId,skillId:input.skillId,bound:input.bind});
    });
  });
}
