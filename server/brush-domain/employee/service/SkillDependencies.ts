export function validateRegistration(input:{id:string;scope:string}) {
  if (!/^[a-zA-Z0-9][\w-]{0,100}$/.test(input.id) || !['global','project'].includes(input.scope)) throw Error('技能标识或范围无效。');
}

export function resolveDependencies(
  roots:readonly Record<string,unknown>[],byId:Map<string,Record<string,unknown>>,
  edges:readonly Record<string,unknown>[],hash:(row:Record<string,unknown>)=>string
) {
  const available=new Set<string>(),issues:string[]=[];
  function visit(id:string,chain:Set<string>,found:Set<string>) {
    if(chain.has(id)) throw Error('技能依赖形成循环：'+id);
    const row=byId.get(id);if(!row) throw Error('技能未登记：'+id);
    if(!row.enabled) throw Error('员工引用的技能已禁用：'+row.name);
    const checksum=hash(row);
    if(checksum!==row.sha256) throw Error('技能文件版本已变化，请刷新登记：'+row.name);
    for(const edge of edges.filter(edge=>edge.skill_id===id)) visit(String(edge.dependency_id),new Set([...chain,id]),found);
    found.add(id);
  }
  for(const root of roots) {
    const found=new Set<string>();
    try {visit(String(root.skill_id),new Set(),found);for(const id of found) available.add(id);}
    catch(error) {issues.push(String(root.skill_id)+'：'+(error as Error).message);}
  }
  if(!available.size) throw Error('没有可用的绑定技能：'+issues.join('；'));
  return {available,issues};
}
