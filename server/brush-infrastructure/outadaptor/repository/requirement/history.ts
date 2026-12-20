import type { DatabaseSync } from 'node:sqlite';
import type { Requirement, RequirementExternalSource } from '../../../../../shared/requirements';

export function requirementHistory(db: DatabaseSync, id: string) {
  const events: { at: number | null; actor: string; title: string }[] = [];
  const source = db.prepare('SELECT source_json, disposition, recorded_at FROM biz_requirement WHERE requirement_id=?').get(id);
  if (!source) return events;
  if (source.source_json) {
    const current: RequirementExternalSource = JSON.parse(String(source.source_json));
    const observations = db.prepare(`SELECT created_at, json_extract(snapshot_json,'$.snapshot_json') AS body
      FROM sys_object_version WHERE object_type='issue_observation'
      AND json_extract(snapshot_json,'$.space_id')=? AND json_extract(snapshot_json,'$.issue_id')=? ORDER BY version`)
      .all(current.spaceId, current.issueId);
    let previous: RequirementExternalSource | undefined;
    for (const row of [...observations, { created_at: current.lastReadAt, body: source.source_json }]) {
      const next: RequirementExternalSource = JSON.parse(String(row.body));
      const changes = [];
      if (!previous) changes.push('首次记录状态 · ' + next.state);
      else {
        if (previous.state !== next.state) changes.push(previous.state + ' → ' + next.state);
        if (previous.title !== next.title) changes.push(previous.title + ' → ' + next.title);
        for (const [key, label] of [['schedule','排期'],['people','负责人'],['groups','关联群'],['documents','关联文档']] as const) {
          if (JSON.stringify(previous[key]) !== JSON.stringify(next[key])) changes.push(label + '更新');
        }
      }
      if (changes.length) events.push({ at: Number(row.created_at), actor: '需求管理平台同步', title: changes.join('，') });
      previous = next;
    }
  }
  const revisions = db.prepare(`SELECT version, created_at, created_by, acceptance_json,
    json_extract(snapshot_json,'$.snapshot_json') AS body FROM sys_object_version
    WHERE object_type='requirement' AND object_id=? ORDER BY version`).all(id);
  let prior: Requirement | undefined;
  for (const row of revisions) {
    const next: Requirement = JSON.parse(String(row.body));
    const changes = [];
    if (!prior) changes.push('创建需求');
    else {
      if (prior.projectId !== next.projectId) changes.push('归属项目 ' + prior.projectId + ' → ' + next.projectId);
      if (prior.title !== next.title) changes.push(prior.title + ' → ' + next.title);
      if (prior.scope !== next.scope) changes.push('需求范围更新');
      if (JSON.stringify(prior.workVersions) !== JSON.stringify(next.workVersions)) changes.push('关联事项更新（' + next.workIds.length + ' 项）');
    }
    const acceptance = row.acceptance_json && JSON.parse(String(row.acceptance_json));
    if (acceptance) changes.push(acceptance.verdict === 'accepted' ? '验收通过' : '验收退回');
    if (changes.length) events.push({ at: acceptance?.recordedAt ?? (row.created_at ? Number(row.created_at) : null),
      actor: acceptance?.actor ?? row.created_by ?? '操作人未记录', title: changes.join('，') });
    prior = next;
  }
  if (source.disposition === 'archived') events.push({at: Number(source.recorded_at), actor: '系统记录', title: '需求已归档'});
  return events;
}
