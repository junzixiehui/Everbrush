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

test('任务和信号代理读取目录、提交信号、去重与详情回读',async t=>{
  const root=mkdtempSync(join(testRoot,'queue-frontend-'));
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
  assert.ok(Array.isArray(await ok('/api/cases')));
  assert.ok(Array.isArray((await ok('/api/overview')).signals));
  assert.ok(Array.isArray((await ok('/api/v2/panorama')).inputs));
  const config=await ok('/api/v2/signal-configuration');
  const integration=config.catalog.integrations.find(item=>item.receiveModes.includes('manual'));
  const {sourceType,connectorRef,adapterRef,systemKey,namespaceKey,resourceType,resourceIds,eventTypes}=integration;
  const base='http://127.0.0.1:'+backend.address().port;
  async function configure(body){
    const response=await fetch(base+'/api/commands/v2/signal-configuration',{method:'POST',headers:{origin:base,'content-type':'application/json'},
      body:JSON.stringify({operationKey:randomUUID(),kind:'sources',...body})});
    assert.equal(response.status,200);
    return (await response.json()).record;
  }
  const source=await configure({action:'create',input:{name:'隔离验收来源',sourceType,connectorRef,adapterRef,receiveMode:'manual',
    ingestionMode:'live',listenScope:{systemKey,namespaceKey,resourceType,resourceIds,eventTypes},credentialRef:null,collectionSkillRef:null,projectHints:[]}});
  await configure({action:'enable',id:source.id,expectedRevision:1});
  const url='/api/commands/v2/signals';
  const payload={sourceId:source.id,submissionKey:randomUUID(),text:'仅保存这条测试信号'};
  assert.equal((await call(url,payload,'https://example.org')).status,403);
  const {signalId}=await ok(url,payload);
  assert.equal((await ok(url,payload)).signalId,signalId);
  const feed=await ok('/api/v2/signals?before=0&limit=50');
  assert.equal(feed.signals.filter(item=>item.id===signalId).length,1);
  assert.equal((await ok('/api/v2/signals/'+signalId)).signal.content.text,payload.text);
  assert.equal((await call('/api/commands/delete-queue-entry',{kind:'signal',id:signalId},'https://example.org')).status,403);
});
