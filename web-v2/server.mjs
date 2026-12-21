import {createServer,request} from 'node:http';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';

export const port = Number(process.env.EVERBRUSH_WEB_PORT || process.argv[2] || 4497);
const host='127.0.0.1:'+port;
const projectReads=/^\/api\/(?:projects\/[\w.-]+\/(?:workspace|chat|chat-workflow\/[a-f0-9-]{36}|chat-options|sessions|files)|cases\/[\w.-]+(?:\/deliveries|\/(?:evidence|artifacts)\/[\w.%:-]+)?)$/;
const projectWrites=/^\/api\/commands\/(?:add-project-folder|rename-project|delete-configuration|chat-workflow|project-chat|stop-project-chat|retry-requirement-interruption)$/;
const placementFile=/^\/api\/v2\/learning\/[\w-]+\/file$/;
const knowledgeReads=/^\/api\/studio\/knowledge-cards(?:\/(?:document|usage|sources))?$/;
const knowledgeWrites=/^\/api\/commands\/knowledge-cards(?:\/(?:directory|collect-skill|[a-fA-F0-9-]{36}\/(?:review|close)))?$/;
const skillReads=/^\/api\/studio\/(?:toolbox|skill-map(?:\/[a-f0-9]{64}\/document)?)$/;
const skillWrites=/^\/api\/commands\/(?:skill-map\/(?:sync|translate|[a-f0-9]{64}\/(?:classification|collect|uninstall))|toolbox\/(?:[\w.-]|%3[Aa])+\/(?:review|remove))$/;
const here=name=>new URL(name,import.meta.url);
// 单独构建各菜单，其他页面开发中的编译错误不影响已启用的入口。
const bundles=new Map();
function bundleFor(name){
  if(!bundles.has(name)){
    bundles.set(name,build({entryPoints:[fileURLToPath(here(name+'.tsx'))],outdir:'memory',
      bundle:true,external:['/assets/*'],jsx:'automatic',write:false,minify:true,define:{'process.env.NODE_ENV':'"production"'}})
      .catch(error=>{bundles.delete(name);throw error}));
  }
  return bundles.get(name);
}
const reads=/^\/api\/(project-overview(?:\/preferences)?|overview|cases|scheduled-tasks(?:\/[a-f0-9-]{36}\/runs)?|v2\/(attention|learning|issues|signal-configuration|signals(?:\/[\w.-]+)?|panorama(?:\/[\w-]+)?))$/;
const writes=new Set(['v2/execution','v2/learning','accept','answer-work-review','reply-requirement-clarification','configured-workflow-approval','remove-attention-card'].map(name=>'/api/commands/'+name));
const goalReads=/^\/api\/(?:goals(?:\/[\w-]+(?:\/panorama|\/artifacts\/[\w-]+)?)?|v2\/goals(?:\/[\w-]+\/(?:journal|revisions))?)$/;
const goalWrites=/^\/api\/commands\/(?:goal|v2\/goals(?:\/[\w-]+\/journal)?|return-delivery|retry-execution|meeting-to-goal)$/;
const files=new Map([['/','index.html'],['/canvas','canvas.html'],...['shell.js','commands.js','desktop.css','now.css','now.js'].map(f=>['/'+f,f]),
  ...['employee-avatars.webp','brand-touch.webp'].map(f=>['/assets/'+f,'../assets/'+f])]);
const types={html:'text/html',js:'text/javascript',css:'text/css',webp:'image/webp'};
files.set('/assets/assistant-favicon.webp','../assets/assistant-favicon.webp');
files.set('/favicon.ico','../assets/assistant-favicon.webp');
files.set('/goals','goals.html');
files.set('/theme.css','theme.css');
writes.add('/api/commands/v2/goals/preview');
writes.add('/api/commands/v2/work-preview');
files.set('/requirements','requirements.html');
files.set('/runs','runs.html');
files.set('/signals','signals.html');
for (const action of ['v2/signals','dismiss-signal','delete-queue-entry']) writes.add('/api/commands/'+action);
files.set('/issues','issues.html');
files.set('/automation','automation.html');
for(const action of ['create','update','pause','delete'])writes.add('/api/commands/scheduled-task-'+action);
const requirementReads=/^\/api\/v2\/requirements(?:\/[\w-]+\/workspace)?$/;
const requirementWrites=/^\/api\/commands\/v2\/requirements(?:\/[\w-]+\/(?:chat|documents(?:\/[\w-]+\/sync)?))?$/;
files.set('/skills','skills.html');
files.set('/knowledge','knowledge.html');
for(const section of ['', '/appearance','/model','/knowledge','/health','/integrations','/signal-ingestion'])files.set('/settings'+section,'settings.html');
const settingsReads=/^\/api\/(?:health|personal\/knowledge(?:-entries)?|settings\/(?:default-model|chat-models|personal-knowledge)|v2\/signal-configuration\/(?:(?:sources|subscriptions)\/[\w.-]+\/revisions|operations\/[\w-]+))$/;
for(const action of ['default-model','personal-knowledge-settings','v2/signal-configuration','choose-knowledge-directory'])writes.add('/api/commands/'+action);
files.set('/people','people.html');
const employeeReads=/^\/api\/(?:studio(?:\/employees\/[\w.-]+\/(?:documents|files(?:\/[a-f0-9]{64})?)|\/skills(?:\/document)?)?|v2\/skills(?:\/[\w.-]+\/document)?|projects\/[\w.-]+\/(?:knowledge|knowledge-entries))$/;
const employeeWrites=/^\/api\/commands\/(?:register-studio|v2\/(?:employee-skills|skills)|employees\/[\w.-]+\/documents)$/;
files.set('/spaces','spaces.html');
writes.add('/api/commands/choose-project-directory');
files.set('/memory','memory.html');
files.set('/project-overview','overview.html');
for (const action of ['project-overview-preference','project-overview-import-preferences','delegate']) writes.add('/api/commands/'+action);
const evolutionReads=/^\/api\/evolution\/(workbench|candidates)$/;
const evolutionWrites=/^\/api\/commands\/evolution-(preview|confirm|discuss|decide|dispatch|change)$/;

export async function frontend(req,res,backendPort=4418){
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'; form-action 'none'; base-uri 'none'; object-src 'none'");
  function send(status,body='{}',type='application/json'){
    if(res.headersSent)return res.destroy();
    res.writeHead(status,{'Content-Type':type+'; charset=utf-8'});res.end(body);
  }
  const origin=req.headers.origin,site=req.headers['sec-fetch-site'];
  if(req.headers.host!==host||origin&&origin!=='http://'+host)return send(403);
  const path=req.url.split('?')[0];
  const post=req.method==='POST';
  let validatedBody;
  if(post){
    const allowedType=/^application\/json(;|$)/i;
    if((!writes.has(path)&&!goalWrites.test(path)&&!skillWrites.test(path)&&!requirementWrites.test(path)&&!knowledgeWrites.test(path)&&!employeeWrites.test(path)&&!evolutionWrites.test(path)&&!projectWrites.test(path))||!origin||site&&site!=='same-origin'||!allowedType.test(req.headers['content-type']||''))return send(403);
    if(path==='/api/commands/choose-knowledge-directory'||path==='/api/commands/choose-project-directory'){
      if(process.platform!=='darwin')return send(400,JSON.stringify({message:'当前系统请使用自定义路径。'}));
      const prompt=path.endsWith('project-directory')?'选择本地项目目录':'选择个人知识库目录';
      return execFile('/usr/bin/osascript',['-e','POSIX path of (choose folder with prompt "'+prompt+'")'],{timeout:120000},(error,out,err)=>{
        if(error&&!err.includes('(-128)'))return send(500,JSON.stringify({message:'未能打开目录选择器，可使用自定义路径。'}));
        send(200,JSON.stringify({location:error?'':out.trimEnd()}));
      });
    }
    if(path==='/api/commands/personal-knowledge-settings'){
      try{
        let body='';
        req.setEncoding('utf8');
        for await(const chunk of req){body+=chunk;if(body.length>8192)return send(413)}
        const {provider,location}=JSON.parse(body);
        if(provider!=='local'||typeof location!=='string')return send(400,JSON.stringify({message:'请选择本地目录。'}));
        validatedBody=JSON.stringify({provider,location});
      }catch{return send(400)}
    }
    if(path==='/api/commands/delete-configuration'){
      try{
        let body='';
        for await(const chunk of req){body+=chunk;if(body.length>2048)return send(413)}
        const {kind,id}=JSON.parse(body);
        if(!['project','employee'].includes(kind)||typeof id!=='string')return send(403);
        validatedBody=JSON.stringify({kind,id});
      }catch{return send(400)}
    }
  }else if(req.method!=='GET')return send(405);
  else if(path==='/api/settings/model-options'){
    try{
      const {models}=JSON.parse(readFileSync(join(process.env.CODEX_HOME||join(homedir(),'.codex'),'models_cache.json'),'utf8'));
      return send(200,JSON.stringify(models.filter(m=>m.visibility==='list'&&typeof m.slug==='string').map(m=>m.slug)));
    }catch{return send(503,JSON.stringify({message:'无法读取 Codex 模型列表，可使用当前模型或自定义 ID。'}))}
  }
  else if(!settingsReads.test(path)&&!reads.test(path)&&!goalReads.test(path)&&!skillReads.test(path)&&!requirementReads.test(path)&&!knowledgeReads.test(path)&&!placementFile.test(path)&&!employeeReads.test(path)&&!evolutionReads.test(path)&&!projectReads.test(path)){
    const file=files.get(path);
    const entry=/^\/(canvas|queue|people|goals|requirements|issues|automation|skills|knowledge|spaces|memory|overview|orca|settings)\.(js|css)$/.exec(path);
    let output;
    if(entry){
      try{output=(await bundleFor(entry[1])).outputFiles.find(f=>f.path.endsWith(path))}
      catch{return send(500)}
    }
    if(!file&&!output)return send(404);
    try{
      if(file?.endsWith('.html')){
        const page=readFileSync(here(file),'utf8');
        return send(200,page.replace('</title>','</title><link rel="icon" type="image/webp" sizes="64x64" href="/assets/assistant-favicon.webp">'),types.html);
      }
      return send(200,output?.contents??readFileSync(here(file)),types[(file||path).split('.').pop()])
    }
    catch{return send(500)}
  }
  const headers={host};
  const translating=path==='/api/commands/skill-map/translate';
  if(translating)headers.accept='application/x-ndjson';
  if(post)Object.assign(headers,{origin,'content-type':'application/json','sec-fetch-site':site||'same-origin'});
  const proxy=request({hostname:'127.0.0.1',port:backendPort,path:req.url,method:req.method,headers},upstream=>{
    const mime=upstream.headers['content-type']?.split(';')[0].trim();
    if(mime!=='application/json'&&!(translating&&mime==='application/x-ndjson')&&!(placementFile.test(path)&&mime==='text/plain')){upstream.resume();return send(502)}
    res.writeHead(upstream.statusCode,{'Content-Type':mime+'; charset=utf-8'});
    upstream.on('error',()=>res.destroy()).pipe(res);
  });
  proxy.setTimeout(translating||path==='/api/commands/knowledge-cards/collect-skill'?300000:90000,()=>proxy.destroy());
  proxy.on('error',()=>send(502));
  req.on('aborted',()=>proxy.destroy());
  if(post&&!validatedBody)req.pipe(proxy);else proxy.end(validatedBody);
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  createServer((req,res)=>frontend(req,res,Number(process.env.PORT||4418))).listen(port,'127.0.0.1',()=>console.log('http://'+host));
}
