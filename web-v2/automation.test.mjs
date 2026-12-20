import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createApplication} from '../server/brush-adaptor/api/http.ts';
import {openDatabase} from '../server/brush-infrastructure/persistence/database.js';
import {testRoot} from '../server/brush-starter/tests/paths.js';
import {frontend} from './server.mjs';

test('二版自动化通过代理新建、修改、暂停、回读和删除，不触发真实调度',async t=>{
  const root=mkdtempSync(join(testRoot,'automation-frontend-'));
  const database=openDatabase(join(root,'everbrush.sqlite'));
  const backend=createApplication({database,root,token:randomUUID()});
  const app=createServer((req,res)=>frontend(req,res,backend.address().port));
  t.after(async()=>{
    for(const server of [app,backend])await new Promise(resolve=>server.close(resolve));
    database.close();
    rmSync(root,{recursive:true,force:true});
  });
  backend.listen(0,'127.0.0.1');await once(backend,'listening');
  app.listen(0,'127.0.0.1');await once(app,'listening');
  const host='127.0.0.1:4397';
  function call(path,body,origin='http://'+host){
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:app.address().port,path,method:body?'POST':'GET',
        headers:{host,origin,'content-type':'application/json'}},async res=>{
        let text='';for await(const chunk of res)text+=chunk;
        resolve({status:res.statusCode,data:JSON.parse(text)});
      });
      req.on('error',reject);
      req.end(body&&JSON.stringify(body));
    });
  }
  async function ok(path,body){
    const {status,data}=await call(path,body);
    assert.ok(status>=200&&status<300,path+' '+JSON.stringify(data.error??data.message));
    return data;
  }
  const projectId=randomUUID();
  database.prepare("INSERT INTO biz_project(id,name,purpose,owner,rules_json,version,created_at) VALUES (?,?,?,?,'{}',1,?)")
    .run(projectId,'计划测试','验证定时任务','local-user',Date.now());
  database.prepare("INSERT INTO biz_resource(id,kind,canonical_uri,local_path,created_at,project_id,purpose,allowed_actions_json) VALUES (?,'directory',?,?,?,?,'测试','[]')")
    .run(randomUUID(),import.meta.url,root,Date.now(),projectId);
  const tasks='/api/scheduled-tasks', command='/api/commands/scheduled-task-';
  const {workflows}=await ok(tasks);
  const workflow=workflows.find(item=>!item.projectId);
  assert.ok(workflow);
  const id=randomUUID();
  const input={id,title:'隔离检查',description:'核对调度时间，不执行任务',projectId,workflowId:workflow.id,frequency:'weekly',weekday:2,timezone:'Asia/Shanghai',localTime:'11:00'};
  assert.equal((await call(command+'create',input,'http://127.0.0.1:4318')).status,403);
  assert.equal((await call(command+'create',{...input,weekday:8})).status,400);
  const created=await ok(command+'create',input);
  assert.equal(created.id,id);
  assert.equal((await ok(command+'create',input)).nextAt,created.nextAt);
  const read=async()=> (await ok(tasks)).tasks.find(item=>item.id===id);
  assert.equal((await read()).enabled,1);
  assert.deepEqual((await ok(tasks+'/'+id+'/runs')).runs,[]);
  await ok(command+'pause',{id});
  await ok(command+'update',{...input,frequency:'daily',localTime:'20:30',timezone:'UTC'});
  const edited=await read();
  assert.equal(edited.enabled,0);
  assert.equal(edited.localTime,'20:30');
  assert.equal(edited.timezone,'UTC');
  assert.equal(edited.weekday,null);
  await ok(command+'delete',{id});
  assert.equal(await read(),undefined);
  assert.equal((await call(tasks+'/'+id+'/runs')).status,404);
});
