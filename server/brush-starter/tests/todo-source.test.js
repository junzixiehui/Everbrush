import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../../brush-adaptor/api/http.ts';
import { collectTodos, todoSignal } from '../../brush-engine/signal/ingress/todo-source.js';
import { openDatabase } from '../../brush-infrastructure/persistence/database.js';
import { registerTodoSource } from '../../brush-infrastructure/persistence/todo-source.js';

test('待办扩展分页、跨页合并、指定项和异常回执', async () => {
  const options = {
    provider: 'demo', batchId: 'batch',
    readPage: cursor => cursor
      ? { items: [{id:'a',title:'A2'},{id:'b',title:'B'}], hasMore:false }
      : { items: [{id:'a',title:'A'}], hasMore:true, nextCursor:'next' },
    deliver: signal => ({ signalId: signal.messageId, duplicate:false }),
  };
  assert.deepEqual((await collectTodos(options)).map(x => x.signalId), ['demo:a','demo:b']);
  assert.equal((await collectTodos({...options,selectedId:'b'})).length,1);
  await assert.rejects(collectTodos({...options,selectedId:'c'}),/未找到/);
  await assert.rejects(collectTodos({...options,readPage:()=>options.readPage()}),/游标/);
  await assert.rejects(collectTodos({...options,deliver:()=>({})}),/回执/);
});

test('待办经鉴权接入、按来源去重、仅首次进入路由，登记不覆盖停用状态', async t => {
  const database = openDatabase(':memory:');
  const token = randomUUID();
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const server = createApplication({ database, token, root });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    database.close();
  });
  database.exec("DELETE FROM sys_object_version WHERE object_type='signal_source' AND object_id='system:connected@1'");
  registerTodoSource(database);
  registerTodoSource(database);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const post = (signal, secret=token) => fetch('http://127.0.0.1:'+server.address().port+'/api/signals/webhook', {
    method:'POST', headers:{ authorization:'Bearer '+secret,'content-type':'application/json' }, body:JSON.stringify(signal),
  });
  const item = {id:'1',title:'评审发布说明'};
  const signal = todoSignal('demo', item, 'batch');
  assert.equal((await post(signal,'wrong')).status,401);
  assert.equal((await post({...signal,externalSourceId:'other'})).status,400);
  const response = await post(signal);
  assert.equal(response.status,202);
  const first = await response.json();
  assert.equal(first.duplicate,false);
  const retry = await (await post({...signal,content:'补充内容',taskId:'next'})).json();
  assert.deepEqual(retry,{...first,duplicate:true});
  const other = await (await post(todoSignal('other',item,'batch'))).json();
  assert.equal(other.duplicate,false);
  assert.notEqual(first.signalId,other.signalId);
  assert.equal(database.prepare("SELECT count(*) n FROM log_timeline WHERE type='signal.routing.requested'").get().n,2);
  assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(),[]);
  database.exec("UPDATE cfg_signal_source SET enabled=0 WHERE id='inbox-todo'");
  assert.throws(()=>registerTodoSource(database),/停用/);
});
