import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export const projectDirectoryQuery = `SELECT r.id,r.local_path FROM (SELECT project_id,id AS resource_id,purpose,allowed_actions_json FROM biz_resource WHERE project_id IS NOT NULL) pr
  JOIN biz_resource r ON r.id=pr.resource_id
  WHERE pr.project_id=? AND r.local_path IS NOT NULL ORDER BY r.id LIMIT 1`;

export class ProjectDirectoryError extends Error {}

export function verifyProjectDirectory(directory) {
  if (typeof directory !== 'string' || !isAbsolute(directory)) throw new ProjectDirectoryError('项目未登记绝对本地路径。');
  try {
    if (statSync(directory).isDirectory()) return realpathSync(directory);
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
  throw new ProjectDirectoryError('项目路径不存在、不是目录或不可访问。');
}
