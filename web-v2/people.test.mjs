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
import {workflowLayout} from './modules/workflow/workflow-layout.ts';
import {frontend} from './server.mjs';

test('数字员工目录、绑定、文件版本及删除范围',async t=>{
  const root=mkdtempSync(join(testRoot,'people-frontend-'));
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
        resolve({status:res.statusCode,data:text && JSON.parse(text)});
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
  const register='/api/commands/register-studio';
  const studio='/api/studio';
  const profile={purpose:'核对目录',input:'测试数据',output:'核对报告',method:'比对',constraints:'隔离测试'};
  const employee={kind:'employee',name:'测试员工',profile,responsibility:profile.purpose,output:profile.output,projects:[],workflows:[]};
  assert.equal((await call(register,employee,'https://example.org')).status,403);
  const {id}=await ok(register,employee);
  const read=async()=> (await ok(studio)).people.find(p=>p.id===id);
  assert.equal((await read()).name,employee.name);
  await ok(register,{...employee,id,name:'更新员工'});
  assert.equal((await read()).name,'更新员工');
  const docs='/employees/'+id+'/documents';
  const doc=studio+docs+'?file=AGENT.md';
  const write={file:'AGENT.md',version:(await ok(doc)).version,content:'# 指令'};
  await ok('/api/commands'+docs,write);
  assert.equal((await ok(doc)).content,write.content);
  assert.equal((await call('/api/commands'+docs,write)).status,409);
  const flow=(await ok(studio)).configuredWorkflows[0].workflow;
  const link={kind:'workflow-link',employeeId:id,id:flow.id,configured:true};
  const linked=async()=> (await ok(studio)).employeeWorkflowConfigs.some(c=>c.employee_id===id && c.workflow_id===flow.id);
  await ok(register,link);
  assert.equal(await linked(),true);
  await ok(register,{...link,kind:'workflow-unlink'});
  assert.equal(await linked(),false);
  database.prepare("INSERT INTO cfg_skill(id,path,name,description,version,scope,sha256,enabled,revision,updated_at) VALUES('s',?,'read','','1','project',?,1,1,1)").run(join(root,'SKILL.md'),'a'.repeat(64));
  const skill=(await ok('/api/v2/skills')).skills[0];
  assert.ok(skill);
  for (const bind of [true,false]){
    await ok('/api/commands/v2/employee-skills',{employeeId:id,skillId:skill.id,bind});
    assert.equal(JSON.parse((await read()).skill_ids).includes(skill.id),bind);
  }
  const remove='/api/commands/delete-configuration';
  assert.equal((await call(remove,{kind:'agent',id})).status,403);
  await ok(remove,{kind:'employee',id});
  assert.equal(await read(),undefined);
});

test('工作流按可用宽度折返，短流程收紧，分支保留汇合关系',()=>{
  const nodes=Array.from({length:7},(_,i)=>({id:String(i),title:'阶段'+i,kind:'步骤',status:'definition',statusLabel:'Agent'}));
  const edges=nodes.slice(1).map((node,i)=>({from:nodes[i].id,to:node.id}));
  for (const [width,count] of [[300,1],[350,2],[460,2],[760,3],[1280,4]]){
    const {positions,columns}=workflowLayout({nodes:[...nodes].reverse(),edges},width);
    assert.equal(columns,count);
    assert.deepEqual(positions.map(item=>item.node.id),nodes.map(n=>n.id));
    for (let i=1;i<positions.length;i++){
      const a=positions[i-1].position,b=positions[i].position;
      if(i%columns===0){assert.equal(a.x,b.x);assert.ok(b.y>a.y)}
      else {assert.equal(a.y,b.y);assert.equal(Math.sign(b.x-a.x),Math.floor(i/columns)%2?-1:1)}
    }
  }
  assert.ok(workflowLayout({nodes:nodes.slice(0,1),edges:[]},500).height<200);
  const branch=workflowLayout({nodes:nodes.slice(0,4),edges:[['0','1'],['0','2'],['1','3'],['2','3']].map(([from,to])=>({from,to}))},720);
  const [first,left,right,last]=branch.positions.map(item=>item.position);
  assert.equal(left.y,right.y);
  assert.ok(left.x<right.x && first.y<left.y && last.y>right.y);
  assert.match(workflowLayout({nodes,edges:[...edges,{from:'6',to:'0'}]},720).error,/循环/);
});
