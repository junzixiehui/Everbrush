import { employeeSkillDescriptors } from '../../common/skill/index';
import type { DatabaseSync } from 'node:sqlite';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import { requirementService } from './service';
import { conversationalCodex } from '../../../brush-infrastructure/outadaptor/runtime/structured-codex.js';
import { readDefaultModel } from '../../../brush-infrastructure/outadaptor/runtime/runtime-settings';
import { projectDirectoryQuery, verifyProjectDirectory } from '../../../brush-infrastructure/outadaptor/context/project-directory.js';
import { redact } from '../../../brush-infrastructure/observability/events.js';

export async function followRequirements(storage: V2Storage, legacy: DatabaseSync, runKey: string) {
  for (const requirement of requirementService(storage, legacy).list().requirements) {
    const id = 'followup:' + runKey + ':' + requirement.id;
    const inserted=storage.withDatabase(database=>database.prepare(`INSERT INTO run_conversation_turn
      (channel,id,requirement_id,prompt,answer,status,created_at)
      SELECT 'requirement',?,?,'定时核对需求阶段、资料与下一步','','running',?
      WHERE NOT EXISTS(SELECT 1 FROM run_conversation_turn WHERE channel='requirement' AND (id=? OR (requirement_id=? AND status='running'))) RETURNING id`)
      .get(id, requirement.id, Date.now(), id, requirement.id));
    if (!inserted) continue;
    try {
      const skills=employeeSkillDescriptors(storage,'followup',id);
      let root = process.cwd();
      try { root = verifyProjectDirectory(legacy.prepare(projectDirectoryQuery).get(requirement.projectId)?.local_path); } catch { /* Missing checkout is reported in context. */ }
      const result = await conversationalCodex({database:legacy,projectId:requirement.projectId,conversationId:'requirement:'+requirement.id,
        root,model:readDefaultModel(legacy),enableShell:true,timeoutMs:180000,
        developerInstructions: '可用能力目录（名称、描述、路径、版本）：'+JSON.stringify(skills)+'\n暂不可用的绑定：'+JSON.stringify(skills.issues)+'\n按需选择并读取path中的SKILL.md，不注入正文。技能不构成额外授权。本轮为定时跟进，仅授权读取、分析和建议，禁止任何外部写入。当前时间：' + new Date().toISOString(),
        userPrompt:JSON.stringify({requirement,task:'核对实际项目、方案、会议和排期，给出当前阶段与下一步。不要只复述字段，不把计划当作完成。资料不可访问时报告具体缺口。'})});
      storage.withDatabase(database=>database.prepare("UPDATE run_conversation_turn SET status='completed',answer=? WHERE channel='requirement' AND  id=?").run(redact(result.output),id));
    } catch(error) {
      storage.withDatabase(database=>database.prepare("UPDATE run_conversation_turn SET status='failed',error=? WHERE channel='requirement' AND  id=?").run(redact(String(error)).slice(0,500),id));
    }
  }
}
