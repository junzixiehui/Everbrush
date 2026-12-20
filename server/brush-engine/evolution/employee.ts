import { storagePaths } from '../../brush-infrastructure/persistence/paths.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { V2Storage } from '../../brush-infrastructure/persistence/sqlite/storage';
import { employeeSkillDescriptors } from '../common/skill/index';
import { specifications } from '../../brush-domain/employee/valueobject/capabilities';

export function evolutionEmployee(db: DatabaseSync, root: string, storage: V2Storage, id = 'self-evolution') {
  if (id !== 'self-evolution' && id !== 'product-evolution') throw Error('未知进化员工');
  const product = id === 'product-evolution';
  const employee = db.prepare('SELECT name,responsibility,enabled FROM cfg_digital_employee WHERE id=? AND retired_at IS NULL').get(id);
  if (!employee) throw Error('系统进化员工未登记');
  const path = 'capabilities/employees/' + id + '/AGENT.md';
  const instructions = readFileSync(join(storagePaths(root).home, path), 'utf8');
  const sha256 = createHash('sha256').update(instructions).digest('hex');
  const section = (name: string) => {
    const body = instructions.split('## ' + name + '\n')[1]?.split('\n## ')[0].trim();
    if (!body) throw Error('系统进化员工指令缺少' + name);
    return body;
  };
  const ref = (name: string) => sha256 + '#' + name;
  const projectRefs = db.prepare(`SELECT project_id FROM (SELECT o.id AS project_id,j.value AS employee_id FROM biz_project o,json_each(o.employee_ids) j WHERE 1) WHERE employee_id=? ORDER BY project_id`).all(id).map(r => r.project_id);
  const workflowRefs = db.prepare(`SELECT workflow_version_id FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) WHERE employee_id=? ORDER BY workflow_version_id`).all(id).map(r => r.workflow_version_id);
  const skills = employeeSkillDescriptors(storage, id);
  const skill = skills.find(s => s.id === 'product-evolution');
  if (!skill) throw Error('系统进化员工缺少可用的 product-evolution 技能。' + skills.issues.join('；'));
  const definition = {
    id, name: employee.name, responsibility: employee.responsibility,
    capabilitySpecs: specifications(product, ref),
    status: employee.enabled ? 'active' : 'disabled', primaryAgentRef: product ? 'product-evolution-v1' : 'self-evolution-v2',
    scopeRef: ref('范围'), inputSpecRef: ref('输入'), deliverableSpecRef: ref('交付'),
    instructionRef: { path, sha256, instructions }, projectRefs, workflowRefs,
    capabilityBindings: { workflows: workflowRefs, skills: [...skills] },
    goalRefs: [], knowledgeRefs: ['capabilities/knowledge/ai-work-os/w15-replay.md'],
    policyRefs: [ref('授权')], evaluationSpecRefs: [ref('验收')],
    managementBasisRef: 'local-user/20261213/076-evolution-roles',
    profile: { purpose: employee.responsibility, input: section('输入'), output: section('交付'),
      method: section('范围') + '\n' + section('验收'), constraints: section('授权') },
  };
  const snapshot = JSON.stringify(definition);
  const revision = storage.withDatabase(v2 => {
    const previous = v2.prepare(`SELECT revision,snapshot FROM (SELECT json_extract(snapshot_json,'$.employee_id') AS employee_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot') AS snapshot,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='employee') WHERE employee_id=? ORDER BY revision DESC LIMIT 1`).get(id);
    if (previous?.snapshot === snapshot) return Number(previous.revision);
    return Number(previous?.revision ?? (product ? 0 : 1)) + 1;
  });
  return { ...definition, revision };
}

export function pinEmployee(storage: V2Storage, employee: ReturnType<typeof evolutionEmployee>) {
  const {revision, ...definition} = employee;
  storage.withDatabase(db => {
    const snapshot = JSON.stringify(definition);
    db.prepare(`WITH input_row(employee_id,revision,snapshot,created_at) AS (VALUES (?,?,?,?))
INSERT OR IGNORE INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,change_reason,content_hash) VALUES('employee',(SELECT employee_id FROM input_row),(SELECT revision FROM input_row),json_object('employee_id',(SELECT employee_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot',(SELECT snapshot FROM input_row),'created_at',(SELECT created_at FROM input_row)),(SELECT created_at FROM input_row),NULL,NULL,everbrush_hash(json_object('employee_id',(SELECT employee_id FROM input_row),'revision',(SELECT revision FROM input_row),'snapshot',(SELECT snapshot FROM input_row),'created_at',(SELECT created_at FROM input_row))))`).run(employee.id,revision,snapshot,Date.now());
    const saved = db.prepare(`SELECT snapshot FROM (SELECT json_extract(snapshot_json,'$.employee_id') AS employee_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot') AS snapshot,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='employee') WHERE employee_id=? AND revision=?`).get(employee.id,revision);
    if (saved?.snapshot !== snapshot) throw Error('员工修订已变化，需重新装配。');
  });
}
