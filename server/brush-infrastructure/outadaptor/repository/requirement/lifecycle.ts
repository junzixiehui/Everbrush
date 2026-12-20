import type { DatabaseSync } from 'node:sqlite';
import { operations } from '../../../persistence/operation';
import { requirementCreatedCutoff } from '../../../../brush-domain/requirement/service/history';

export function removeRequirement(database: DatabaseSync, id: string) {
  database.prepare(`DELETE FROM sys_object_version WHERE object_type='issue_observation'
    AND (json_extract(snapshot_json,'$.space_id'),json_extract(snapshot_json,'$.issue_id')) IN
    (SELECT space_id,issue_id FROM biz_requirement WHERE requirement_id=?)`).run(id);
  database.prepare("DELETE FROM run_conversation_turn WHERE channel='requirement' AND requirement_id=?").run(id);
  database.prepare("DELETE FROM biz_requirement_document WHERE requirement_id=?").run(id);
  operations(database,'requirement').removeForRequirement(id);
  database.prepare("DELETE FROM biz_requirement WHERE requirement_id=? AND disposition IS NULL").run(id);
  database.prepare(`UPDATE biz_requirement SET revision=NULL,project_id=NULL,title=NULL,version=NULL,current_json=NULL,
    space_id=NULL,issue_id=NULL,source_json=NULL WHERE requirement_id=?`).run(id);
  database.prepare("DELETE FROM sys_object_version WHERE object_type='requirement' AND object_id=?").run(id);
}

export function archiveHistoricalRequirements(database: DatabaseSync) {
  database.prepare(`UPDATE biz_requirement SET source_key=space_id||':'||issue_id,disposition='archived',recorded_at=?
    WHERE disposition IS NULL AND space_id IS NOT NULL AND json_extract(source_json,'$.createdAt')>0
    AND json_extract(source_json,'$.createdAt')<?`)
    .run(Date.now(), requirementCreatedCutoff);
}
