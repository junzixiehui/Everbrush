import type { DatabaseSync } from 'node:sqlite';
import type { WorkItemRepository } from '../../../brush-engine/execution/workitem/WorkItemRepository';

// Reuse the caller's transaction for admission, planning, recovery and acceptance.
export function workItems(database: DatabaseSync): WorkItemRepository {
  return {
    insert(item) {
      database.prepare(`INSERT INTO biz_work_item(id,input_id,title,criteria_json,status,created_at)
        VALUES (?,?,?,?,?,?)`).run(item.id, item.inputId, item.title, JSON.stringify(item.criteria), item.status, item.createdAt);
    },
    advance(id, status, acceptedAt) {
      database.prepare(`UPDATE biz_work_item SET status=?,revision=revision+1,
        accepted_at=COALESCE(?,accepted_at) WHERE id=?`).run(status, acceptedAt ?? null, id);
    },
    recordAcceptance(id, acceptedAt) {
      database.prepare("UPDATE biz_work_item SET accepted_at=? WHERE id=?").run(acceptedAt, id);
    },
  };
}
