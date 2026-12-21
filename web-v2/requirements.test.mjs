import {build} from 'esbuild';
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
import {frontend, port} from './server.mjs';
import {readBackRequirement} from '../server/brush-adaptor/api/requirement/extensions.ts';

test('需求回读没有扩展时不影响聊天，扩展加载失败时给出恢复提示',async()=>{
  const key='EVERBRUSH_REQUIREMENT_EXTENSION';
  const previous=process.env[key];
  try {
    delete process.env[key];
    assert.equal(await readBackRequirement('project','requirement'),'');
    process.env[key]=join(testRoot,randomUUID()+'.mjs');
    assert.match(await readBackRequirement('project','requirement'),/不要重复提交/);
  } finally {
    if(previous===undefined)delete process.env[key];
    else process.env[key]=previous;
  }
});

test('需求独立入口加载画布平移与连线样式', async () => {
  const result = await build({
    entryPoints: ['web-v2/requirements.tsx'], outdir: 'memory', bundle: true,
    jsx: 'automatic', write: false, minify: true, external: ['/assets/*'],
  });
  const css = result.outputFiles.find(file => file.path.endsWith('requirements.css')).text;
  assert.match(css, /\.react-flow__pane\{[^}]*touch-action:none/);
  assert.match(css, /\.react-flow__viewport\{[^}]*pointer-events:none/);
  assert.match(css, /\.react-flow__edges\{[^}]*position:absolute/);
});

test('二版需求通过本机代理验证版本冲突、文档、归档和删除',async t=>{
  const root=mkdtempSync(join(testRoot,'requirements-frontend-'));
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
  const host='127.0.0.1:'+port;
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
  database.prepare("INSERT INTO biz_project(id,name,purpose,owner,rules_json,version,archived_at,created_at) VALUES (?,?,?,?,'{}',1,NULL,?)")
    .run(projectId,'隔离项目','核验需求页面','local-user',Date.now());
  const url='/api/commands/v2/requirements';
  const sync='/api/commands/v2/requirement-sync';
  // The public app has no external requirement synchronizer.
  assert.equal((await call(sync,{action:'enable'})).status,403);
  assert.equal((await call(sync,{action:'import',operationKey:randomUUID()})).status,403);
  assert.equal((await call(sync,{action:'install'},'https://example.org')).status,403);
  assert.equal((await call('/api/commands/v2/work-preview',{kind:'employee',messages:[]})).status,400);
  assert.equal((await call('/api/commands/v2/work-preview',{kind:'triage',messages:[' ']})).status,400);
  const read='/api/v2/requirements';
  const create={operationKey:randomUUID(),action:'create',title:'验证需求页面',scope:'不启动外部执行',projectId,workIds:[]};
  assert.equal((await call(url,create,'http://127.0.0.1:4318')).status,403);
  const {id,revision}=await ok(url,create);
  assert.equal((await ok(url,create)).id,id);
  const edit={...create,id,expectedRevision:revision,operationKey:randomUUID(),action:'update',title:'验证文档回读'};
  const saved=await ok(url,edit);
  assert.equal((await call(url,{...edit,operationKey:randomUUID()})).status,409);
  const doc={id:randomUUID(),title:'范围',kind:'产品文档',url:'',content:'只验证需求工作区'};
  await ok(url+'/'+id+'/documents',doc);
  await ok(url+'/'+id+'/documents',doc);
  const workspace=await ok(read+'/'+id+'/workspace');
  assert.equal(workspace.documents.length,1);
  assert.equal(workspace.documents[0].content,doc.content);
  assert.equal((await call(url+'/'+id+'/chat',{id:randomUUID(),message:''})).status,400);
  const chat=await call(url+'/'+id+'/chat',{id:randomUUID(),action:'chat',message:'核对当前需求',model:null});
  assert.match(chat.data.error.message,/所选模型不可用/);
  const retired = await call(url+'/'+id+'/chat',{id:randomUUID(),action:'release',message:'检查已移除的快捷操作'});
  assert.equal(retired.status,400);
  assert.match(retired.data.error.message,/不支持此需求操作/);
  await ok(url,{action:'archive',id,expectedRevision:saved.revision,operationKey:randomUUID()});
  const archived=(await ok(read+'?view=all')).requirements.find(r=>r.id===id);
  assert.ok(archived.archived);
  await ok(url,{action:'delete',id,expectedRevision:archived.revision,operationKey:randomUUID()});
  assert.equal((await call(read+'/'+id+'/workspace')).status,404);
});
