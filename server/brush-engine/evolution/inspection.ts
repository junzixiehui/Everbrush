import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { V2Storage } from '../../brush-infrastructure/persistence/sqlite/storage';
import { employeeSkillDescriptors } from '../common/skill/index';
import { evolutionEmployee, pinEmployee } from './employee';
import { readDefaultModel } from '../../brush-infrastructure/outadaptor/runtime/runtime-settings';
import type { Handover } from '../../../shared/requirements';

export type Finding = {
  project: string; subject: string; category: string; title: string; source: string;
  evidence: object; criteria: string; owner: 'self-evolution' | 'product-evolution';
};

export function observe(db: DatabaseSync, finding: Finding) {
  const {project,subject,category,title,source,evidence,criteria,owner} = finding;
  if (![project,subject,category,title,source,criteria].every(field => field.trim())) throw Error('问题缺少来源、范围或验收条件');
  db.exec('SAVEPOINT observe_issue');
  try {
    db.prepare(`INSERT INTO biz_evolution_issue(id,project_id,subject,category,title,owner,criteria,created_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(project_id,subject,category) DO NOTHING`)
      .run(randomUUID(),project,subject,category,title,owner,criteria,Date.now());
    const row = db.prepare('SELECT * FROM biz_evolution_issue WHERE project_id=? AND subject=? AND category=?').get(project,subject,category)!;
    const data = JSON.stringify(evidence);
    const result = db.prepare('INSERT OR IGNORE INTO log_evolution_occurrence(issue_id,source_ref,evidence,created_at) VALUES (?,?,?,?)').run(row.id,source,data,Date.now());
    if (!result.changes && db.prepare('SELECT evidence FROM log_evolution_occurrence WHERE issue_id=? AND source_ref=?').get(row.id,source)?.evidence !== data)
      throw Error('来源内容已变化，请使用新的证据版本');
    if (result.changes && row.status === 'resolved')
      db.prepare("UPDATE biz_evolution_issue SET status='recurred',resolved_at=NULL WHERE id=?").run(row.id);
    db.exec('RELEASE observe_issue');
    return row.id;
  } catch (error) {
    db.exec('ROLLBACK TO observe_issue; RELEASE observe_issue');
    throw error;
  }
}

export function issueList(storage: V2Storage) {
  return storage.withDatabase(db => db.prepare(`SELECT i.*,count(*) AS occurrences,max(o.created_at) AS last_seen
    FROM biz_evolution_issue i JOIN log_evolution_occurrence o ON o.issue_id=i.id GROUP BY i.id ORDER BY last_seen DESC,i.id`).all());
}

// Historical order is a lead for review, never a reason to change the original work's status.
export function contractReview(history: Handover): Finding | undefined {
  const completed = history.steps.filter(s => s.status === 'recorded' && s.sources.length);
  const model = completed.findIndex(s => s.key === 'model');
  const development = completed.findIndex(s => s.key === 'develop');
  if (development < 0 || model <= development) return;
  const evidence = [completed[development],completed[model]].map(({key,title,summary,sources}) => ({key,title,summary,sources}));
  return {
    project: history.projectId, subject: history.requirementId + '/contract-order', category: 'workflow',
    title: '开发记录早于模型确认，核对返工原因与依赖范围', owner: 'self-evolution',
    source: history.requirementId + '/' + history.capturedAt, evidence,
    criteria: '旧版成功不替代新版契约验收。回放缺项、已确认、独立任务三类样本，核对依赖任务才会暂停。',
  };
}

export function inspectContracts(storage: V2Storage) {
  return storage.withDatabase(db => {
    const rows = db.prepare(`SELECT json_extract(snapshot_json,'$.handover') AS history FROM run_execution_input
      WHERE origin='connected' AND signal_id LIKE 'issue-tracker:%' AND json_type(snapshot_json,'$.handover.steps')='array'`).all();
    return rows.flatMap(row => {
      const finding = contractReview(JSON.parse(String(row.history)));
      return finding ? [observe(db,finding)] : [];
    });
  });
}

export function employeeHealth(db: DatabaseSync, storage: V2Storage, root: string, pin = false) {
  const model = readDefaultModel(db);
  const people = db.prepare('SELECT id,name,enabled FROM cfg_digital_employee WHERE retired_at IS NULL ORDER BY id').all().map(row => {
    const id = String(row.id);
    const workflows = db.prepare(`SELECT count(*) AS n FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) WHERE employee_id=?`).get(id)?.n;
    const runs = db.prepare(`SELECT count(*) AS total,count(*) FILTER(WHERE r.status='succeeded') AS succeeded
      FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN biz_assignment a ON a.id=r.assignment_id WHERE a.employee_id=?`).get(id);
    const bindings = storage.withDatabase(db => db.prepare('SELECT json_array_length(skill_ids) AS n FROM cfg_digital_employee WHERE id=?').get(id)?.n);
    const issues: string[] = [];
    let usable = 0;
    let definition;
    try {
      if (bindings) {
        const skills = employeeSkillDescriptors(storage,id);
        usable = skills.length;
        issues.push(...skills.issues);
      }
      if (id === 'self-evolution' || id === 'product-evolution') {
        const employee = evolutionEmployee(db,root,storage,id);
        const agent = db.prepare(`SELECT 1 FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) b JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') w ON w.id=b.workflow_version_id
          JOIN json_each(w.definition_json,'$.steps') s JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') a ON a.id=json_extract(s.value,'$.agentVersionId')
          WHERE b.employee_id=? AND a.id=? AND length(trim(a.instructions))>0`).get(id,employee.primaryAgentRef);
        if (!agent) issues.push('主 Agent 不可用');
        const missing = employee.capabilitySpecs.filter(spec => spec.requiredBindingRefs.some(key =>
          !employee.capabilityBindings.skills.some(skill => skill.id === key)));
        if (missing.length) issues.push('缺少依赖：' + missing.map(spec => spec.key).join('、'));
        if (pin && !issues.length) pinEmployee(storage,employee);
        definition = { revision: employee.revision, capabilities: employee.capabilitySpecs.length };
      }
    } catch (error) { issues.push(String(error)); }
    return {id,name:row.name,enabled:Boolean(row.enabled),workflows,bindings,usable,runs,issues,definition};
  });
  return {model,people};
}
