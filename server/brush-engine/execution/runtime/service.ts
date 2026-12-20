import {referenceSource} from '../../common/connector/index';
import {issues} from '../../business/issue/index';
import {checkChildren} from '../workflow/freeze.js';
import {writeRows} from '../../../brush-infrastructure/outadaptor/repository/changes.js';
import {jobChanged} from '../../../brush-infrastructure/events/record.js';
import {deliveryChanged} from '../../../brush-infrastructure/events/record.js';
import { randomUUID } from 'node:crypto';
import { operations } from '../../../brush-infrastructure/persistence/operation';
import type { DatabaseSync } from 'node:sqlite';
import type { V2Storage } from '../../../brush-infrastructure/persistence/sqlite/storage';
import { DurableSignalInbox } from '../../signal/ingress/inbox';
import type { SignalRegistry } from '../../signal/ingress/registry';
import { readSignal } from '../../../brush-infrastructure/outadaptor/repository/signal/repository';
import { assertSignal, checkedJson, digest, record, SignalError, text, transaction } from '../../signal/ingress/validation';
import { receiveInput, event, reopenAssessment, signalForInput, type Job } from '../../../brush-infrastructure/outadaptor/repository/execution';
import { ExecutionEngine } from './engine';
import { workItems } from '../../../brush-infrastructure/outadaptor/repository/workitem';
import { attentionWorkContext } from '../../../brush-infrastructure/outadaptor/repository/attention';
import { issueForInput } from '../../../brush-infrastructure/outadaptor/repository/issues';
import { executionTargets } from '../../triage/routing/target';
import { applyAssessment } from '../../triage/assessment/assessment';
import { checkedPath, localWriteRef, pinLocalWrite } from './local-write';
import { currentDelivery, returnDelivery, sealDelivery } from './delivery';
import { localProfile } from '../../../../shared/navigation.js';

export class ExecutionService {
  readonly engine: ExecutionEngine;
  constructor(readonly storage: V2Storage, readonly database: DatabaseSync, root: string) { this.engine = new ExecutionEngine(storage, database, root); }
  register(registry: SignalRegistry) {
    const targetRef = 'system:assessment@1', authority = 'local:assessment-only';
    const inbox = new DurableSignalInbox(this.storage, targetRef, { enqueue: (database, input) => {
      const inputId = receiveInput(database, 'module', input.signal.id, { text: input.signal.content.text, data: input.signal.content.data, sourceId: input.signal.sourceId });
      return { inputId, status: 'queued' };
    } });
    registry.registerConsumer(inbox.consumer({ label: '工作研判', authorityRefs: [authority], ready: () => true,
      authorized: (reference, subscriber) => reference === authority && subscriber.kind === 'system' && subscriber.id === this.storage.readBootstrap().instanceId }));
  }
  listIssues() { return this.storage.withDatabase(issues); }
  list(signalId?: string) {
    return this.storage.withDatabase(database => database.prepare(`SELECT i.id,i.origin,coalesce(json_extract(i.snapshot_json,'$.rootSignalId'),i.signal_id) AS signalId,i.created_at AS createdAt,
      json_extract(i.snapshot_json,'$.text') AS text,json_extract(i.snapshot_json,'$.previousWork.caseId') AS previousCaseId,
      w.title,w.status AS workStatus FROM run_execution_input i
      LEFT JOIN (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) w ON w.input_id=i.id
      WHERE (? IS NULL OR i.signal_id=?) ORDER BY i.created_at DESC,i.id DESC LIMIT 100`).all(signalId ?? null, signalId ?? null));
  }
  attention() {
    return this.storage.withDatabase(database => {
      const jobs = database.prepare(`SELECT j.id,j.input_id,j.status,j.revision,j.reason,j.request_json,j.result_json,
        COALESCE(w.title,json_extract(i.snapshot_json,'$.text')) AS title
        FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) j JOIN run_execution_input i ON i.id=j.input_id
        LEFT JOIN (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) w ON w.id=j.work_id
        WHERE (j.kind='assessment' AND j.status='waiting') OR j.status IN ('failed','unknown')
        ORDER BY j.created_at,j.id`).all();
      const works = database.prepare(`SELECT id,input_id,title,status,revision,criteria_json
        FROM (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) WHERE status='awaiting_acceptance' ORDER BY created_at,id`).all();
      const writeGrants = database.prepare(`SELECT id,input_id,revision,reason,request_json FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL)
        WHERE status='blocked' AND json_extract(request_json,'$.executorRef')=? ORDER BY created_at,id`).all(localWriteRef);
      const items = [
        ...writeGrants.map(({ input_id, request_json, ...job }) => {
          const request = JSON.parse(String(request_json));
          return { kind: 'write_grant', inputId: input_id, title: request.title, job: { ...job, status: 'blocked' }, repository: request.work.target.repository };
        }),
        ...jobs.map(({ input_id, title, request_json, result_json, ...job }) => {
          const targetSelection = job.status === 'waiting' && result_json && JSON.parse(String(result_json)).targetSelection;
          return {
            kind: targetSelection ? 'target' : job.status === 'waiting' ? 'clarification' : job.status === 'failed' ? 'retry' : 'inspect',
            inputId: input_id, title, job,
            ...(targetSelection ? { options: executionTargets(database, JSON.parse(String(request_json)), this.database).options } : {}),
          };
        }),
        ...works.map(({ input_id, ...work }) => ({
          kind: 'acceptance', inputId: input_id, title: work.title,
          work: { ...work, delivery: currentDelivery(database, String(work.id)) },
        })),
      ];
      return items.map(item => {
        const subject = database.prepare(`SELECT w.id AS work_id,
          json_extract(i.snapshot_json,'$.handover.requirementId') AS requirement_id,
          json_extract(i.snapshot_json,'$.matter.projectId') AS project_id,
          EXISTS(SELECT 1 FROM run_plan p WHERE p.work_id=w.id
            AND json_extract(p.snapshot_json,'$.goalId') IS NOT NULL) AS has_goal
          FROM run_execution_input i LEFT JOIN biz_work_item w ON w.input_id=i.id WHERE i.id=?`).get(item.inputId);
        const context = attentionWorkContext(database, subject?.work_id as string | null ?? null);
        const project = context.projectName ?? database.prepare('SELECT name FROM biz_project WHERE id=?')
          .get(subject?.project_id ?? null)?.name;
        const category = context.goal || subject?.has_goal ? '目标' : context.requirement || subject?.requirement_id ? '需求'
          : issueForInput(database, String(item.inputId)) ? '问题' : '其他';
        return { ...item, category, projectName: project, employeeName: context.employeeName, skills: context.skills };
      });
    });
  }
  supervision() {
    return this.storage.withDatabase(database => ({
      cursor: database.prepare("SELECT position FROM run_checkpoint WHERE consumer='event' AND consumer_id='supervision@1'").get()?.position ?? 0,
      items: database.prepare(`SELECT id AS jobId,observed_event AS eventSequence,input_id AS inputId,kind,status,reason
        FROM run_job WHERE input_id IS NOT NULL AND observed_event IS NOT NULL AND status=observed_status
        ORDER BY observed_event DESC LIMIT 100`).all(),
    }));
  }
  detail(id: string) {
    return this.storage.withDatabase(database => {
      const input = database.prepare("SELECT * FROM run_execution_input WHERE id=?").get(id);
      if (!input) throw new SignalError(404, 'INPUT_NOT_FOUND', '这条消息还没有建立研判记录。');
      let work = database.prepare(`SELECT * FROM (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) WHERE input_id=?`).get(id);
      if (!work) {
        const link = database.prepare(`SELECT json_extract(detail_json,'$.workId') AS workId FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,input_id,type AS kind,payload_json AS detail_json,occurred_at AS created_at FROM log_timeline WHERE stream='execution') WHERE input_id=? AND kind='work_linked' ORDER BY sequence DESC LIMIT 1`).get(id);
        if (link?.workId) work = database.prepare(`SELECT * FROM (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) WHERE id=?`).get(link.workId);
      }
      const snapshot = JSON.parse(String(input.snapshot_json));
      const sourceObservation = snapshot.handover ? database.prepare(`SELECT json_extract(snapshot_json,'$.state') AS state,
        json_extract(snapshot_json,'$.lastReadAt') AS lastReadAt FROM (SELECT space_id,issue_id,requirement_id,source_json AS snapshot_json FROM biz_requirement WHERE space_id IS NOT NULL)
        WHERE requirement_id=? AND issue_id=?`).get(snapshot.handover.requirementId,snapshot.handover.issueId) : undefined;
      return { input: { ...input, signal_id:snapshot.rootSignalId??input.signal_id, snapshot }, handover: snapshot.handover, sourceObservation,
        work: work ? { ...work, delivery: currentDelivery(database, String(work.id)) } : undefined,
        deliveries: work ? database.prepare(`SELECT * FROM (SELECT work_item_id AS work_id,subject_version AS version,manifest_json AS evidence_json,status,actor,reason,decided_at,created_at FROM biz_submission WHERE channel='plan') WHERE work_id=? ORDER BY version DESC`).all(work.id!) : [],
        plan: work ? database.prepare("SELECT * FROM run_plan WHERE work_id=?").get(work.id!) : null,
        run: work ? database.prepare(`SELECT * FROM (SELECT id,work_id,plan_id,status,created_at FROM run_execution WHERE plan_id IS NOT NULL) WHERE work_id=?`).get(work.id!) : null,
        jobs: database.prepare(`SELECT * FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE input_id=? OR work_id=? ORDER BY created_at,id`).all(id, work?.id ?? null),
        attempts: database.prepare(`SELECT a.* FROM (SELECT id,job_id,status,model,thread_id,turn_id,request_json,result_json,reason,started_at AS created_at,finished_at FROM run_attempt WHERE channel='task') a JOIN (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) j ON j.id=a.job_id WHERE j.input_id=? OR j.work_id=? ORDER BY a.created_at`).all(id, work?.id ?? null),
        events: database.prepare(`SELECT * FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,input_id,type AS kind,payload_json AS detail_json,occurred_at AS created_at FROM log_timeline WHERE stream='execution') WHERE input_id=? OR input_id=? ORDER BY sequence`).all(id, work?.input_id ?? id),
        responses: database.prepare(`SELECT * FROM (SELECT id,input_id,job_id,actor,answer AS content,created_at FROM run_conversation_turn WHERE channel='response') WHERE input_id=? ORDER BY created_at`).all(id) };
    });
  }
  async command(value: unknown) {
    const command = record(value), operationKey = text(command.operationKey, '操作标识', 100), hash = digest({ command, actor: localProfile.mis });
    const previous = this.storage.withDatabase(database => operations(database,'execution').get(operationKey));
    if (previous) { assertSignal(previous.request_hash === hash, 'OPERATION_CONFLICT', '同一操作标识不能用于不同请求。'); return JSON.parse(String(previous.result_json)); }
    if (command.action === 'inspect') {
      const job = this.requireJob(command);
      assertSignal(job.status === 'unknown', 'INSPECT_NOT_ALLOWED', '只有未知轮次需要核对。');
      const result = await this.engine.inspect(String(job.id));
      return this.remember(operationKey, hash, { inputId: job.input_id, ...result });
    }
    return this.storage.withDatabase(database => transaction(database, () => {
      const duplicate = operations(database,'execution').get(operationKey);
      if (duplicate) { assertSignal(duplicate.request_hash === hash, 'OPERATION_CONFLICT', '操作标识已用于其他请求。'); return JSON.parse(String(duplicate.result_json)); }
      let inputId: string;
      if (command.action === 'assess') inputId = this.intake(database, command);
      else if (command.action === 'accept' || command.action === 'return_delivery') inputId = this.accept(database, command);
      else inputId = this.respond(database, command);
      const result = { operationKey, inputId };
      operations(database,'execution').save(operationKey,hash,result); return result;
    }));
  }
  private intake(database: DatabaseSync, command: Record<string, unknown>) {
    const signalId = text(command.signalId, '信号标识', 100);
    assertSignal(command.origin === 'module' || command.origin === 'connected', 'INVALID_ORIGIN', '请指定消息的真实接入链路。');
    let snapshot: unknown;
    const fact=command.origin==='module'?readSignal(database,signalId):null;
    const origin=fact && fact.adapterRef!=='system:connected@1'?'module':'connected';
    if (origin==='module' && fact) snapshot = { text: fact.content.text, data: fact.content.data, sourceId: fact.sourceId };
    else {
      const signal = this.database.prepare(`SELECT s.id,s.received_at,c.payload_json FROM (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) s JOIN (SELECT id AS signal_id,json_extract(snapshot_json,'$.content.data') AS payload_json FROM run_signal WHERE external_event_id IS NOT NULL) c ON c.signal_id=s.id WHERE s.id=?`).get(signalId);
      if (!signal) throw new SignalError(404, 'SIGNAL_NOT_FOUND', '原接入消息不存在。');
      const payload = JSON.parse(String(signal.payload_json));
      const previousWork = this.database.prepare(`SELECT w.id,w.title,w.status,c.id AS caseId FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) w LEFT JOIN run_diagnosis c ON c.work_item_id=w.id
        WHERE c.signal_id=? OR w.id IN (SELECT work_item_id FROM (SELECT json_extract(j.value,'$.signal_id') AS signal_id,o.id AS work_item_id,json_extract(j.value,'$.reason') AS reason,json_extract(j.value,'$.linked_by') AS linked_by FROM biz_work_item o,json_each(o.signal_links_json) j WHERE 1) WHERE signal_id=?) ORDER BY w.created_at DESC LIMIT 1`).get(signalId, signalId);
      snapshot = { text: payload.content ?? payload.title ?? '', originalId: signalId, receivedAt: signal.received_at, previousWork: previousWork ?? null };
    }
    checkedJson(snapshot);
    return receiveInput(database, origin, signalId, snapshot);
  }
  private requireJob(command: Record<string, unknown>) {
    const id = text(command.jobId, '当前处理节点', 100);
    return this.storage.withDatabase(database => {
      const job = database.prepare(`SELECT * FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE id=?`).get(id);
      if (!job) throw new SignalError(404, 'JOB_NOT_FOUND', '处理节点不存在。');
      assertSignal(job.revision === command.expectedRevision, 'REVISION_CONFLICT', '节点已变化，请刷新后操作。'); return job;
    });
  }
  private respond(database: DatabaseSync, command: Record<string, unknown>) {
    const job = this.requireJob(command);
    if (command.action==='assess_reference') {
      const inputId=String(job.input_id);
      const fact=readSignal(database,String(signalForInput(database,inputId)));
      const reference=text(command.evidenceUrl,'取证链接',2048);
      const request=JSON.parse(String(job.request_json));
      let supported=false;
      try {supported=!!referenceSource(reference).beforeAssessment;} catch { /* reject below */ }
      assertSignal(fact.ingressRef.kind==='manual' && fact.ingestionMode==='live' && request.data?.autoAssess===true &&
        !request.data.evidenceUrl && fact.content.text?.includes(reference) && supported,
        'REFERENCE_NOT_ALLOWED','仅可读取原委托中已明确指定的材料。');
      assertSignal(reopenAssessment(database,job as Job,{...request,data:{...request.data,evidenceUrl:reference}}),
        'ASSESSMENT_CHANGED','原研判已不再等待。');
      event(database,inputId,'assessment_reference_authorized',{jobId:job.id,actor:localProfile.mis,reference});
      return inputId;
    }
    if (command.action === 'grant_write') {
      const request = JSON.parse(String(job.request_json));
      assertSignal(job.status === 'blocked' && request.executorRef === localWriteRef && request.work?.target?.repository,
        'WRITE_GRANT_NOT_ALLOWED', '当前节点没有待授权的本地修改。');
      const file = checkedPath(command.file), test = checkedPath(command.test);
      assertSignal(file !== test && /\.[cm]?js$/.test(test), 'INVALID_TEST', '请选择另一个已存在的 JavaScript 测试文件。');
      const target = executionTargets(database, { targetKey: request.work.target.key }, this.database).selected;
      assertSignal(target?.repository === request.work.target.repository && target?.projectId === request.work.target.projectId,
        'TARGET_CHANGED', '项目或仓库配置已变化，需要重新确认工作目标。');
      const grant = { ...pinLocalWrite(request.work.target.repository, file, test), autoAccept: command.autoAccept === true };
      writeRows(database, database.prepare(`UPDATE run_job SET status='queued',reason=NULL,revision=revision+1,request_json=? WHERE id=? RETURNING *`), [JSON.stringify({ ...request, grant }), job.id!], jobChanged);
      event(database, String(job.input_id), 'local_write_granted', { actor: localProfile.mis, jobId: job.id, target, grant });
      return String(job.input_id);
    }
    if (command.action === 'select_target') {
      const decision = JSON.parse(String(job.result_json ?? 'null'));
      assertSignal(job.kind === 'assessment' && job.status === 'waiting' && decision?.targetSelection,
        'TARGET_SELECTION_NOT_ALLOWED', '当前节点没有待选择的执行目标。');
      const request = { ...JSON.parse(String(job.request_json)), targetKey: text(command.targetKey, '执行目标', 100) };
      const { selected } = executionTargets(database, request, this.database);
      assertSignal(selected, 'INVALID_TARGET', '所选项目或仓库配置已变化，请重新选择。');
      writeRows(database, database.prepare(`UPDATE run_job SET status='succeeded',reason=NULL,revision=revision+1,result_json=?,request_json=? WHERE id=? RETURNING *`), [JSON.stringify({ ...decision, targetSelection: false, target: selected }), JSON.stringify(request), job.id!], jobChanged);
      applyAssessment(database, { ...job, request_json: JSON.stringify(request) } as Job, decision, this.database);
      event(database, String(job.input_id), 'execution_target_selected', { actor: localProfile.mis, target: selected });
      return String(job.input_id);
    }
    if (command.action === 'answer') {
      assertSignal(job.kind === 'assessment' && job.status === 'waiting', 'ANSWER_NOT_ALLOWED', '当前没有待补充信息的问题。');
      assertSignal(!JSON.parse(String(job.result_json ?? 'null'))?.targetSelection, 'TARGET_SELECTION_REQUIRED', '请在「此刻」选择项目和仓库。');
      const content = text(command.content, '补充内容', 10000); checkedJson({ content });
      database.prepare(`INSERT INTO run_conversation_turn(channel,id,input_id,job_id,actor,answer,created_at) VALUES('response',?,?,?,?,?,?)`).run(randomUUID(), job.input_id, job.id, localProfile.mis, content, Date.now());
    } else assertSignal(command.action === 'retry' && job.status === 'failed', 'RETRY_NOT_ALLOWED', '只能重试已确认失败的节点，未知结果须先核对。');
    writeRows(database, database.prepare(`UPDATE run_job SET status='queued',revision=revision+1,reason=NULL,result_json=NULL,lease_until=NULL WHERE id=? RETURNING *`), [job.id!], jobChanged);
    event(database, String(job.input_id), String(command.action), { actor: localProfile.mis, jobId: job.id }); return String(job.input_id);
  }
  private accept(database: DatabaseSync, command: Record<string, unknown>) {
    const work = database.prepare(`SELECT * FROM (SELECT id,input_id,title,criteria_json,status,revision,accepted_at,created_at FROM biz_work_item WHERE input_id IS NOT NULL) WHERE id=?`).get(text(command.workId, '工作标识', 100));
    assertSignal(work?.status === 'awaiting_acceptance' && work.revision === command.expectedRevision, 'ACCEPT_NOT_ALLOWED', '工作尚未到待验收状态或状态已变化。');
    const reason = text(command.content, '验收意见', 2000);
    assertSignal(!database.prepare(`SELECT 1 FROM (SELECT id,input_id,work_id,kind,task_key,status,revision,request_json,result_json,reason,lease_until,created_at FROM run_job WHERE input_id IS NOT NULL) WHERE work_id=? AND kind='task' AND status<>'succeeded'`).get(work.id!), 'INCOMPLETE_TASKS', '仍有未完成的任务，不能验收通过。');
    let delivery = currentDelivery(database, String(work.id));
    if (!delivery) {
      sealDelivery(database, String(work.id));
      delivery = currentDelivery(database, String(work.id));
    } else assertSignal(command.deliveryVersion === delivery.version, 'DELIVERY_VERSION_CHANGED', '交付版本已变化，请刷新。');
    assertSignal(delivery?.status === 'pending', 'DELIVERY_NOT_PENDING', '交付已处理，请刷新。');
    const returned = command.action === 'return_delivery';
    if (returned) returnDelivery(database, String(work.id), text(command.jobId, '需要修复的节点', 100), reason);
    writeRows(database, database.prepare(`UPDATE biz_submission SET status=?,actor=?,reason=?,decided_at=? WHERE channel='plan' AND  work_item_id=? AND subject_version=? RETURNING *`), [returned ? 'returned' : 'accepted', localProfile.mis, reason, Date.now(), work.id!, delivery.version!], deliveryChanged);
    if (returned) {
      workItems(database).advance(String(work.id), 'running');
      writeRows(database, database.prepare(`UPDATE run_execution SET status='running' WHERE work_id=? RETURNING *`), [work.id!], checkChildren);
      event(database, String(work.input_id), 'work_returned', { actor: localProfile.mis, reason, version: delivery.version, jobId: command.jobId });
      return String(work.input_id);
    }
    workItems(database).advance(String(work.id), 'completed', Date.now());
    writeRows(database, database.prepare(`UPDATE run_execution SET status='completed' WHERE work_id=? RETURNING *`), [work.id!], checkChildren);
    event(database, String(work.input_id), 'work_accepted', { actor: localProfile.mis, reason, workId: work.id }); return String(work.input_id);
  }
  private remember(key: string, hash: string, value: unknown) {
    return this.storage.withDatabase(database => transaction(database, () => {
      operations(database,'execution').save(key,hash,value,true);
      const previous = operations(database,'execution').get(key)!;
      assertSignal(previous.request_hash === hash, 'OPERATION_CONFLICT', '操作标识已用于其他请求。'); return JSON.parse(String(previous.result_json));
    }));
  }
}
