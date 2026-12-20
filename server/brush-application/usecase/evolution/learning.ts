import type { Hono } from 'hono';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import { record, assertSignal, SignalError, text, transaction } from '../../../brush-engine/signal/ingress/validation';
import { localProfile } from '../../../../shared/navigation.js';
import { decidePlacement, readPlacementFile } from '../../../brush-engine/evolution/placement';

export function registerEvolutionApi(app: Hono, storage: V2Storage, root: string) {
  app.get('/api/v2/learning', context => context.json(storage.withDatabase(database => {
    const status = context.req.query('status') === 'approved' ? 'approved' : 'pending';
    const project = context.req.query('project');
    const scope = project ? 'project:' + project : null;
    const kind = context.req.query('kind') ?? '';
    const columns = `c.*,s.kind AS source_kind,s.reference_json,d.status AS placement_status,
      d.reason AS placement_reason,d.decision_json,d.receipt_json`;
    const source = `FROM biz_improvement_proposal c
      JOIN (SELECT e.source_id AS id,e.source_kind AS kind,e.evidence AS reference_json, j.request_json AS pending_json,coalesce(j.status,'done') AS status,e.created_at FROM log_evolution_occurrence e LEFT JOIN run_job j ON j.id='reflection:'||e.source_id WHERE e.source_id IS NOT NULL) s ON s.id=c.source_id LEFT JOIN (SELECT p.id AS candidate_id,p.decision_actor AS actor,p.decision_json, o.result_json AS receipt_json,json_extract(j.result_json,'$.body') AS artifact_text,j.status,j.reason,p.decision_at AS decided_at FROM biz_improvement_proposal p JOIN run_job j ON j.id='placement:'||p.id LEFT JOIN run_operation o ON o.domain='learning.save' AND o.operation_key=p.id) d ON d.candidate_id=c.id
      LEFT JOIN biz_project p ON p.id=c.project_id`;
    if (context.req.query('view') === 'now' && status === 'pending') {
      const pageSize = 24;
      const projectName = "coalesce(p.name,c.project_id,'个人')";
      const placementStatus = "coalesce(d.status,'review')";
      const pending = `${source} WHERE c.status='pending' AND c.issue_id IS NULL`;
      const filtered = `${pending} AND (?1='' OR instr(lower(c.title||' '||c.content||' '||c.applicability||' '||c.verification),lower(?1))>0)
        AND (?2='' OR ${projectName}=?2) AND (?3='' OR ${placementStatus}=?3) AND (?4='' OR c.kind=?4)`;
      const filters = {
        1: (context.req.query('content') ?? '').trim().slice(0, 500),
        2: (context.req.query('projectName') ?? '').slice(0, 200),
        3: (context.req.query('placementStatus') ?? '').slice(0, 20),
        4: kind.slice(0, 20),
      };
      const count = Number(database.prepare(`SELECT count(*) AS count ${filtered}`).get(filters)?.count);
      const requestedPage = Number(context.req.query('page'));
      const lastPage = Math.max(1, Math.ceil(count / pageSize));
      const page = Number.isSafeInteger(requestedPage) ? Math.min(lastPage, Math.max(1, requestedPage)) : 1;
      return {
        items: database.prepare(`SELECT ${columns}, ${projectName} AS project_name ${filtered}
          ORDER BY c.created_at DESC,c.id DESC LIMIT ?5 OFFSET ?6`).all({ ...filters, 5: pageSize, 6: (page - 1) * pageSize }),
        facets: database.prepare(`SELECT DISTINCT ${projectName} AS project, ${placementStatus} AS status, c.kind AS type ${pending}`).all(),
        total: Number(database.prepare(`SELECT count(*) AS count ${pending}`).get()?.count),
        count, page, lastPage,
      };
    }
    return { items: database.prepare(`SELECT ${columns} ${source}
      WHERE c.status=? AND c.issue_id IS NULL AND (? IS NULL OR coalesce(json_extract(d.decision_json,'$.libraryId'),'project:' || c.project_id)=?)
      AND (?='' OR coalesce(json_extract(d.decision_json,'$.kind'),'knowledge')=?)
      ORDER BY c.created_at DESC LIMIT 100`).all(status, scope, scope, kind, kind) };
  })));
  app.get('/api/v2/learning/:id/file', async context => {
    try {
      const row = storage.withDatabase(database => database.prepare(`SELECT receipt_json,artifact_text FROM (SELECT p.id AS candidate_id,p.decision_actor AS actor,p.decision_json, o.result_json AS receipt_json,json_extract(j.result_json,'$.body') AS artifact_text,j.status,j.reason,p.decision_at AS decided_at FROM biz_improvement_proposal p JOIN run_job j ON j.id='placement:'||p.id LEFT JOIN run_operation o ON o.domain='learning.save' AND o.operation_key=p.id) WHERE candidate_id=? AND status='saved'`).get(context.req.param('id')));
      if (!row) throw new SignalError(404, 'ARTIFACT_NOT_FOUND', '该条目没有可读取文件。');
      return context.text(await readPlacementFile(root, JSON.parse(String(row.receipt_json)), row.artifact_text));
    } catch (error) { return context.text(error instanceof SignalError ? error.message : '无法读取保存文件。', error instanceof SignalError ? error.status : 503); }
  });
  app.post('/api/commands/v2/learning', async context => {
    try {
      const request = record(await context.req.json().catch(() => null));
      const id = text(request.id, '候选标识', 100);
      assertSignal(request.action === 'approve' || request.action === 'dismiss' || request.action === 'retry', 'INVALID_LEARNING_ACTION', '请选择确认、重试或关闭。');
      const status = request.action === 'approve' ? 'pending' : 'dismissed';
      storage.withDatabase(database => transaction(database, () => {
        const current = database.prepare("SELECT * FROM biz_improvement_proposal WHERE id=?").get(id);
        if (!current) throw new SignalError(404, 'LEARNING_NOT_FOUND', '候选不存在。');
        if(current.issue_id) throw new SignalError(409,'ISSUE_MANAGED','该建议已转入进化项，请在进化工作台处理。');
        if (request.action === 'approve') return decidePlacement(database, current, request, root);
        if (request.action === 'retry') {
          assertSignal(database.prepare(`SELECT 1 FROM (SELECT p.id AS candidate_id,p.decision_actor AS actor,p.decision_json, o.result_json AS receipt_json,json_extract(j.result_json,'$.body') AS artifact_text,j.status,j.reason,p.decision_at AS decided_at FROM biz_improvement_proposal p JOIN run_job j ON j.id='placement:'||p.id LEFT JOIN run_operation o ON o.domain='learning.save' AND o.operation_key=p.id) WHERE candidate_id=? AND status='failed'`).get(id), 'LEARNING_NOT_FAILED', '当前没有可重试的落点写入，请刷新。');
          database.prepare("UPDATE run_job SET status='pending',reason=NULL WHERE id='placement:'||? AND status='failed'").run(id);
          return;
        }
        if (current.status === status) return;
        assertSignal(current?.status === 'pending', 'LEARNING_ALREADY_DECIDED', '候选已处理或不存在，请刷新。');
        assertSignal(!database.prepare(`SELECT 1 FROM (SELECT p.id AS candidate_id,p.decision_actor AS actor,p.decision_json, o.result_json AS receipt_json,json_extract(j.result_json,'$.body') AS artifact_text,j.status,j.reason,p.decision_at AS decided_at FROM biz_improvement_proposal p JOIN run_job j ON j.id='placement:'||p.id LEFT JOIN run_operation o ON o.domain='learning.save' AND o.operation_key=p.id) WHERE candidate_id=?`).get(id), 'LEARNING_ALREADY_DECIDED', '候选已经确认保存。');
        const decidedAt = Date.now();
        database.prepare("UPDATE biz_improvement_proposal SET status=?,actor=?,decided_at=? WHERE id=?").run(status, localProfile.mis, decidedAt, id);
      }));
      return context.json({ id, status });
    } catch (error) {
      if (error instanceof SignalError) return context.json({ error: { message: error.message } }, error.status);
      return context.json({ error: { message: '暂时无法保存候选决定。' } }, 503);
    }
  });
}
