import {mkdirSync,copyFileSync,readFileSync,realpathSync,existsSync} from 'node:fs';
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


test('技能清单和大盘通过第二版代理读写隔离工作区',async t=>{
  const root=realpathSync(mkdtempSync(join(testRoot,'skills-frontend-')));
  const cwd=process.cwd(),home=process.env.HOME;
  const directory=join(root,'.agents','skills','goal-observer');
  mkdirSync(directory,{recursive:true});
  const file=join(directory,'SKILL.md');
  copyFileSync(join(cwd,'.agents/skills/goal-observer/SKILL.md'),file);
  process.env.HOME=root;
  process.chdir(root);
  t.after(()=>{process.chdir(cwd);process.env.HOME=home});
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

  const map='/api/studio/skill-map',command='/api/commands/skill-map/';
  assert.equal((await call(command+'sync',{},'http://127.0.0.1:4318')).status,403);
  const snapshot=await ok(command+'sync',{});
  const skill=snapshot.skills.find(s=>s.path===file);
  assert.ok(skill,JSON.stringify(snapshot.errors));
  const action=command+skill.id+'/';
  assert.equal((await ok(map+'/'+skill.id+'/document')).content,readFileSync(file,'utf8'));
  assert.equal((await call(command+'translate',{id:'invalid'})).status,422);
  await ok(action+'classification',{domain:'软件工程验收',stages:['评审与验证']});
  assert.equal((await ok(map)).skills.find(s=>s.id===skill.id).domain,'软件工程验收');
  const {toolboxId}=await ok(action+'collect',{});
  const toolbox='/api/commands/toolbox/'+encodeURIComponent(toolboxId);
  const read=async()=>(await ok('/api/studio/toolbox')).find(t=>t.id===toolboxId);
  assert.equal((await read()).review,'collected');
  await ok(toolbox+'/review',{decision:'accepted'});
  assert.equal((await read()).review,'accepted');
  await ok(toolbox+'/remove',{});
  assert.ok(!(await read())?.review);
  assert.ok(existsSync(file));
  assert.equal((await call(action+'uninstall',{path:file})).status,400);
  await ok(action+'uninstall',{path:file,confirmed:true});
  assert.ok(!existsSync(file));
});
