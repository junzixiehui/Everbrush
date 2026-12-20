import type { DatabaseSync } from 'node:sqlite';
import type { V2Storage } from '../../brush-infrastructure/persistence/sqlite/storage';
import { evolutionEmployee } from './employee';
import { issueList } from './inspection';

export const normalize=(value:string)=>value.toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
function tokens(value:string) {
  const aliases:Record<string,string>={pipeline:'工作流',workflow:'工作流',contract:'契约',website:'网站',ui:'界面'};
  value=value.replace(/\b[a-z]+\b/gi,word=>aliases[word.toLowerCase()]||word);
  const parts=value.toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]+/gu)||[];
  return new Set(parts.flatMap(part=>/^[a-z0-9]+$/.test(part)?[part]:Array.from({length:Math.max(0,part.length-1)},(_,i)=>part.slice(i,i+2))));
}
function similarity(request:string,document:string) {
  const query=tokens(request),target=tokens(document);
  const shared=[...query].filter(token=>target.has(token));
  return {score:shared.length/Math.max(1,query.size),shared};
}
export function matchEvolution(db:DatabaseSync,storage:V2Storage,root:string,request:string) {
  const matches=issueList(storage).map(issue=>{
    const evidence=storage.withDatabase(v2=>v2.prepare("SELECT evidence FROM log_evolution_occurrence WHERE issue_id=? ORDER BY created_at DESC LIMIT 5").all(issue.id));
    const title=String(issue.title),exact=normalize(title)===normalize(request);
    const match=similarity(request,title+' '+String(issue.category)+' '+String(issue.criteria)+' '+evidence.map(row=>row.evidence).join(' '));
    return {id:issue.id,title,projectId:issue.project_id,owner:issue.owner,status:issue.status,
      kind:exact?'exact':'possible',score:exact?1:match.score,basis:exact?'规范化标题相同':'共同词项：'+match.shared.join('、')};
  }).filter(match=>match.score>=0.18).sort((a,b)=>b.score-a.score).slice(0,8);
  const employees=db.prepare("SELECT id,name,responsibility FROM cfg_digital_employee WHERE retired_at IS NULL AND enabled=1 AND id IN ('self-evolution','product-evolution')").all().map(employee=>{
    let description=String(employee.responsibility);
    try{const definition=evolutionEmployee(db,root,storage,String(employee.id));description+=' '+definition.instructionRef.instructions+' '+JSON.stringify(definition.capabilitySpecs);}catch{/* Missing bindings are exposed by health, not hidden as a successful load. */}
    const match=similarity(request,description);
    const related=matches.filter(issue=>issue.owner===employee.id);
    return {id:String(employee.id),name:String(employee.name),score:(request.includes(String(employee.name))?10:0)+match.score*0.4+related.slice(0,3).reduce((sum,issue)=>sum+issue.score,0),basis:'职责共同词项：'+match.shared.join('、')+(related.length?'；相关事项：'+related.slice(0,3).map(issue=>issue.title).join('；'):'')};
  }).sort((a,b)=>b.score-a.score);
  return {matches,employees,owner:employees[0]?.score>0?String(employees[0].id):null,basis:employees[0]?.basis||'缺少匹配依据，请显式选择'};
}
