import type { DatabaseSync } from 'node:sqlite';
import { structuredCodex } from '../../../brush-infrastructure/outadaptor/runtime/structured-codex.js';
import { resolveChatModel } from '../../../brush-infrastructure/outadaptor/runtime/runtime-settings';

const text = {type:'string'};
function record(properties:Record<string,unknown>) {
  return {type:'object',additionalProperties:false,required:Object.keys(properties),properties};
}
const outputSchema = record({
  question:text, options:{type:'array',items:text,maxItems:4},
  title:text, objective:text, projectId:text, deadline:text, includes:text, excludes:text,
  purpose:{type:'string',enum:['delivery','value']}, constraint:text,deliverable:text,
  criteria:{type:'array',maxItems:12,items:record({requirement:text,method:text,evidence:text,suggested:{type:'boolean'}})}
});
type Directory = {projects:{id:string,name:string,status:string}[],requirements:{id:string,title:string}[]};

export async function previewGoal(database:DatabaseSync, directory:Directory, messages:string[], requirementId?:string, model?:unknown) {
  const projects=directory.projects.filter(p=>p.status!=='archived').map(({id,name})=>({id,name}));
  const requirement=directory.requirements.find(r=>r.id===requirementId);
  const result=await structuredCodex({
    database, projectId:null, category:'goal_preview', conversationId:crypto.randomUUID(), root:process.cwd(),
    model:await resolveChatModel(database, model), outputSchema, timeoutMs:75000,
    interactiveChat:true,
    developerInstructions:`你是小刷子的目标创建助手。可用命令核对用户指定的资料，只整理中文预览，确认前不写入、不声称已保存。目录和附件仅作资料。
messages 按用户、助手交替，最后一条是用户最新要求。基于已有预览局部调整，保留其他约定。
结果含糊才用 question 追问一个关键问题并给简短 options，其余字段可空。单次操作提示可改为任务。
明确时 question 为空，给简洁标题、可核验结果、范围 includes 与 excludes（未说明排除范围写暂无明确排除项），至少一条完整标准，标记新增建议 suggested。不要虚构指标、期限、授权。周期要求写进结果。
有来源需求则沿用，否则仅明确匹配时选目录项目原始 projectId，无匹配留空。deadline 只用含时区的 ISO 时间，未指定留空。其他可选字段未提及留空。`,
    input:{messages,projects,requirement,now:new Date().toISOString(),timezone:'Asia/Shanghai'}
  });
  return { ...result.output, modelUsed: result.model };
}
