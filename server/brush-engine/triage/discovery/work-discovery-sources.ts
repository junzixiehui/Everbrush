import type { DatabaseSync } from 'node:sqlite';
import { CodexClient } from '../../../brush-infrastructure/outadaptor/runtime/codex-client.js';

type Message = { role: string; text: string };
export type DiscoverySource = {
  signalId?: string; threadId?: string; turnId?: string;
  occurredAt: number; directory?: string; messages: Message[];
};

export function personalCodexHistoryEnabled() {
  return process.env.EVERBRUSH_PERSONAL_CODEX_HISTORY === '1';
}

function milliseconds(timestamp: number) {
  return timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp;
}

export async function readDiscoverySources(database: DatabaseSync, from: number, through: number) {
  const signals: DiscoverySource[] = database.prepare(`SELECT s.id,s.received_at,c.payload_json
    FROM (SELECT sequence AS rowid,id,routed_source AS source_id,external_event_id,content_hash,payload_ref,received_at,status FROM run_signal WHERE external_event_id IS NOT NULL) s JOIN (SELECT id AS signal_id,json_extract(snapshot_json,'$.content.data') AS payload_json FROM run_signal WHERE external_event_id IS NOT NULL) c ON c.signal_id=s.id
    WHERE s.received_at>? AND s.received_at<=? AND s.source_id IS NOT 'scheduled-task' AND s.status<>'rejected'
    ORDER BY s.received_at,s.id`).all(from, through).map(row => {
    const payload = JSON.parse(String(row.payload_json));
    return { signalId: String(row.id), occurredAt: Number(row.received_at),
      messages: [{ role: String(payload.sender), text: String(payload.content) }] };
  });
  const histories = personalCodexHistoryEnabled() ? [true, false] : [false];
  const turns = await Promise.all(histories.map(readPersonalHistory =>
    readHistory(readPersonalHistory, from, through)));
  return [...signals, ...turns.flat()].sort((first, second) => first.occurredAt - second.occurredAt);
}

async function readHistory(readPersonalHistory: boolean, from: number, through: number) {
  const client = new CodexClient(() => {}, () => {}, false, readPersonalHistory);
  try {
    await client.initialize();
    return await readRecentTurns(client, from, through);
  } finally {
    client.close();
  }
}

export async function readRecentPersonalCodexTurns(from: number, through: number, excluded: ReadonlySet<string> = new Set()) {
  if (!personalCodexHistoryEnabled()) {
    return [];
  }
  const client = new CodexClient(() => {}, () => {}, false, true);
  try {
    await client.initialize();
    return await readRecentTurns(client, from, through, { activeOnly: true, limit: 8, excluded });
  } finally { client.close(); }
}

async function readRecentTurns(client: CodexClient, from: number, through: number,
  options?: { activeOnly: boolean; limit: number; excluded: ReadonlySet<string> }) {
  const sources: DiscoverySource[] = [];
  for (const archived of options?.activeOnly ? [false] : [false, true]) {
    let cursor: string | null = null;
    do {
      const page = await client.request('thread/list', { sortKey: 'updated_at', archived, cursor, ...(options ? { limit: options.limit } : {}) });
      cursor = options ? null : page.nextCursor;
      for (const thread of options ? page.data.slice(0, options.limit) : page.data) {
        if (milliseconds(thread.updatedAt) <= from) { cursor = null; break; }
        const history = await client.request('thread/read', { threadId: thread.id, includeTurns: true });
        for (const turn of history.thread.turns) {
          const occurredAt = milliseconds(turn.completedAt ?? turn.startedAt ?? thread.updatedAt);
          if ((options ? turn.status !== 'completed' || options.excluded.has(`chat:${thread.id}:${turn.id}`) : turn.status === 'inProgress') || occurredAt <= from || occurredAt > through) continue;
          const messages: Message[] = turn.items.flatMap((item: {
            type: string; text?: string; content?: { type: string; text?: string }[];
          }) => item.type === 'userMessage'
            ? (item.content ?? []).filter(part => part.type === 'text' && part.text)
              .map(part => ({ role: 'user', text: part.text! }))
            : item.type === 'agentMessage' && item.text ? [{ role: 'assistant', text: item.text }] : []);
          if (messages.some(message => message.role === 'user' && message.text.startsWith('{"workDiscoveryScan":'))) continue;
          if (messages.length) sources.push({ threadId: thread.id, turnId: turn.id,
            directory: thread.cwd, occurredAt, messages });
        }
      }
    } while (cursor);
  }
  return sources;
}
