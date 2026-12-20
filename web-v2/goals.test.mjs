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

test('二版目标经本机代理写入隔离工作区，回读版本、记录和推进画布',async t=>{
  const root=mkdtempSync(join(testRoot,'goals-frontend-'));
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
  const url='/api/commands/v2/goals';
  const create={action:'create',operationKey:randomUUID(),reason:'隔离验证',input:{
    subjectType:'global',subjectId:null,purpose:'delivery',contributingProjectRefs:[],dueAt:null,
    title:'检查二版目标页面',objective:'核对目标交互',includes:'目标页面',excludes:'正式工作区',
    deliverable:'验证记录',constraint:'不发起外部执行',criteria:[{required:true,requirement:'画布可读',method:'回读接口',evidence:'节点'}]
  }};
  assert.equal((await call(url,create,'http://127.0.0.1:4318')).status,403);
  const draft=await ok(url,create);
  assert.equal(draft.status,'draft');
  assert.equal((await ok(url,create)).id,draft.id);
  const id=draft.id;
  assert.ok((await ok('/api/v2/goals')).goals.some(goal=>goal.id===id));
  const panorama='/api/goals/'+id+'/panorama';
  assert.equal((await ok(panorama)).status,'draft');
  const confirmed=await ok(url,{action:'confirm',operationKey:randomUUID(),id,expectedRevision:draft.revision,reason:'验证确认'});
  assert.equal(confirmed.status,'confirmed');
  assert.ok((await ok('/api/goals')).goals.some(goal=>goal.id===id));
  assert.equal((await ok('/api/goals/'+id)).goal.id,id);
  assert.ok((await ok(panorama)).nodes.length>0);
  const journal='/goals/'+id+'/journal';
  await ok('/api/commands/v2'+journal,{version:confirmed.version,kind:'discussion',content:'核验上下文',source:'二版页面验收',operationKey:randomUUID(),occurredAt:null});
  assert.ok((await ok('/api/v2'+journal)).context.some(row=>row.content==='核验上下文'));
  assert.ok((await ok('/api/v2/goals/'+id+'/revisions')).revisions.length>0);
});
