import type { DatabaseSync } from 'node:sqlite';

// 返回指定员工的资料索引。正文仍通过有路径和权限校验的文件入口读取。
export function employeeFiles(db:DatabaseSync, employeeId:string, kind?:'memory'|'knowledge') {
  return db.prepare(`SELECT json_extract(f.value,'$.id') AS id,json_extract(f.value,'$.kind') AS kind,
    json_extract(f.value,'$.name') AS name FROM cfg_digital_employee e,json_each(e.files_json) f
    WHERE e.id=? AND (? IS NULL OR json_extract(f.value,'$.kind')=?) ORDER BY kind,name,id`)
    .all(employeeId,kind ?? null,kind ?? null);
}
