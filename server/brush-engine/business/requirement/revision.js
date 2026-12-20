export function advanceRequirement(db,revision) {
  const current=JSON.parse(revision.snapshot_json).snapshot_json;
  const {projectId,title,version}=JSON.parse(current);
  db.prepare(`INSERT INTO biz_requirement(requirement_id,revision,project_id,title,version,current_json)
    VALUES(?,?,?,?,?,?) ON CONFLICT(requirement_id) DO UPDATE SET revision=excluded.revision,
    project_id=excluded.project_id,title=excluded.title,version=excluded.version,current_json=excluded.current_json
    WHERE revision IS NULL OR revision<excluded.revision`)
    .run(revision.object_id,revision.version,projectId??null,title,version??null,current);
}
