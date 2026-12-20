import type { DatabaseSync } from 'node:sqlite';
import { localProfile } from '../../../../shared/navigation.js';
import type { ProjectConfiguration } from '../../../../shared/project-configuration';

export function executionProjects(database:DatabaseSync, projectCatalog?:DatabaseSync) {
  const projects = database.prepare(`SELECT snapshot_json FROM (SELECT json_extract(snapshot_json,'$.project_id') AS project_id,json_extract(snapshot_json,'$.revision') AS revision,json_extract(snapshot_json,'$.snapshot_json') AS snapshot_json,json_extract(snapshot_json,'$.actor_ref') AS actor_ref,json_extract(snapshot_json,'$.changed_at') AS changed_at,json_extract(snapshot_json,'$.change_reason') AS change_reason FROM sys_object_version WHERE object_type='project') GROUP BY project_id HAVING revision=MAX(revision)`)
    .all().map(row => JSON.parse(String(row.snapshot_json)) as Pick<ProjectConfiguration, 'id' | 'name' | 'resourceBindings'>);
  if (!projects.length && projectCatalog?.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN ('biz_project','biz_resource')").get()?.count === 2) {
    const entries = projectCatalog.prepare("SELECT id,name FROM biz_project WHERE archived_at IS NULL AND owner=? ORDER BY name,id").all(localProfile.mis);
    const repositories = projectCatalog.prepare(`SELECT r.local_path FROM biz_resource r
      WHERE r.project_id=? AND 'read' IN (SELECT value FROM json_each(r.allowed_actions_json)) AND r.kind='repository' AND r.local_path IS NOT NULL ORDER BY r.local_path`);
    for (const entry of entries) projects.push({
      id: String(entry.id),
      name: String(entry.name),
      resourceBindings: repositories.all(entry.id!).map(row => ({
        resourceRef: { kind: 'repository', location: String(row.local_path) }, purpose: '', scopeRef: { includes: '' },
      })),
    });
  }
  return projects;
}
