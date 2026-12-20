import { readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const codeDirectories = new Set(['src', 'source', 'lib', 'bin', 'include', 'build', 'dist', 'target', 'node_modules', 'vendor', 'coverage', 'test', 'tests', 'tools', 'scripts', 'config']);
const codeMarkers = new Set(['src', 'node_modules', 'package.json', 'pom.xml', 'go.mod', 'rust-toolchain', 'rust-toolchain.toml', 'pyproject.toml', 'build.gradle', 'build.gradle.kts', 'Makefile']);
const sourceExtension = /\.(?:[cm]?[jt]sx?|java|kt|scala|go|py|rb|rs|php|swift|c|cc|cpp|h|hpp|cs|sh|sql|vue|svelte|css)$/i;
const documentExtension = /\.(?:md|markdown|txt|rst|adoc|pdf|docx?|xlsx?|pptx?|csv|odt|ods|odp)$/i;

export async function readProjectContext(database: DatabaseSync, projectId: string) {
  const project = database.prepare(`SELECT (SELECT r.local_path FROM (SELECT project_id,id AS resource_id,purpose,allowed_actions_json FROM biz_resource WHERE project_id IS NOT NULL) pr JOIN biz_resource r ON r.id=pr.resource_id
    WHERE pr.project_id=p.id AND r.local_path IS NOT NULL ORDER BY r.id LIMIT 1) AS path
    FROM biz_project p WHERE p.id=? AND p.archived_at IS NULL`).get(projectId);
  if (!project) return null;
  if (typeof project.path !== 'string' || !isAbsolute(project.path)) return [];
  const root = project.path;
  const entries = await readdir(root, { withFileTypes: true });
  const materials: { name: string; kind: 'directory' | 'document' }[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isFile() && documentExtension.test(entry.name)) materials.push({ name: entry.name, kind: 'document' });
    if (!entry.isDirectory() || codeDirectories.has(entry.name.toLowerCase())) continue;
    const children = await readdir(join(root, entry.name), { withFileTypes: true });
    if (!children.some(child => codeMarkers.has(child.name) || (child.isFile() && sourceExtension.test(child.name)))) {
      materials.push({ name: entry.name, kind: 'directory' });
    }
  }
  return materials.sort((first, second) => first.kind.localeCompare(second.kind) || first.name.localeCompare(second.name, 'zh-CN'));
}
