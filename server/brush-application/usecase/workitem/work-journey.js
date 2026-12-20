const actor = (type, id, name = id) => id ? { type, id, name } : undefined;
const os = actor('system', 'ai-work-os', 'AI Work OS');
const stepLabels = {
  'read-configuration': '独立回读工作流配置',
  'sso-card-observation': '打开消息原卡片并回读状态',
  controller: '识别与路由', coordinator: '制定执行计划', collect: '采集资料',
  specialist: '执行与核查', 'meeting-archive': '归档并回读会议纪要', 'register-configuration': '登记并回读配置', acceptance: '人工验收',
  design: '技术方案评审', code: '编码与回归', verification: '研发验收与联调',
};

export function workJourney(database, workId, signal, route, routeTrace) {
  const events = [];
  const add = (id, type, title, at, detail = {}) => {
    if (at != null) events.push({ id, type, title, at, ...detail });
  };
  const source = JSON.parse(signal.payload_json);
  const sender = source.sender || source.sourceId;
  add('signal', 'route', '接收信号', signal.received_at, { from: actor('system', sender), to: os, signalId: signal.id });
  for (const extra of database.prepare(`SELECT s.id,s.received_at,json_extract(c.payload_json,'$.sender') AS sender,event.kind
    FROM (SELECT json_extract(j.value,'$.signal_id') AS signal_id,o.id AS work_item_id,json_extract(j.value,'$.reason') AS reason,json_extract(j.value,'$.linked_by') AS linked_by FROM biz_work_item o,json_each(o.signal_links_json) j WHERE 1) l JOIN (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) s ON s.id=l.signal_id JOIN (SELECT id AS signal_id,json_extract(snapshot_json,'$.content.data') AS payload_json FROM run_signal WHERE external_event_id IS NOT NULL) c ON c.signal_id=s.id
    LEFT JOIN (SELECT id AS signal_id,alert_instance_id AS instance_id,alert_kind AS kind,alert_opens_work AS opens_work FROM run_signal WHERE alert_instance_id IS NOT NULL) event ON event.signal_id=s.id
    WHERE l.work_item_id=? AND s.id<>?`).all(workId, signal.id)) {
    const title = extra.kind === 'ack' ? '关联 ACK 静默通知' : extra.kind === 'recovered' ? '关联告警恢复通知' : '接收关联信号';
    add(extra.id, 'route', title, extra.received_at, { from: actor('system', extra.sender), to: os, signalId: extra.id });
  }
  for (const delegation of database.prepare(`SELECT child.id,child.created_at,parentFlow.id AS parent_id,parentFlow.name AS parent_name,
    childFlow.id AS child_id,childFlow.name AS child_name FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) child JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) parent ON parent.id=child.parent_run_id
    JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') parentFlow ON parentFlow.id=parent.workflow_version_id
    JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') childFlow ON childFlow.id=child.workflow_version_id
    WHERE child.work_item_id=? AND child.call_key IS NOT NULL`).all(workId)) {
    add('delegate:' + delegation.id, 'delegate', '委托专项工作流', delegation.created_at, {
      from: actor('workflow', delegation.parent_id, delegation.parent_name),
      to: actor('workflow', delegation.child_id, delegation.child_name), runId: delegation.id,
    });
  }

  const assignments = database.prepare(`SELECT a.*,e.name FROM biz_assignment a
    JOIN cfg_digital_employee e ON e.id=a.employee_id WHERE a.work_item_id=? ORDER BY a.assigned_at,a.rowid`).all(workId);
  const firstAssignment = assignments[0];
  if (route && routeTrace) {
    const manager = actor('digital_employee', 'work-manager', route.decided_by);
    add('routing', 'route', '识别诉求与项目归属', routeTrace?.decidedAt, {
      from: os, to: manager, executor: actor('agent', routeTrace?.agentVersionId, routeTrace?.agent),
      description: route.reason, workflow: routeTrace?.workflow, model: routeTrace?.model,
      threadId: routeTrace?.threadId, turnId: routeTrace?.turnId, sessionResumed: routeTrace?.resumed,
    });
  }
  for (const [index, assignment] of assignments.entries()) {
    const previous = assignments[index - 1];
    add(assignment.id, index ? 'transfer' : 'route', index ? '转派责任' : '分派承接', assignment.assigned_at, {
      from: previous ? actor('digital_employee', previous.employee_id, previous.name)
        : routeTrace && route?.decided_by ? actor('digital_employee', 'work-manager', route.decided_by) : undefined,
      to: actor('digital_employee', assignment.employee_id, assignment.name),
      description: assignment === firstAssignment ? route?.reason : undefined,
    });
  }

  const attempts = database.prepare(`SELECT t.id,t.attempt_no,t.executor_ref,t.executor_kind,s.step_key,s.status AS step_status,
    json_extract(t.result_json,'$.error') AS failure_reason,
    a.id AS agent_id,a.display_name,i.status AS invocation_status,i.codex_turn_id,u.model,
    coalesce(b.external_thread_id,session.codex_thread_id,json_extract(t.result_json,'$.receipt.threadId')) AS thread_id,turn.resumed,
    coalesce(t.started_at,i.started_at) AS started_at,coalesce(t.finished_at,i.finished_at) AS finished_at,
    r.id AS run_id,r.assignment_id,coalesce(f.id,config.workflow_key) AS workflow_id,
    coalesce(f.name,flow.name,config.workflow_key) AS workflow_name
    FROM (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) r LEFT JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.workflow_key') AS workflow_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.name') AS name,json_extract(snapshot_json,'$.definition_json') AS definition_json,json_extract(snapshot_json,'$.created_at') AS created_at FROM sys_object_version WHERE object_type='workflow') f ON f.id=r.workflow_version_id
    LEFT JOIN (SELECT id AS run_id,flow_workflow_key AS workflow_key,flow_source_kind AS source_kind,flow_snapshot_json AS snapshot_json,flow_captured_at AS captured_at FROM run_execution WHERE flow_workflow_key IS NOT NULL) config ON config.run_id=r.id
    LEFT JOIN cfg_workflow flow ON flow.workflow_key=config.workflow_key
    JOIN run_workflow_step s ON s.run_id=r.id JOIN (SELECT id,step_id,attempt_no,invocation_id,result_json,executor_kind,executor_ref,started_at,finished_at FROM run_attempt WHERE channel='step') t ON t.step_id=s.id
    LEFT JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') a ON a.id=s.agent_version_id LEFT JOIN run_agent_invocation i ON i.id=t.invocation_id
    LEFT JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') session ON session.id=i.session_id LEFT JOIN log_model_usage u ON u.invocation_id=i.id
    LEFT JOIN (SELECT id AS invocation_id,binding_id,resumed FROM run_conversation_turn WHERE channel='agent') turn ON turn.invocation_id=i.id LEFT JOIN (SELECT id,session_id,provider,external_thread_id,compatibility_key,unavailable_at FROM run_runtime_binding WHERE binding_kind='session') b ON b.id=turn.binding_id
    WHERE r.work_item_id=? ORDER BY started_at,t.attempt_no`).all(workId);
  const startedRuns = new Set();
  for (const attempt of attempts) {
    const workflow = actor('workflow', attempt.workflow_id, attempt.workflow_name);
    if (attempt.started_at != null && !startedRuns.has(attempt.run_id)) {
      const assignment = assignments.find(item => item.id === attempt.assignment_id);
      add(attempt.run_id, 'call', '启动工作流', attempt.started_at, {
        from: actor('digital_employee', assignment?.employee_id, assignment?.name), to: workflow, runId: attempt.run_id,
      });
      startedRuns.add(attempt.run_id);
    }
    add(attempt.id, 'call', stepLabels[attempt.step_key] || attempt.step_key, attempt.started_at, {
      from: workflow, executor: actor(attempt.agent_id ? 'agent' : attempt.executor_kind === 'human' ? 'human' : 'system',
        attempt.agent_id || attempt.executor_ref, attempt.display_name || attempt.agent_id || attempt.executor_ref),
      endedAt: attempt.finished_at, status: attempt.invocation_status || attempt.step_status,
      runId: attempt.run_id, model: attempt.model, threadId: attempt.thread_id, turnId: attempt.codex_turn_id,
      sessionResumed: attempt.resumed == null ? undefined : Boolean(attempt.resumed),
      description: [attempt.attempt_no > 1 ? `第 ${attempt.attempt_no} 次尝试` : undefined, attempt.failure_reason]
        .filter(Boolean).join(' · ') || undefined,
    });
  }
  for (const decision of database.prepare(`SELECT d.id,d.decided_at,d.decided_by,d.request_json,d.answer_json,s.run_id
    FROM biz_decision d JOIN run_workflow_step s ON s.id=coalesce(json_extract(d.request_json,'$.stepId'),d.id)
    WHERE d.work_item_id=? AND d.status='resolved'`).all(workId)) {
    const request = JSON.parse(decision.request_json);
    const answer = JSON.parse(decision.answer_json ?? '{}');
    add('decision:' + decision.id, 'human', request.node || '人工决定', decision.decided_at, {
      from: actor('human', decision.decided_by), to: os, status: answer.effect === 'continue' ? 'accepted' : 'rejected',
      description: answer.label, runId: decision.run_id,
    });
  }
  for (const handoff of database.prepare(`SELECT h.id,h.created_at,fromAgent.id AS from_id,fromAgent.display_name AS from_name,
    toAgent.id AS to_id,toAgent.display_name AS to_name
    FROM (SELECT handoff_id AS id,work_item_id,invocation_id AS from_invocation_id,to_session_id,context_snapshot_id,payload_json AS content_json,occurred_at AS created_at FROM log_timeline WHERE stream='handoff') h JOIN run_agent_invocation i ON i.id=h.from_invocation_id JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.id=i.session_id
    JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') fromAgent ON fromAgent.id=s.agent_version_id
    JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') destination ON destination.id=h.to_session_id JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') toAgent ON toAgent.id=destination.agent_version_id
    WHERE h.work_item_id=?`).all(workId)) {
    add(handoff.id, 'call', '交接执行上下文', handoff.created_at, {
      from: actor('agent', handoff.from_id, handoff.from_name), to: actor('agent', handoff.to_id, handoff.to_name),
    });
  }

  for (const delivery of database.prepare(`SELECT d.id,d.created_at,
    CASE WHEN count(DISTINCT agent.id)=1 THEN max(agent.id) END AS agent_id,
    CASE WHEN count(DISTINCT agent.id)=1 THEN max(agent.display_name) END AS agent_name,
    CASE WHEN count(DISTINCT step.run_id)=1 THEN max(step.run_id) END AS run_id
    FROM (SELECT id,work_item_id,goal_id,subject_version,manifest_json,created_at FROM biz_submission WHERE channel='snapshot') d LEFT JOIN json_each(d.manifest_json,'$.evidence') evidence
    LEFT JOIN biz_artifact a ON a.id=json_extract(evidence.value,'$.artifactId')
    LEFT JOIN run_agent_invocation i ON i.id=a.invocation_id LEFT JOIN (SELECT id,agent_version_id,role,scope_key,work_item_id,step_id,codex_thread_id,predecessor_id,created_at FROM run_session WHERE channel='agent') s ON s.id=i.session_id
    LEFT JOIN (SELECT json_extract(snapshot_json,'$.id') AS id,json_extract(snapshot_json,'$.agent_key') AS agent_key,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.role') AS role,json_extract(snapshot_json,'$.instructions') AS instructions,json_extract(snapshot_json,'$.skills_json') AS skills_json,json_extract(snapshot_json,'$.created_at') AS created_at,json_extract(snapshot_json,'$.display_name') AS display_name FROM sys_object_version WHERE object_type='agent') agent ON agent.id=s.agent_version_id LEFT JOIN run_workflow_step step ON step.id=s.step_id
    WHERE d.work_item_id=? GROUP BY d.id`).all(workId)) {
    add(delivery.id, 'return', '回填交付', delivery.created_at, {
      from: actor('agent', delivery.agent_id, delivery.agent_name), to: os, reference: delivery.id, runId: delivery.run_id,
    });
  }
  for (const review of database.prepare(`SELECT a.id,a.created_at,a.assignee_id,a.status,a.superseded_at,a.delivery_snapshot_id,r.verdict
    FROM biz_attention a LEFT JOIN biz_acceptance r ON r.id=a.response_acceptance_id WHERE a.work_item_id=?`).all(workId)) {
    add(review.id, 'human', '请求人工验收', review.created_at, {
      from: os, to: actor('human', review.assignee_id), status: review.verdict || (review.superseded_at ? 'superseded' : review.status),
      reference: review.delivery_snapshot_id,
    });
  }
  const reviews = database.prepare("SELECT * FROM biz_acceptance WHERE work_item_id=? ORDER BY decided_at,rowid").all(workId);
  for (const review of reviews) {
    const automatic = review.decided_by === os.id;
    add(review.id, automatic ? 'return' : 'human', automatic ? '自动验收' : review.verdict === 'accepted' ? '确认验收' : '退回交付', review.decided_at, {
      from: automatic ? os : actor('human', review.decided_by), to: automatic ? undefined : os, status: review.verdict, description: review.reason,
      reference: review.delivery_snapshot_id,
    });
  }
  for (const reply of database.prepare(`SELECT reply.* FROM (SELECT snapshot_id,run_id,group_id,source_message_id,body,state,created_at,finished_at,server_message_id,error FROM run_external_delivery WHERE channel='group') reply
    JOIN (SELECT rowid,id,work_item_id,workflow_version_id,context_snapshot_id,assignment_id,parent_run_id,status,version,created_at,caller_step_id,call_key FROM run_execution WHERE plan_id IS NULL) run ON run.id=reply.run_id WHERE run.work_item_id=?`).all(workId)) {
    add('reply:' + reply.snapshot_id, 'return', '引用原消息回复运营', reply.finished_at ?? reply.created_at, {
      from: os, to: actor('system', reply.group_id, '群聊 ' + reply.group_id), status: reply.state,
      description: reply.error || (reply.server_message_id && `已回读服务器消息 ${reply.server_message_id}`),
      runId: reply.run_id, reference: reply.snapshot_id,
    });
  }
  const current = database.prepare(`SELECT status,version FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) WHERE id=?`).get(workId);
  const confirmed = reviews.findLast(review => review.verdict === 'accepted' && review.subject_version === current?.version);
  if (current?.status === 'completed' && confirmed) {
    add('closed:' + confirmed.id, 'return', '结项', confirmed.decided_at, { from: os, description: '本版交付已验收，事项已完成。' });
  }
  for (const event of database.prepare(`SELECT sequence,actor,detail_json,occurred_at FROM log_audit
    WHERE target_kind='work_item' AND target_id=? AND action='work.retry_requested'`).all(workId)) {
    const detail = JSON.parse(event.detail_json);
    add(`audit:${event.sequence}`, 'human', '请求重新执行', event.occurred_at, {
      from: actor('human', event.actor), to: os, runId: detail.runId, description: detail.reason,
    });
  }
  return events.sort((first, second) => first.at - second.at);
}
