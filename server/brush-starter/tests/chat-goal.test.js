import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { createApplication } from '../../brush-adaptor/api/http';

test('聊天确认后分派并完成目标工作流，重试不重复创建', async () => {
  const database = openDatabase(':memory:');
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const server = createApplication({ database, root, token: randomBytes(32).toString('hex') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = payload => fetch(base + '/api/commands/chat-goal', {
    method: 'POST', headers: { origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const input = { requestId: randomUUID(), projectId: 'ai-work-os', confirmed: true,
    title: '验收小刷子目标创建', requirement: '从聊天回执打开目标并核对完成条件' };
  try {
    database.prepare(`INSERT INTO biz_project(id,name,purpose,owner,rules_json,version,archived_at,created_at) VALUES (?,?,?,?,?,1,NULL,?)`)
      .run(input.projectId, 'AI Work OS', '验证目标工作流', 'local-user', '{}', Date.now());
    assert.equal((await send({ ...input, confirmed: false })).status, 409);
    assert.equal((await send({ ...input, requirement: ' ' })).status, 409);
    assert.equal((await send({ ...input, projectId: 'missing' })).status, 409);
    database.prepare("UPDATE cfg_digital_employee SET enabled=0 WHERE id='work-manager'").run();
    assert.equal((await send(input)).status, 409);
    assert.equal(database.prepare("SELECT count(*) AS count FROM biz_goal").get().count, 0);
    assert.equal(database.prepare(`SELECT count(*) AS count FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL)`).get().count, 0);
    database.prepare("UPDATE cfg_digital_employee SET enabled=1 WHERE id='work-manager'").run();
    const response = await send(input);
    assert.equal(response.status, 200);
    const receipt = await response.json();
    assert.equal(database.prepare(`SELECT reference FROM (SELECT o.id AS goal_id,json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.reference') AS reference,json_extract(j.value,'$.label') AS label FROM biz_goal o,json_each(o.contexts_json) j WHERE 1 AND json_extract(j.value,'$._type')='reference') WHERE goal_id=? AND kind='project'`).get(receipt.id).reference,input.projectId);
    assert.deepEqual(await (await send(input)).json(), receipt);
    assert.equal((await send({ ...input, title: '修改目标' })).status, 409);
    assert.equal((await fetch(base + '/api/goals/' + receipt.id)).status, 200);
    assert.equal(database.prepare("SELECT count(*) AS count FROM biz_goal").get().count, 1);
    assert.equal(database.prepare("SELECT requirement FROM biz_criterion WHERE goal_id=?").get(receipt.id).requirement, input.requirement);
    assert.deepEqual({ ...database.prepare(`SELECT r.status,r.workflow_version_id,a.employee_id,s.executor_kind
      FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r JOIN biz_assignment a ON a.id=r.assignment_id JOIN run_workflow_step s ON s.run_id=r.id WHERE r.id=?`).get(receipt.runId) },
    { status: 'succeeded', workflow_version_id: 'chat-goal-v1', employee_id: 'work-manager', executor_kind: 'system' });
    const command = (name, body) => fetch(base+'/api/commands/'+name, {
      method:'POST',headers:{origin:base,'Content-Type':'application/json'},body:JSON.stringify(body),
    });
    const folder = await command('add-project-folder',{name:'个人网站',path:root,defaultEmployeeId:'content-operations'});
    assert.equal(folder.status,201);
    const {id:projectId} = await folder.json();
    const task = {requestId:randomUUID(),projectId,description:'核对文集入口'};
    assert.equal((await command('delegate',task)).status,200);
    assert.equal(database.prepare("SELECT employee_id FROM biz_assignment WHERE work_item_id=?").get(task.requestId).employee_id,'content-operations');
    assert.equal((await command('delegate',task)).status,200);
    assert.equal(database.prepare(`SELECT count(*) n FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) WHERE work_item_id=?`).get(task.requestId).n,1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    database.close();
  }
});
