export function relevanceFor(query:string) {
  const tokens=[...new Set(query.slice(0,2000).toLowerCase().match(/[a-z0-9]{2,}|[\p{Script=Han}]{2,}/gu)??[])];
  const terms=tokens.flatMap(t=>/^[a-z0-9]+$/.test(t)?[t]:Array.from({length:t.length-1},(_,i)=>t.slice(i,i+2))).slice(0,60);
  const relevance=(text:string)=>terms.reduce((sum,t)=>sum+Number(text.toLowerCase().includes(t)),0);
  return relevance;
}

export function excerpt(body:string, account:string, terms:string[], limit=1800) {
  const clean=body.replace(/!\[[^\]]*\]\([^)]+\)/g,'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1')
    .replace(/<[^>]{1,300}>/g,' ').replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
  if (clean.length<=limit) return clean;
  const matches=[...new Set([account,...terms])].map(key=>clean.indexOf(key)).filter(i=>i>=0);
  const ranges=[[0,500],...matches.slice(0,limit>1800?10:4).map(i=>[Math.max(0,i-100),i+550]),[500,limit]];
  const used=new Set<number>();
  return ranges.map(([from,to])=>{
    let value='';
    for(let i=from;i<Math.min(to,clean.length);i++) if(!used.has(i)) {used.add(i);value+=clean[i];}
    return value;
  }).filter(Boolean).join('\n…\n').slice(0,limit);
}

export function chooseSources<T extends {skill:{id:string}}>(plan:{choices:number[];queries:string[];reason:string},options:T[]) {
  if (!Array.isArray(plan?.choices) || !Array.isArray(plan?.queries) || !plan.reason?.trim()) throw Error('来源研判返回内容不完整。');
  const picks:number[]=plan.choices;
  if (!picks.length || picks.some(i=>!Number.isInteger(i)||!options[i]) ||
      new Set(picks.map(i=>options[i].skill.id)).size!==picks.length) throw Error('没有找到合适的来源和承接人，请核对检索范围。');
  return picks.map(i=>options[i]);
}

export function mergeSources<T extends {url:string;hash:string;updated:number}>(runs:readonly {documents:readonly T[]}[]) {
  const unique=new Map<string,T>();
  const conflicts=new Set<string>();
  for (const run of runs) for (const doc of run.documents) {
    const prior=unique.get(doc.url);
    if (prior && prior.hash!==doc.hash) conflicts.add(doc.url);
    if (!prior || prior.updated<doc.updated) unique.set(doc.url,doc);
  }
  const documents=[...unique.values()];
  return {documents,conflicts};
}
