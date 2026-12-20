import { storagePaths } from '../../../brush-infrastructure/persistence/paths.js';
import type { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync, readFileSync, realpathSync,statSync } from 'node:fs';
import { join } from 'node:path';
import { hashText, redact } from '../../../brush-infrastructure/observability/events.js';
import type { DiagnosisResult, Evidence } from '../../../../shared/contracts';

export function projectReferences(directory:string,paths:string[]) {
  const root=realpathSync(directory);
  let bytes=0;
  return paths.map((path,index)=>{
    const file=realpathSync(join(root,path));
    if (!file.startsWith(root+'/') || !file.endsWith('.md') || file.split('/').slice(root.split('/').length).some(p=>p.startsWith('.')))
      throw Error('参考资料超出项目范围。');
    const stat=statSync(file);
    bytes+=stat.size;
    if (!stat.isFile() || bytes>256*1024) throw Error('参考资料必须是普通文件，合计不超过 256 KB。');
    const content=readFileSync(file,'utf8');
    if (!content.trim()) throw Error('参考资料为空：'+path);
    return {id:'reference-'+(index+1),path,content,sha256:hashText(content),provenance:'project',capturedAt:Date.now()};
  });
}

export function saveDeliveryFile(root: string, runId: string, invocationId: string, result: DiagnosisResult & {document?:string}) {
  const directory = join(storagePaths(root).deliveries, runId, invocationId);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, result.document?'交付正文.md':'交付报告.md');
  const content = result.document || `### ${result.summary}\n\n${result.recommendation}\n\n## 分析依据\n\n${result.cause}\n\n## 未解决事项\n\n${result.limitations || '无额外声明'}\n`;
  writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
  if (readFileSync(path, 'utf8') !== content) throw new Error('交付文件回读不一致');
  return { path, content, sha256: hashText(content) };
}
export function invocationSkillEvidence(database: DatabaseSync, runId: string): Evidence[] {
  return database.prepare(`SELECT k.*,i.id FROM (SELECT id AS invocation_id,name,path,content,sha256 FROM run_skill_use WHERE phase='loaded') k JOIN run_agent_invocation i ON i.id=k.invocation_id
    JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.id=i.session_id JOIN run_workflow_step step ON step.id=s.step_id
    WHERE step.run_id=? AND i.codex_turn_id IS NOT NULL`).all(runId).map(row => ({
      id: 'skill-' + row.id + '-' + row.name, path: String(row.path), content: String(row.content), sha256: String(row.sha256),
      label: String(row.name), category: 'skill',
    }));
}
export function invocationContextEvidence(database: DatabaseSync, runId: string): Evidence[] {
  const inputs = database.prepare(`SELECT i.id,s.role,ctx.manifest_json FROM run_agent_invocation i
    JOIN run_context_snapshot ctx ON ctx.id=i.context_snapshot_id JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.id=i.session_id
    JOIN run_workflow_step step ON step.id=s.step_id WHERE step.run_id=? AND i.codex_turn_id IS NOT NULL`).all(runId);
  const toolResults = database.prepare(`SELECT l.sequence,p.content FROM log_execution l JOIN log_payload p ON p.id=l.payload_id
    JOIN run_agent_invocation i ON i.id=l.invocation_id JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.id=i.session_id
    JOIN run_workflow_step step ON step.id=s.step_id WHERE step.run_id=? AND l.event_type='item/completed'
    AND coalesce(json_extract(p.content,'$.item.type'),json_extract(p.content,'$.itemType'))
      IN ('commandExecution','mcpToolCall','dynamicToolCall','webSearch') ORDER BY l.sequence`).all(runId);
  return [...inputs.map(row => {
    const content = redact(JSON.parse(String(row.manifest_json)).prompt);
    return { id: 'context-' + row.id, label: 'Agent 输入上下文 · ' + row.role, path: 'invocation:' + row.id,
      content, sha256: hashText(content), category: 'context' };
  }), ...toolResults.map(row => ({ id: 'tool-' + row.sequence, label: '工具读取结果 · ' + row.sequence,
    path: 'execution-log:' + row.sequence, content: String(row.content), sha256: hashText(String(row.content)), category: 'context' }))];
}
export function isGeneratedEvidence(item: Pick<Evidence,'id'>) {
  return item.id.startsWith('document-');
}
export function artifactRecords(database:DatabaseSync,runId:string,snapshotId?:string|null) {
  const snapshot = snapshotId ? database.prepare(`SELECT manifest_json FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') WHERE id=?`).get(snapshotId) : undefined;
  const rows = database.prepare(`SELECT a.*,p.content AS result_content,f.path,f.content,f.sha256 FROM biz_artifact a
    JOIN run_agent_invocation i ON i.id=a.invocation_id JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.id=i.session_id
    JOIN run_workflow_step step ON step.id=s.step_id LEFT JOIN log_payload p ON a.storage_key='sqlite:log_payloads/'||p.id
    LEFT JOIN (SELECT id AS artifact_id,file_path AS path,file_content AS content,file_sha256 AS sha256 FROM biz_artifact WHERE file_path IS NOT NULL) f ON f.artifact_id=a.id WHERE step.run_id=? ORDER BY a.created_at`).all(runId);
  return {rows,snapshot};
}

export function deliveryPath(path:string) {
  return join(storagePaths().home,path);
}
