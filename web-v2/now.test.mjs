import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {frontend} from './server.mjs';

const command=runInNewContext(readFileSync(new URL('commands.js',import.meta.url),'utf8')+'\nbuildCommand',{crypto});
test('只有等待人工处理的信号可以关闭，提交原信号编号',()=>{
  const raw={id:crypto.randomUUID(),routing_outcome:'human',status:'needs_input'};
  const close=()=>command({kind:'signal',raw},'close-signal',{});
  const [path,body]=close();
  assert.equal(path,'dismiss-signal');
  assert.equal(body.signalId,raw.id);
  raw.status='linked';
  assert.throws(close,/状态已变化/);
  raw.status='needs_input';
  raw.routing_outcome='technical';
  assert.throws(close,/状态已变化/);
});
test('验收与退回携带交付版本，重试复用原操作标识',()=>{
  const row={kind:'execution',raw:{kind:'acceptance',work:{id:'work',revision:7,delivery:{version:2}}}};
  const submit=()=>command(row,'submit',{content:'通过'})[1];
  const approved=submit();
  assert.equal(approved.action,'accept');
  assert.equal(approved.deliveryVersion,2);
  assert.equal(approved.expectedRevision,7);
  assert.equal(submit().operationKey,approved.operationKey);
  assert.throws(()=>command(row,'return',{content:'补充'}),/修复/);
  const repair=command(row,'return',{content:'补充',repair:'task'})[1];
  assert.equal(repair.jobId,'task');
  assert.equal(repair.action,'return_delivery');
  assert.notEqual(repair.operationKey,approved.operationKey);
});
test('不同事项使用各自的命令和标识',()=>{
  const raw={id:'case',revision:4,version:3,attention_id:'attention'};
  const data={content:'内容'};
  for(const [kind,url,key,value] of [
    ['case','accept','attentionId','attention'],['clarification','reply-requirement-clarification','revision',4],
    ['review','answer-work-review','version',3],['workflow','configured-workflow-approval','choice','next']
  ]){
    const [name,body]=command({kind,raw:{...raw,choices:[{key:'next',effect:'continue'}]}},'submit',{...data,choice:'next'});
    assert.equal(name,url);assert.equal(body[key],value);
  }
  assert.equal(command({raw,key:'attention'},'remove',{})[1].id,'attention');
  for(const action of ['approve','dismiss','retry']){
    const [name,body]=command({raw,kind:'learning'},action,{scope:'project'});
    assert.equal(name,'v2/learning');assert.equal(body.action,action);
    assert.equal(body.scope,action==='approve'?'project':undefined);
  }
});
test('本机代理只允许同源 JSON 命令，使用隔离服务核对请求和冲突响应',async t=>{
  const calls=[];
  const backend=createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    calls.push({url:req.url,origin:req.headers.origin,host:req.headers.host,body:JSON.parse(body)});
    res.writeHead(409,{'content-type':'application/json'});res.end('{"error":{"message":"版本变化"}}');
  });
  backend.listen(0,'127.0.0.1');await once(backend,'listening');
  const app=createServer((req,res)=>frontend(req,res,backend.address().port));
  app.listen(0,'127.0.0.1');await once(app,'listening');
  t.after(()=>{app.close();backend.close()});
  const host='127.0.0.1:4397',origin='http://'+host;
  function post(name,source=origin){
    return new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:app.address().port,path:'/api/commands/'+name,method:'POST',
        headers:{host,origin:source,'content-type':'application/json'}},res=>{res.resume();resolve(res.statusCode)});
      req.on('error',reject);req.end('{"id":"fixture"}');
    });
  }
  assert.equal(await post('accept','http://127.0.0.1:4318'),403);
  assert.equal(await post('accept',''),403);
  assert.equal(await post('unknown'),403);
  assert.equal(await post('v2/execution'),409);
  assert.deepEqual(calls,[{url:'/api/commands/v2/execution',host,origin,body:{id:'fixture'}}]);
});
