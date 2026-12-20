import type { DatabaseSync } from 'node:sqlite';
type Domain = 'goal' | 'project' | 'signal_config' | 'signal_delivery' | 'requirement' | 'execution' | 'requirement_sync';
export function operations(db: DatabaseSync, domain: Domain) {
  return {
    get(key:string) {
      return db.prepare('SELECT request_hash,result_json FROM run_operation WHERE domain=? AND operation_key=?').get(domain,key);
    },
    save(key:string,hash:string,result:unknown,ignoreDuplicate=false) {
      const insert=ignoreDuplicate?'INSERT OR IGNORE':'INSERT';
      db.prepare(`${insert} INTO run_operation(domain,operation_key,request_hash,result_json,created_at) VALUES (?,?,?,?,?)`)
        .run(domain,key,hash,JSON.stringify(result),Date.now());
    },
    removeForRequirement(id:string) {
      if(domain!=='requirement') throw Error('Expected requirement operations');
      db.prepare("DELETE FROM run_operation WHERE domain=? AND json_extract(result_json,'$.id')=?").run(domain,id);
    }
  };
}
