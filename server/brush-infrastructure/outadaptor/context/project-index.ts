import type { DatabaseSync } from 'node:sqlite';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { localProfile } from '../../../../shared/navigation.js';

export function projectRoots(db:DatabaseSync, ids?:string[]) {
  const rows=db.prepare(`SELECT p.id,p.name,p.purpose,r.local_path,r.id AS resource
    FROM biz_project p JOIN biz_resource r ON r.project_id=p.id
    WHERE p.owner=? AND p.archived_at IS NULL AND r.local_path IS NOT NULL
    AND 'read' IN (SELECT value FROM json_each(r.allowed_actions_json))
    AND (? IS NULL OR p.id IN (SELECT value FROM json_each(?))) ORDER BY p.id,r.id`)
    .all(localProfile.mis,ids?1:null,JSON.stringify(ids??[]));
  return rows.flatMap(row=>{
    try {
      const root=String(row.local_path);
      if (realpathSync(root)!==root || !statSync(root).isDirectory()) return [];
      return [{id:String(row.id),name:String(row.name),purpose:String(row.purpose??''),resource:String(row.resource),
        root,repository:statSync(join(root,'.git'),{throwIfNoEntry:false})?.isDirectory()??false}];
    } catch {return [];}
  });
}

function markdown(root:string,file:string) {
  try {
    if (!file.startsWith(root+sep) || realpathSync(file)!==file || !file.endsWith('.md') ||
        relative(root,file).split(sep).some(part=>part.startsWith('.'))) return '';
    const info=statSync(file);
    if (!info.isFile() || info.size>512_000) return '';
    return readFileSync(file,'utf8');
  } catch {return '';}
}

function links(file:string,body:string) {
  return body.split('\n').flatMap(line=>[...line.matchAll(/\[([^\]]+)\]\(<?([^)>]+)>?\)/g)].flatMap(([,label,href])=>{
    if (/^(?:[a-z]+:|#)/i.test(href)) return [];
    try {
      const path=resolve(dirname(file),decodeURIComponent(href.split('#')[0]));
      return [{label,path,line:line.slice(0,200)}];
    } catch {return [];}
  }));
}

// An index is a routing hint. It never grants read access to the directory it points to.
export function routeProjects(db:DatabaseSync,query:string) {
  const terms=(query.toLowerCase().match(/[a-z0-9][a-z0-9._-]+|[\p{Script=Han}]{2,}/gu)??[])
    .filter(t=>!/^\d+$/.test(t)).slice(0,12);
  function relevance(label:string) {
    const name=label.toLowerCase();
    let best=0;
    for(const term of terms) {
      if (term===name) return 100;
      if (name.includes(term)) best=Math.max(best,term.length*3);
      if (!/\p{Script=Han}/u.test(term)) continue;
      for(let width=Math.min(8,term.length);width>=2;--width) {
        for(let i=0;i<=term.length-width;i++) {
          const part=term.slice(i,i+width);
          if (!['项目','报告','目标','工作','资料','个人','完成','技术','学习'].includes(part) && name.includes(part))
            best=Math.max(best,width*2);
        }
      }
    }
    return best;
  }
  if (!terms.length) return [];
  const roots=projectRoots(db);
  const matches=new Map<string,{id:string;name:string;via:string;reference:string;registered:boolean;score:number}>();
  for (const project of roots) {
    function rank(text:string,via:string,reference:string,target=project,registered=true) {
      const score=relevance(reference)*5+relevance(text);
      const key=registered?target.id:target.id+reference;
      if (score>(matches.get(key)?.score??0)) matches.set(key,{id:target.id,name:target.name,via,reference,registered,score});
    }
    rank(project.name+' '+project.purpose+' '+basename(project.root),project.name,project.name);
    const entry=join(project.root,'AGENTS.md');
    const primary=links(entry,markdown(project.root,entry));
    const indexes=primary.filter(l=>l.path.endsWith('.md') && /索引|仓库|清单|入口|目录|index/i.test(l.label)).slice(0,8);
    for(const index of indexes) {
      for(const link of links(index.path,markdown(project.root,index.path))) {
        const target=roots.filter(r=>link.path===r.root||link.path.startsWith(r.root+sep)).sort((a,b)=>b.root.length-a.root.length)[0];
        rank(link.line.split(' · 最近本地提交')[0],project.name+'/'+relative(project.root,index.path),link.label,target??project,!!target);
      }
    }
  }
  return [...matches.values()].sort((a,b)=>b.score-a.score).slice(0,12);
}

export function projectSpaces(db:DatabaseSync,ids:string[]) {
  return projectRoots(db,ids).map(({id,root,resource,repository})=>({
    id,resource,directory:basename(root),repository,
    readme:markdown(root,join(root,'README.md')).slice(0,1400)
  }));
}
