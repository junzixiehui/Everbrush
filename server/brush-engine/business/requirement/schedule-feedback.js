export function scheduleFeedback(db, row) {
  if (row.error == null) return;
  const findings = db.prepare(`SELECT DISTINCT a.id AS attempt, f.value AS field
    FROM biz_work_item w JOIN run_diagnosis d ON d.work_item_id=w.id
    JOIN run_workflow_step intake ON intake.run_id=d.run_id AND intake.step_key='intake'
    JOIN run_attempt a ON a.channel='step' AND a.step_id=intake.id AND a.executor_ref='issue-tracker'
    JOIN json_each(a.result_json,'$.missingScheduleFields') f
    WHERE d.id=? AND w.external_space_id IS NOT NULL AND f.type='text' AND length(f.value)>0
      AND instr(d.error,f.value)=0
      AND EXISTS (SELECT 1 FROM run_workflow_step s WHERE s.run_id=d.run_id AND s.step_key='schedule' AND s.status='blocked')
      AND a.attempt_no=(SELECT max(latest.attempt_no) FROM run_attempt latest WHERE latest.channel='step' AND latest.step_id=intake.id)`).all(row.id);
  if (!findings.length) return;
  const after = row.error + ' 需求管理平台排期回执缺少必填项：' + findings.map(f => f.field).join('、') + '。';
  db.prepare('UPDATE run_diagnosis SET error=? WHERE id=?').run(after, row.id);
  db.prepare(`INSERT INTO log_audit(actor,action,target_kind,target_id,detail_json,occurred_at)
    VALUES('system','schedule.hint.updated','diagnosis',?,?,?)`).run(row.id,
    JSON.stringify({attempt: findings[0].attempt, before: row.error, after}), Date.now());
}
