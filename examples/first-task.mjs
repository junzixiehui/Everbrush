import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApplication } from '../server/brush-adaptor/api/http.ts';
import { openDatabase } from '../server/brush-infrastructure/persistence/database.js';
import { createUnifiedStorage } from '../server/brush-infrastructure/persistence/sqlite/storage.ts';
import { DiagnosisRunner } from '../server/brush-engine/execution/diagnosis/diagnosis-runner.js';
import { requireAgentConsent } from '../server/brush-infrastructure/outadaptor/runtime/codex-client.js';

requireAgentConsent('turn/start');
const model = process.env.EVERBRUSH_EXAMPLE_MODEL;
if (!model) throw Error('Set EVERBRUSH_EXAMPLE_MODEL to an available Codex model');
const root = mkdtempSync(resolve('example-workspace-'));
const database = openDatabase(resolve(root,'demo.sqlite'));
const storage = createUnifiedStorage(database);
const runner = new DiagnosisRunner(database,root,storage);
const server = createApplication({ database,root,token:randomUUID(),v2Storage:storage });
try {
  database.prepare('UPDATE sys_setting SET default_model=? WHERE id=1').run(model);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin = 'http://127.0.0.1:'+server.address().port;
  async function command(name,body) {
    const response=await fetch(origin+'/api/commands/'+name,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    if(!response.ok) throw Error(name+' '+response.status+' '+result.message);
    return result;
  }
  const project=await command('add-project-folder',{name:'发布说明示例',path:root});
  const requestId=randomUUID();
  await command('delegate',{requestId,projectId:project.id,description:'仅根据以下文字写一条简短发布说明，保留代号 LIME-42：已支持离线查看。无需调用任何工具，不访问文件或网络，不执行发布。'});
  await runner.tick();
  const run=database.prepare('SELECT status,error,result_json FROM run_diagnosis WHERE work_item_id=?').get(requestId);
  if(run?.status!=='completed') throw Error(run?.error||'No completed run');
  const result=JSON.parse(run.result_json);
  if(!result.recommendation?.includes('LIME-42')) throw Error('Missing release ID in delivery');
  const receipt=database.prepare("SELECT model,sandbox,state FROM run_runtime_binding WHERE binding_kind='weekly'").get();
  if(receipt?.model!==model || receipt.sandbox!=='danger-full-access' || receipt.state!=='idle') throw Error('Runtime mismatch');
  const work=database.prepare('SELECT status FROM biz_work_item WHERE id=?').get(requestId);
  const delivered=database.prepare("SELECT count(*) n FROM biz_submission WHERE channel='snapshot' AND work_item_id=?").get(requestId);
  if(work?.status !== 'completed' || !delivered.n) throw Error('Missing delivery snapshot');
  console.log({model,permission:receipt.sandbox,task:work.status,delivery:result.recommendation,workspace:root});
} finally {
  runner.close();
  await new Promise(done=>server.close(done));
  storage.close();
  database.close();
}
