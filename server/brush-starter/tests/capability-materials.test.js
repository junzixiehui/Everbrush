import { testRoot } from './paths.js';
import { queueProjectDelegation } from '../../brush-engine/execution/runtime/project-delegation.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { createUnifiedStorage } from '../../brush-infrastructure/persistence/sqlite/storage.ts';
import { readStudio, createStudioEntry } from '../../brush-adaptor/api/studio.ts';
import { caseArtifact, caseDeliveries } from '../../brush-adaptor/api/case-api.js';
import { resolveSkillReferences } from '../../brush-engine/common/skill/index.ts';
import { discoverSkillMapInstallations } from '../../brush-application/usecase/skill/skill-map-discovery.ts';
import { saveDeliveryFile } from '../../brush-engine/common/artifact/index.ts';
import { hashText } from '../../brush-infrastructure/observability/events.js';
import { deleteConfiguration } from '../../brush-adaptor/api/config-delete.ts';
import { retainTestDatabase } from './retain-test-database.js';
import { saveWorkflowConfig, readWorkflowConfig, workflowTransaction } from '../../brush-engine/execution/workflow/configuration.ts';

test('员工可新增并关联流程，配置型流程编辑保留连线与触发器', () => {
  const database = openDatabase(':memory:');
  createUnifiedStorage(database);
  try {
    const employee = createStudioEntry(database, { kind: 'employee', name: '验证员工', responsibility: '验证流程', workflows: [], projects: [] });
    const initial = createStudioEntry(database, { kind: 'workflow', employeeId: employee.id, name: '验证流程', output: '结果',
      steps: [{ label: '核对', executorKind: 'system' }] });
    const draft = createStudioEntry(database, { kind: 'workflow', employeeId: employee.id, id: initial.id, name: '验证流程新版',
      output: '结果', steps: [{ label: '检查', executorKind: 'system' }] });
    const bindings = () => database.prepare(`SELECT workflow_version_id FROM (SELECT o.id AS employee_id,j.value AS workflow_version_id FROM cfg_digital_employee o,json_each(o.workflow_version_ids) j WHERE 1) WHERE employee_id=?`).all(employee.id)
      .map(row => row.workflow_version_id);
    assert.deepEqual(bindings(), [initial.id]);
    createStudioEntry(database, { kind: 'workflow-link', employeeId: employee.id, id: draft.id });
    assert.deepEqual(new Set(bindings()), new Set([initial.id, draft.id]));

    saveWorkflowConfig(database, { id: 'studio-edit-test', key: 'studio-edit-test', name: '配置流程', objective: '验证',
      description: '', enabled: false, employeeIds: [employee.id],
      nodes: [{ key: 'one', name: '准备', type: 'wait', config: { blockedPolicy: 'wait' } },
        { key: 'two', name: '检查', type: 'wait' }],
      edges: [{ key: 'sequence', from: 'one', to: 'two' }], triggers: [{ key: 'start', type: 'manual' }],
    });
    const original = readWorkflowConfig(database, 'studio-edit-test');
    workflowTransaction(database, () => createStudioEntry(database, { kind: 'workflow-config', id: 'studio-edit-test',
      revision: original.workflow.revision, name: '配置流程新版', objective: '验证', description: '',
      nodes: [{ key: 'one', name: '准备新版', instructions: '只读检查' }],
    }));
    const revised = readWorkflowConfig(database, 'studio-edit-test');
    assert.deepEqual(revised.edges, original.edges);
    assert.deepEqual(revised.triggers, original.triggers);
    assert.equal(revised.workflow.revision, original.workflow.revision + 1);
    assert.deepEqual(JSON.parse(revised.nodes[0].config_json), { blockedPolicy: 'wait', instructions: '只读检查' });

    assert.throws(() => workflowTransaction(database, () => deleteConfiguration(database, 'employee', employee.id)), /为保留现有配置与历史/);
    assert.ok(readStudio(database).people.some(person => person.id === employee.id));
    assert.deepEqual(new Set(bindings()), new Set([initial.id, draft.id]));
    assert.deepEqual(readWorkflowConfig(database, 'studio-edit-test').edges, original.edges);
    workflowTransaction(database, () => createStudioEntry(database, { kind: 'workflow-unlink', id: draft.id, employeeId: employee.id }));
    assert.deepEqual(bindings(), [initial.id]);
    assert.ok(readStudio(database).workflows.some(workflow => workflow.id === draft.id));

    const unused = createStudioEntry(database, { kind: 'employee', name: '未关联员工', responsibility: '验证删除保护', workflows: [], projects: [] });
    workflowTransaction(database, () => deleteConfiguration(database, 'employee', unused.id));
    assert.ok(!readStudio(database).people.some(person => person.id === unused.id));
  } finally { database.close(); }
});

function testWorkspace() {
  const directory = mkdtempSync(testRoot + '/capability-materials-');
  return { directory, database: openDatabase(directory + '/review.sqlite') };
}
test('能力目录介绍完整，修改形成新版本并保留旧版本，删除清理介绍', () => {
  const { database, directory } = testWorkspace();
  try {
    const studio = readStudio(database);
    for (const entry of [...studio.people, ...studio.agents, ...studio.workflows]) {
      for (const key of ['purpose', 'input', 'output', 'method', 'constraints']) assert.ok(entry.profile[key]?.trim(), `${entry.id}:${key}`);
    }
    const agent = studio.agents.find(entry => entry.id === 'eng-requirements-v1');
    database.exec('BEGIN');
    const next = createStudioEntry(database, { kind: 'agent', id: agent.id, name: agent.display_name, role: agent.role,
      instructions: agent.instructions, skills: JSON.parse(agent.skills_json), profile: agent.profile });
    database.exec('COMMIT');
    assert.notEqual(next.id, agent.id);
    assert.deepEqual(readStudio(database).agents.find(entry => entry.id === next.id).profile, agent.profile);
    assert.equal(database.prepare(`SELECT instructions FROM (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') WHERE id=?`).get(agent.id).instructions, agent.instructions);
    database.exec('BEGIN');
    deleteConfiguration(database, 'agent', next.id);
    database.exec('COMMIT');
    assert.equal(database.prepare(`SELECT count(*) AS count FROM (SELECT json_extract(capability_json,'$.id') AS id,json_extract(capability_json,'$.employee_id') AS employee_id,json_extract(capability_json,'$.workflow_version_id') AS workflow_version_id,json_extract(capability_json,'$.agent_version_id') AS agent_version_id,json_extract(capability_json,'$.profile_json') AS profile_json FROM cfg_digital_employee WHERE capability_json IS NOT NULL UNION ALL SELECT json_extract(capability_json,'$.id') AS id,json_extract(capability_json,'$.employee_id') AS employee_id,json_extract(capability_json,'$.workflow_version_id') AS workflow_version_id,json_extract(capability_json,'$.agent_version_id') AS agent_version_id,json_extract(capability_json,'$.profile_json') AS profile_json FROM sys_object_version WHERE capability_json IS NOT NULL) WHERE agent_version_id=?`).get(next.id).count, 0);
    assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { retainTestDatabase(database, directory + '/review.sqlite'); }
});
test('隔离交付的产物与输入分离，跨事项与跨快照不能读取产物', () => {
  const { directory, database: db } = testWorkspace();
  try {
    db.exec("INSERT INTO biz_project(id,name,purpose,owner,rules_json,version,created_at) VALUES('demo','示例','交付验证','local-user','{}',1,1)");
    db.prepare("INSERT INTO biz_resource(id,kind,canonical_uri,local_path,created_at,project_id,purpose,allowed_actions_json) VALUES('folder','directory','demo',?,1,'demo','验证','[]')").run(directory);
    for (const id of ['first','second']) {
      db.prepare("INSERT INTO biz_work_item(id,project_id,title,purpose,scope,owner,status,created_at) VALUES(?,'demo','报告','核对','manual-delegation','local-user','active',1)").run(id);
      queueProjectDelegation(db,id,'demo','核对报告','local-user');
    }
    const run = db.prepare("SELECT id,context_snapshot_id FROM run_execution WHERE work_item_id='first'").get();
    db.prepare(`INSERT INTO run_session(channel,id,created_at,role,work_item_id,step_id,agent_version_id)
      SELECT 'agent','session',1,'specialist','first',id,agent_version_id FROM run_workflow_step WHERE run_id=? AND step_key='specialist'`).run(run.id);
    db.prepare("INSERT INTO run_agent_invocation(id,session_id,context_snapshot_id,status,authorization_json) VALUES('inv','session',?,'completed','{}')").run(run.context_snapshot_id);
    const result = {summary:'检查完成',recommendation:'交付报告',cause:'已核对',limitations:''};
    const file = saveDeliveryFile(directory,run.id,'inv',result);
    db.prepare("INSERT INTO biz_artifact VALUES('report','inv','document','file',?,1,?,?,?)")
      .run(file.sha256,file.path,file.content,file.sha256);
    const manifest = JSON.stringify({result,evidence:[{artifactId:'report'}],sourceEvidence:[
      {id:'input',content:'原始输入'}, {id:'document-report',content:file.content},
    ]});
    db.prepare("INSERT INTO biz_submission(channel,id,work_item_id,subject_version,manifest_json,created_at) VALUES('snapshot','snap','first',1,?,1)").run(manifest);
    const artifact = caseArtifact(db,'first','report','snap');
    assert.equal(hashText(artifact.content),artifact.sha256);
    assert.equal(readFileSync(artifact.path,'utf8'),artifact.content);
    assert.equal(caseArtifact(db,'first','report','other'),null);
    assert.equal(caseArtifact(db,'second','report','snap'),null);
    assert.equal(caseArtifact(db,'second','report'),null);
    const [snapshot] = caseDeliveries(db,'first').snapshots;
    assert.deepEqual(snapshot.sourceEvidence.map(x=>x.id),['input']);
    assert.equal(snapshot.artifacts[0].id,'report');
    assert.equal(db.prepare("SELECT manifest_json FROM biz_submission WHERE id='snap'").get().manifest_json,manifest);
    assert.match(file.content,/^### /);
    assert.throws(()=>saveDeliveryFile(directory,run.id,'inv',result),/EEXIST/);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally { db.close(); }
});
test('实际发现本地技能并读取精确文件，缺失引用不会静默跳过', async () => {
  const workspace = mkdtempSync(join(testRoot, 'skill-discovery-'));
  const directory = join(workspace, '.agents', 'skills', 'discover-work');
  mkdirSync(directory, { recursive: true });
  const source = new URL('../../brush-infrastructure/skills/discover-work/SKILL.md', import.meta.url);
  const path = join(directory, 'SKILL.md');
  copyFileSync(source, path);
  const claudeRoot = join(workspace, '.claude', 'skills', 'discover-work');
  mkdirSync(claudeRoot, { recursive: true });
  const claudePath = join(claudeRoot, 'SKILL.md');
  copyFileSync(source, claudePath);
  const catalog = await discoverSkillMapInstallations([workspace]);
  const skill = catalog.skills.find(entry => entry.path === path && entry.enabled);
  assert.equal(skill?.installation, 'Codex');
  assert.ok(skill);
  assert.deepEqual(catalog.skills.filter(entry => entry.path === claudePath).map(entry => entry.installation), ['Claude']);
  const [loaded] = resolveSkillReferences([skill.path], catalog.skills);
  assert.equal(loaded.content, readFileSync(skill.path, 'utf8'));
  assert.equal(loaded.sha256, hashText(loaded.content));
  assert.throws(() => resolveSkillReferences(['/not-an-installed-skill/SKILL.md'], catalog.skills), /不可用/);
});
