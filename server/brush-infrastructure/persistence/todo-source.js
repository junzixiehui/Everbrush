import { inboxSource } from '../../brush-engine/signal/ingress/todo-source.js';
import { connectedSource } from './signal-fact.js';

// Explicit local setup only. Existing source policies, including disabled sources, take precedence.
export function registerTodoSource(database) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const now = Date.now();
    const record = { id: connectedSource, name: '系统工作入口', revision: 1, adapterRef: connectedSource, status: 'enabled' };
    const snapshot = JSON.stringify({ source_id: connectedSource, revision: 1,
      snapshot_json: JSON.stringify(record), changed_at: now, actor_ref: 'system' });
    database.prepare(`INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,created_at,created_by,content_hash)
      VALUES('signal_source',?,1,?,?,'system',everbrush_hash(?)) ON CONFLICT(object_type,object_id,version) DO NOTHING`)
      .run(connectedSource, snapshot, now, snapshot);
    database.prepare(`INSERT INTO cfg_signal_source(id,name,skill_path,external_scope,enabled)
      VALUES(?,'外部待办','local:inbox-todo',?,1) ON CONFLICT(id) DO NOTHING`).run(inboxSource, inboxSource);
    const source = database.prepare('SELECT enabled,skill_path,external_scope FROM cfg_signal_source WHERE id=?').get(inboxSource);
    if (!source.enabled || source.skill_path !== 'local:inbox-todo' || source.external_scope !== inboxSource) {
      throw Error('待办来源已停用或标识被占用，请检查原配置');
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
