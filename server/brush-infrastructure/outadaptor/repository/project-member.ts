import type {DatabaseSync} from 'node:sqlite';

export function bindMember(db:DatabaseSync,project:string,employee:string,enabled=true){
  if(enabled&&!db.prepare('SELECT 1 FROM cfg_digital_employee WHERE id=? AND retired_at IS NULL').get(employee))
    throw Error('关联员工不存在');
  const changed=db.prepare(`UPDATE biz_project SET employee_ids=CASE
    WHEN ? THEN CASE WHEN EXISTS(SELECT 1 FROM json_each(employee_ids) WHERE value=?) THEN employee_ids
      ELSE json_insert(employee_ids,'$[#]',?) END
    ELSE (SELECT json_group_array(value) FROM json_each(employee_ids) WHERE value<>?) END WHERE id=?`)
    .run(Number(enabled),employee,employee,employee,project);
  if(!changed.changes)throw Error('关联项目不存在');
}
