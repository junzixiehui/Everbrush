import { createHash } from 'node:crypto';
import { loadBuiltinSkill } from '../../../brush-infrastructure/skills/load.ts';
import type { DatabaseSync } from 'node:sqlite';
import { structuredCodex } from '../../../brush-infrastructure/outadaptor/runtime/structured-codex.js';
import { readDefaultModel } from '../../../brush-infrastructure/outadaptor/runtime/runtime-settings';
import { readDiscoverySources } from './work-discovery-sources';

export const workDiscoveryWorkflow = 'discover-work';
const kinds = ['goal', 'todo', 'schedule'] as const;
const actions = ['propose_new', 'link_existing', 'propose_update', 'propose_close'] as const;
const day = 86_400_000;
const string = { type: 'string' };
const optionalString = { type: ['string', 'null'] };
const object = (properties: Record<string, unknown>) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const evidenceFields = object({ source: { enum: ['signal', 'codex'] }, signalId: optionalString,
  threadId: optionalString, turnId: optionalString, quote: string });
const outputSchema = object({
  discoveries: { type: 'array', items: object({
    type: { enum: kinds }, action: { enum: actions }, title: string,
    projectId: optionalString, existingRecordId: optionalString, reason: string,
    details: object({ result: optionalString, acceptance: optionalString, deliverable: optionalString,
      owner: optionalString, blocker: optionalString, startAt: optionalString, endAt: optionalString,
      dueAt: optionalString, timezone: optionalString, timeQuote: optionalString }),
    evidence: { type: 'array', items: evidenceFields },
  }) },
  coverageGaps: { type: 'array', items: string },
});

type Evidence = { source: string; signalId: string | null; threadId: string | null; turnId: string | null; quote: string };
type Discovery = { type: typeof kinds[number]; action: typeof actions[number]; title: string;
  projectId: string | null; existingRecordId: string | null; reason: string; evidence: Evidence[];
  details: Record<string, string | null> };

function discoveryIdentity(value: Discovery) {
  return createHash('sha256').update(JSON.stringify([value.type, value.projectId,
    value.existingRecordId ?? value.title.normalize('NFKC').replace(/\s+/g, '').toLowerCase()])).digest('hex');
}

export function queryWorkDiscoveries(database: DatabaseSync, filters: {
  kind?: string; projectId?: string; status?: string; limit?: number; offset?: number;
} = {}) {
  return database.prepare(`SELECT * FROM biz_work_candidate
    WHERE (? IS NULL OR kind=?) AND (? IS NULL OR project_id=?) AND (? IS NULL OR status=?)
    ORDER BY updated_at DESC,id LIMIT ? OFFSET ?`)
    .all(filters.kind ?? null, filters.kind ?? null, filters.projectId ?? null, filters.projectId ?? null,
      filters.status ?? null, filters.status ?? null, filters.limit ?? 100, filters.offset ?? 0)
    .map(({ details_json, evidence_json, ...row }) => ({
      ...row, details: JSON.parse(String(details_json)), evidence: JSON.parse(String(evidence_json)),
    }));
}

function saveDiscovery(database: DatabaseSync, value: Discovery, now: number) {
  if (!kinds.includes(value.type) || !actions.includes(value.action) || !value.title.trim()) {
    throw new Error('发现结果类型、动作或标题无效');
  }
  const prior = value.existingRecordId ? database.prepare("SELECT * FROM biz_work_candidate WHERE id=? AND kind=?")
    .get(value.existingRecordId, value.type) : undefined;
  if (value.action === 'propose_close' && !prior) return;
  if (value.existingRecordId && !prior) {
    const table = value.type === 'goal' ? 'biz_goal' : value.type === 'todo' ? 'biz_work_item' : 'cfg_automation';
    if (!database.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(value.existingRecordId)) {
      throw new Error('发现结果引用了未知记录');
    }
  }
  const title = value.title.trim();
  const id = prior?.id as string | undefined ?? discoveryIdentity(value);
  const old = prior ?? database.prepare("SELECT * FROM biz_work_candidate WHERE id=?").get(id);
  const evidence = [...new Map<string, Evidence>(
    [...JSON.parse(String(old?.evidence_json ?? '[]')), ...value.evidence]
      .map(item => [JSON.stringify([item.signalId, item.threadId, item.turnId, item.quote]), item]),
  ).values()];
  const status = value.action === 'propose_close' || (value.action === 'propose_new' && old?.status === 'closed') ? 'closed' : 'proposed';
  const details = { ...JSON.parse(String(old?.details_json ?? '{}')),
    ...Object.fromEntries(Object.entries(value.details).filter(([, field]) => field !== null)) };
  database.prepare(`INSERT INTO biz_work_candidate
    (id,kind,project_id,title,status,action,existing_record_id,details_json,evidence_json,reason,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id,title=excluded.title,
      status=excluded.status,action=excluded.action,details_json=excluded.details_json,evidence_json=excluded.evidence_json,
      reason=excluded.reason,updated_at=excluded.updated_at`)
    .run(id, value.type, value.projectId ?? old?.project_id ?? null, title, status, value.action,
      prior?.existing_record_id ?? (prior ? null : value.existingRecordId), JSON.stringify(details), JSON.stringify(evidence), value.reason, now);
}

export async function discoverWork(database: DatabaseSync, projectId: string, root: string, through = Date.now()) {
  const from = Number(database.prepare(`SELECT scanned_through FROM (SELECT json_extract(j.value,'$.id') AS id,json_extract(j.value,'$.scanned_through') AS scanned_through FROM sys_metadata o,json_each(o.value) j WHERE o.key='run_discovery_progress') WHERE id=1`).get()?.scanned_through ?? through - day);
  const sources = await readDiscoverySources(database, from, through);
  const changes: Discovery[] = [];
  const recentChanges = new Map<string, Discovery>();
  const coverageGaps = new Set<string>();
  const receipts = [];
  const context = {
    projects: database.prepare("SELECT id,name FROM biz_project WHERE archived_at IS NULL").all(),
    goals: database.prepare("SELECT id,title,status FROM biz_goal").all(),
    work: database.prepare(`SELECT id,project_id,title,status FROM (SELECT rowid,id,project_id,title,purpose,scope,owner,status,hold_reason,version,created_at FROM biz_work_item WHERE input_id IS NULL) ORDER BY created_at DESC LIMIT 150`).all(),
    schedules: database.prepare("SELECT id,title,next_at,timezone FROM cfg_automation WHERE enabled=1").all(),
  };
  const { content: instructions, skill } = loadBuiltinSkill(workDiscoveryWorkflow);
  const batchSize = 12;
  for (let offset = 0; offset < sources.length; offset += batchSize) {
    const batch = sources.slice(offset, offset + batchSize);
    const { output, ...receipt } = await structuredCodex({ database, category: 'work-discovery', projectId,
      root, model: readDefaultModel(database), developerInstructions: instructions, outputSchema,
      input: { workDiscoveryScan: true, from, through, timezone: 'Asia/Shanghai', sources: batch, ...context,
        candidates: queryWorkDiscoveries(database), earlierSuggestions: [...recentChanges.entries()].slice(-50)
          .map(([id, value]) => ({ id, ...value })) } });
    if (!Array.isArray(output?.discoveries) || !Array.isArray(output.coverageGaps)) throw new Error('发现技能未返回有效结果');
    for (const value of output.discoveries as Discovery[]) {
      if (!value.evidence.length || value.evidence.some(reference => !reference.quote.trim() || !batch.some(source =>
        (reference.source === 'signal' ? source.signalId && source.signalId === reference.signalId
          : source.threadId && source.threadId === reference.threadId && source.turnId === reference.turnId)
        && source.messages.some(message => message.text.includes(reference.quote))))) {
        throw new Error('发现结果的证据不能在本批原文中定位');
      }
      changes.push(value);
      const reference = value.existingRecordId;
      recentChanges.set(reference && recentChanges.has(reference) ? reference : discoveryIdentity(value), value);
    }
    for (const gap of output.coverageGaps) coverageGaps.add(gap);
    receipts.push({ ...receipt, skill });
  }
  return { from, through, changes, coverageGaps: [...coverageGaps], receipts, scanned: sources.length };
}

export function storeWorkDiscoveries(database: DatabaseSync, batch: Awaited<ReturnType<typeof discoverWork>>) {
  const prior = database.prepare(`SELECT scanned_through FROM (SELECT json_extract(j.value,'$.id') AS id,json_extract(j.value,'$.scanned_through') AS scanned_through FROM sys_metadata o,json_each(o.value) j WHERE o.key='run_discovery_progress') WHERE id=1`).get();
  if (prior && prior.scanned_through !== batch.from) throw new Error('发现扫描位置已变更，请重新运行');
  for (const value of batch.changes) saveDiscovery(database, value, batch.through);
  if (database.prepare(`SELECT 1 FROM (SELECT json_extract(j.value,'$.id') AS id,json_extract(j.value,'$.scanned_through') AS scanned_through FROM sys_metadata o,json_each(o.value) j WHERE o.key='run_discovery_progress') WHERE id=1`).get()) {
    database.prepare("UPDATE sys_metadata SET value=json_set(value,'$[0].scanned_through',?) WHERE key='run_discovery_progress'").run(batch.through);
  } else database.prepare(`UPDATE sys_metadata SET value=json_insert(value,'$[#]',json_object('id',1,'scanned_through',?)) WHERE key='run_discovery_progress' AND NOT EXISTS(SELECT 1 FROM (SELECT json_extract(j.value,'$.id') AS id,json_extract(j.value,'$.scanned_through') AS scanned_through FROM sys_metadata o,json_each(o.value) j WHERE o.key='run_discovery_progress') WHERE id IS 1)`).run(batch.through);
}
