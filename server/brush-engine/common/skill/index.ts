import type { DatabaseSync } from 'node:sqlite';
import { createHash,randomUUID } from 'node:crypto';
import { canonicalize } from 'json-canonicalize';
import { emit } from '../../../brush-infrastructure/events/record.js';
import type {V2Storage} from '../../../brush-infrastructure/persistence/sqlite/storage';
import {resolveDependencies} from '../../../brush-domain/employee/service/SkillDependencies';
import { skillGraph,fileChecksum,recordOffer,hasBinding } from '../../../brush-infrastructure/skills/registry';

export * from '../../../brush-infrastructure/skills/registry';
export * from '../../../brush-infrastructure/skills/local-skills';

export function employeeSkillDescriptors(storage:V2Storage,employeeId:string,invocationId?:string) {
  return storage.withDatabase(database=>verifiedSkillDescriptors(database,employeeId,invocationId));
}

export function verifiedSkillDescriptors(database:DatabaseSync,employeeId:string,invocationId?:string) {
  const {rows,roots,edges,byId}=skillGraph(database,employeeId);
  if (!rows.length) throw Error('数字员工尚未绑定技能，请在员工技能页配置。');
  const {available,issues}=resolveDependencies(roots,byId,edges,fileChecksum);
  const descriptors=rows.filter(row=>available.has(String(row.id))).map(row=>{
    return {id:row.id,name:row.name,description:row.description,path:row.path,version:row.version,sha256:row.sha256};
  });
  if (invocationId) recordOffer(database,employeeId,invocationId,descriptors);
  return Object.assign(descriptors,{issues});
}

export function boundSkill(db:DatabaseSync,employeeId:string,skillId:string) {
  const binding=hasBinding(db,employeeId,skillId);
  if (!binding) throw Error('员工不可用或未绑定所需技能。');
  const descriptors=verifiedSkillDescriptors(db,employeeId);
  const skill=descriptors.find(s=>s.id===skillId);
  if (!skill) throw Error('技能版本、文件或依赖校验未通过。');
  return {id:String(skill.id),version:String(skill.version),sha256:String(skill.sha256)};
}

const digest=(data:unknown)=>createHash('sha256').update(canonicalize(data)).digest('hex');

// 只读适配器由代码注册。模型只能从候选中选择，不接收可执行命令。
export async function invokeReadSkill<I,O>(db:DatabaseSync,binding:{
  employeeId:string; skill:ReturnType<typeof boundSkill>; correlation:string; operation:string;
},input:I,adapter:{
  validate:(input:I)=>boolean; execute:(input:I)=>Promise<O>; verify:(output:O)=>boolean;
  guard:()=>void; retryable?:(error:unknown)=>boolean;
}) {
  if (db.isTransaction) throw Error('不能在数据库写事务中调用外部技能。');
  if (!adapter.validate(input)) throw Error('技能输入不符合约定。');
  const check=()=>{
    adapter.guard();
    const current=boundSkill(db,binding.employeeId,binding.skill.id);
    if (canonicalize(current)!==canonicalize(binding.skill)) throw Error('员工技能已变化，请重新匹配。');
  };
  check();
  const id=randomUUID();
  const receipt={id,employeeId:binding.employeeId,skill:binding.skill,operation:binding.operation,
    inputHash:digest(input),startedAt:Date.now()};
  emit(db,'skill.started',id,binding.correlation,receipt);
  let attempts=0;
  try {
    let output:O;
    for (;;) {
      attempts++;
      try { output=await adapter.execute(input); break; }
      catch (error) {
        if (attempts>=2 || !adapter.retryable?.(error)) throw error;
        await new Promise(resolve=>setTimeout(resolve,300));
        check();
      }
    }
    check();
    if (!adapter.verify(output)) throw Error('技能返回结果未通过校验。');
    const result={...receipt,attempts,outputHash:digest(output),finishedAt:Date.now()};
    emit(db,'skill.completed',id,binding.correlation,{...result,revision:1,receipt:id});
    return {output,receipt:result};
  } catch(error) {
    emit(db,'skill.failed',id,binding.correlation,{...receipt,attempts,finishedAt:Date.now()});
    throw error;
  }
}
