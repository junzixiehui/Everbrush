import type {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';

export const registeredSkillFields='id,path,name,description,version,scope,sha256,enabled,revision,updated_at';

export function bindSkill(db:DatabaseSync,employee:string,skill:string,bind=true) {
  const updated=db.prepare(`UPDATE cfg_digital_employee SET skill_ids=CASE
    WHEN ? THEN CASE WHEN EXISTS(SELECT 1 FROM json_each(skill_ids) WHERE value=?) THEN skill_ids
      ELSE json_insert(skill_ids,'$[#]',?) END
    ELSE (SELECT json_group_array(value) FROM json_each(skill_ids) WHERE value<>?) END
    WHERE id=? AND retired_at IS NULL AND EXISTS(SELECT 1 FROM cfg_skill WHERE id=? AND path IS NOT NULL)`)
    .run(Number(bind),skill,skill,skill,employee,skill);
  if(!updated.changes) throw Error('员工不存在或技能未登记');
}

export function absorbDiscovery(db:DatabaseSync,id:string,path:string) {
  const found=db.prepare(`SELECT id FROM cfg_skill WHERE canonical_path=? AND path IS NULL AND discovery_id IS NOT NULL
    AND scope_id IS NULL AND id<>?`).get(path,id);
  if(!found) return;
  const transferred=db.prepare(`UPDATE cfg_skill SET
    (discovery_id,canonical_path,local_name,local_description,domain,stages_json,last_seen_at,toolbox_id,classification_json)=
    (SELECT discovery_id,canonical_path,local_name,local_description,domain,stages_json,last_seen_at,toolbox_id,classification_json
    FROM cfg_skill WHERE id=?) WHERE id=? AND path=?`).run(found.id!,id,path);
  if(!transferred.changes) throw Error('技能登记未生效');
  db.prepare('DELETE FROM cfg_skill WHERE id=? AND path IS NULL AND scope_id IS NULL').run(found.id!);
}

export function saveSkillVersion(db:DatabaseSync,id:string,version:number,source:{metadata:string}|{candidate:string}) {
  const published='metadata' in source;
  const snapshot=JSON.stringify({skill_id:id,revision:published?version:null,metadata_json:published?source.metadata:null,
    version:published?null:version,candidate_id:published?null:source.candidate,location:null,content_hash:null,
    status:published?'published':'generating'});
  db.prepare(`INSERT INTO sys_object_version(object_type,object_id,version,snapshot_json,content_hash)
    VALUES (?,?,?,?,?)`).run(published?'skill':'skill_draft',id,version,snapshot,createHash('sha256').update(snapshot).digest('hex'));
}

export function finishSkillDraft(db:DatabaseSync,candidate:string,artifact?:{location:string,hash:string}) {
  const previous=db.prepare("SELECT snapshot_json FROM sys_object_version WHERE object_type='skill_draft' AND candidate_id=?").get(candidate);
  if(!previous) throw Error('技能草稿不存在');
  const snapshot=JSON.stringify({...JSON.parse(String(previous.snapshot_json)),status:artifact?'draft':'failed',
    location:artifact?.location??null,content_hash:artifact?.hash??null});
  const saved=db.prepare(`UPDATE sys_object_version SET snapshot_json=?,content_hash=?
    WHERE object_type='skill_draft' AND candidate_id=? AND snapshot_json=?`)
    .run(snapshot,createHash('sha256').update(snapshot).digest('hex'),candidate,previous.snapshot_json!);
  if(!saved.changes) throw Error('技能草稿已变化');
}
