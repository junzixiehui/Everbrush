import type { V2Storage } from '../../../persistence/sqlite/storage';
import { redact } from '../../../observability/events.js';

type ChatEvent = { itemId?: string; delta?: string; item?: {
  id: string; type: string; text?: string; status?: string; command?: string;
  aggregatedOutput?: string; exitCode?: number; server?: string; tool?: string;
} };
export type ChatItem = { id: string; type: 'message' | 'tool'; text: string; status: string;
  command?: string; output?: string; exitCode?: number; tool?: string };

// Keep actual item identity/order, as Orca's structured journal does. Never mix tool receipts into prose.
export function recordRequirementChatEvent(storage: V2Storage, turnId: string, method: string, event: ChatEvent) {
  const item = event.item;
  const id = item?.id ?? event.itemId;
  const messageDelta = method === 'item/agentMessage/delta';
  const outputDelta = method === 'item/commandExecution/outputDelta';
  const lifecycle = method === 'item/started' || method === 'item/completed';
  if (!id || (!messageDelta && !outputDelta && !lifecycle)) return;
  if (lifecycle && !['agentMessage','commandExecution','mcpToolCall','dynamicToolCall'].includes(item?.type ?? '')) return;
  storage.withDatabase(database => {
    const prior = database.prepare(`SELECT data_json FROM (SELECT coalesce(legacy_sequence,sequence) AS sequence,turn_id,item_id,payload_json AS data_json FROM log_timeline WHERE stream='requirement') WHERE turn_id=? AND item_id=?`).get(turnId, id);
    const data: ChatItem = prior ? JSON.parse(String(prior.data_json)) : {
      id, type: messageDelta || item?.type === 'agentMessage' ? 'message' : 'tool', text: '', status: 'running',
    };
    if (messageDelta) data.text = redact((data.text + (event.delta ?? '')).slice(-100000));
    if (outputDelta) data.output = redact(((data.output ?? '') + (event.delta ?? '')).slice(-16000));
    if (item) {
      data.status = item.status ?? (method === 'item/completed' ? 'completed' : 'running');
      if (typeof item.text === 'string') data.text = redact(item.text.slice(-100000));
      if (item.command) data.command = redact(item.command.slice(0, 6000));
      if (typeof item.aggregatedOutput === 'string') data.output = redact(item.aggregatedOutput.slice(-16000));
      if (typeof item.exitCode === 'number') data.exitCode = item.exitCode;
      if (item.tool) data.tool = [item.server, item.tool].filter(Boolean).join(' / ');
    }
    if (prior) database.prepare("UPDATE log_timeline SET payload_json=? WHERE stream='requirement' AND  turn_id=? AND item_id=?").run(JSON.stringify(data),turnId,id);
    else database.prepare(`WITH input_row(turn_id,item_id,data_json) AS (VALUES (?,?,?))
INSERT INTO log_timeline(stream,legacy_sequence,turn_id,item_id,payload_json,type,occurred_at) VALUES('requirement',NULL,(SELECT turn_id FROM input_row),(SELECT item_id FROM input_row),(SELECT data_json FROM input_row),'requirement.chat.item',(SELECT created_at FROM (SELECT id,requirement_id,prompt,answer,status,error,created_at FROM run_conversation_turn WHERE channel='requirement') WHERE id=(SELECT turn_id FROM input_row)))`).run(turnId,id,JSON.stringify(data));
  });
}
