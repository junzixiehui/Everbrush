import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { storagePaths } from '../../brush-infrastructure/persistence/paths.js';

const defaults = ['AGENT.md','KNOWLEDGE.md','MEMORY.md','SKILL.md'];
const folders = ['knowledge','memory','skills'];
const validName = (name:string) => !/^[. ]|[\\/:\x00-\x1f]/.test(name) && /\.(md|markdown|txt)$/i.test(name) && Buffer.byteLength(name)<=180;
const limit = 512*1024;

function ensureDirectory(path:string) {
  mkdirSync(path,{recursive:true,mode:0o700});
  if (realpathSync(path)!==path) throw Error('不支持外部目录链接。');
}

function workspace(root:string,id:string) {
  const base = storagePaths(root).employees;
  ensureDirectory(base);
  const dir = join(base,id);
  ensureDirectory(dir);
  for (const folder of folders) ensureDirectory(join(dir,folder));
  for (const name of defaults) {
    const target = join(dir,name);
    if (!lstatSync(target,{throwIfNoEntry:false})) writeFileSync(target,'',{flag:'wx',mode:0o600});
  }
  return dir;
}

function location(dir:string,key:string) {
  if (defaults.includes(key)) return join(dir,key);
  const [folder,name,...rest]=key.split('/');
  if (rest.length || !folders.includes(folder) || !name || !validName(name)) throw Error('文件名无效。');
  return join(dir,folder,name);
}

function documentAt(path:string) {
  const stat=lstatSync(path);
  if (!stat.isFile() || stat.size>limit) throw Error('文件不可读取或超过限制。');
  const content=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path));
  return {content,version:createHash('sha256').update(content).digest('hex')};
}

export function registerEmployeeDocuments(app:Hono,db:DatabaseSync,root:string) {
  const exists=(id:string)=>/^[\w-]{1,120}$/.test(id) && db.prepare('SELECT 1 FROM cfg_digital_employee WHERE id=? AND retired_at IS NULL').get(id);
  app.get('/api/studio/employees/:id/documents',context=>{
    const id=context.req.param('id');
    if (!exists(id)) return context.json({message:'员工不存在。'},404);
    try {
      const dir=workspace(root,id);
      const key=context.req.query('file');
      if (key) return context.json(documentAt(location(dir,key)));
      const files=folders.flatMap(folder=>readdirSync(join(dir,folder),{withFileTypes:true})
        .filter(entry=>entry.isFile() && validName(entry.name)).map(entry=>folder+'/'+entry.name));
      return context.json([...defaults,...files.sort()]);
    } catch { return context.json({message:'无法读取员工文件，请检查文件路径和权限。'},409); }
  });
  app.post('/api/commands/employees/:id/documents',bodyLimit({maxSize:4*1024*1024}),async context=>{
    const id=context.req.param('id');
    const {file,content,version}=await context.req.json().catch(()=>null) ?? {};
    if (!exists(id)) return context.json({message:'员工不存在。'},404);
    if (typeof file!=='string' || typeof content!=='string' || content.includes('\0') || Buffer.byteLength(content)>limit)
      return context.json({message:'请输入 512 KB 以内的文本。'},400);
    try {
      const path=location(workspace(root,id),file);
      if (version===undefined) {
        if (lstatSync(path,{throwIfNoEntry:false})) return context.json({message:'同名文件已存在。'},409);
        writeFileSync(path,content,{flag:'wx',mode:0o600});
      } else {
        if (documentAt(path).version!==version) return context.json({message:'文件已被修改，请保留编辑内容并重新打开。'},409);
        if (file==='AGENT.md' && ['product-evolution','self-evolution'].includes(id)) {
          const missing=['输入','交付','范围','验收','授权'].filter(name=>!content.split('## '+name+'\n')[1]?.split('\n## ')[0].trim());
          if (missing.length) return context.json({message:'此员工运行需要保留以下二级标题和内容：'+missing.join('、')},400);
        }
        const temp=path+'.'+randomUUID();
        writeFileSync(temp,content,{flag:'wx',mode:0o600});
        try { renameSync(temp,path); } catch (error) { unlinkSync(temp); throw error; }
      }
      return context.json(documentAt(path));
    } catch { return context.json({message:'保存失败，请检查文件名、路径和写入权限。'},409); }
  });
}
