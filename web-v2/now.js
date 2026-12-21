(()=>{
 const page='此刻';
 const esc=v=>encode(v??'');
 const parse=(s,fallback={})=>{try{return JSON.parse(s)||fallback}catch{return fallback}};
 const stamp=t=>t?new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'';
 const text=v=>Array.isArray(v)?v.map(text).filter(Boolean).join('\n'):typeof v==='object'&&v?text(v.summary||v.title||v.label||v.description||v.content||v.requirement||v.text||v.reason||v.path||''):String(v??'');
 const para=v=>text(v)?'<p>'+esc(text(v))+'</p>':'';
 const section=(h,v)=>text(v)?'<h3>'+h+'</h3>'+para(v):'';
 const fold=(h,v)=>v?'<details><summary>'+h+'</summary>'+v+'</details>':'';
 const button=(id,name,cls='jump row')=>'<button type="button" class="'+cls+'" data-now="'+id+'">'+name+'</button>';
 const request=async path=>{const res=await fetch('/api/'+path);if(!res.ok)throw Error('读取失败');return res.json()};
 const learningKinds={experience:'经验',skill:'技能',knowledge:'知识',prompt:'提示词'};
 const learningStates={review:'待确认',pending:'待保存',running:'保存中',failed:'保存失败',saved:'已保存'};
 const jobStates={clarification:'等待补充',acceptance:'待验收',retry:'执行失败',target:'选择项目与仓库',write_grant:'等待授权',inspect:'结果待核对'};
 const colors={...statusColors,等待补充:'#d18b2e',待审批:'#9060bb',待核对:'#4a81bc',执行失败:'#c14b49'};
 const rows=new Map(),inbox=[],running=[],signals=[],deliveries=[];
 let learningId=-1;
 let expandedCards=false,visibleCards=[],lastStatus='';
 let learning=[],learnPage,learnError=false,filters={},learnFilters={},approved=false,expanded=false,allSignals=false,loading=true,error=false,serial=0,pageNo=1;
 function add(list,v){
   v.id=v.learning?learningId--:inbox.length+running.length+signals.length+deliveries.length;
   v.skills=(v.skills||[]).filter(Boolean);rows.set(v.id,v);list.push(v)
 }
 function collect(o,cases,att){
   const removed=new Set(o.removedAttentionIds),active=x=>!removed.has(x.id);
   const project=id=>o.projects.find(v=>v.id===id)?.name;
   const intake=v=>add(inbox,v);
   for(const i of att.items){
     const work=i.work,job=i.job,delivery=work?.delivery;
     if(!active(job||work))continue;
     const evidence=parse(delivery?.evidence_json);
     const tasks=evidence.tasks||[];
     intake({raw:i,key:(job||work).id,kind:'execution',tasks,
       title:i.title||jobStates[i.kind],type:i.category||'其他',status:jobStates[i.kind]||'待核对',employee:i.employeeName,skills:i.skills,project:i.projectName,
       summary:job?.reason||tasks.at(-1)?.result?.summary||i.instruction||'查看处理依据',time:stamp(delivery?.created_at),input:i.inputId,
       details:section('完成标准',parse(work?.criteria_json,[]))+section('待选项目',i.options)+section('仓库',i.repository)+
        (delivery?'<h3>验收交付 · 第 '+esc(delivery.version)+' 版</h3>':'')+
        tasks.map(t=>'<div class="now-result"><strong>'+esc(t.title)+'</strong>'+para(t.result?.summary)+section('仍需核实',t.result?.limitations)+fold('查看依据',para(t.result?.evidence))+'</div>').join('')+
        fold('核对结果',(evidence.checks||[]).map(v=>para([v.criterion,v.verdict==='passed'?'已核验':'需人工判断'])).join(''))})
   }
   for(const v of o.signals){
     const item={raw:v,key:v.id,kind:'signal',title:v.title||v.payload?.content||v.source_name,summary:v.routing_reason||v.payload?.content||v.source_name,project:project(v.project_id),type:'信号',time:stamp(v.received_at),source:v.source_name,
       details:section('原始诉求',v.payload?.content)+section('来源',v.source_name)+section('处理结果',v.routing_reason||v.routed_work_title),caseId:v.case_id};
     const needsContext=v.routing_outcome==='human'&&v.status==='needs_input';
     if(needsContext){
       item.summary=v.routing_reason?.replace(/。请补充[^。]*。?$/,'。')||'缺少判断这条消息应由谁处理的上下文。';
       item.details=section('发起人',v.payload?.sender)+section('原始消息',v.payload?.content);
     }
     add(signals,{...item,status:v.case_id?'已转为工作':v.status==='ignored'?'已忽略':needsContext?'信息不足':'已接收'});
     if(needsContext&&active(v))intake({...item,status:'信息不足'})
   }
   for(const v of o.requirementClarifications.filter(active))intake({raw:v,key:v.id,kind:'clarification',title:v.title,type:'需求',status:v.status==='failed'?'执行失败':['running','queued'].includes(v.status)?'正在核对':'等待补充',
     employee:v.employee_name,skills:v.skills,project:v.project_name,summary:v.summary,details:section('需要确认',v.questions)+section('上次答复',v.last_reply)+section('未完成原因',v.error)+fold('澄清报告',para(v.report))});
   for(const v of o.workflowApprovals.filter(active))intake({raw:v,key:v.id,kind:'workflow',title:v.title,type:v.category||'其他',status:v.kind==='acceptance'?'待验收':'待审批',employee:v.employeeName,project:v.projectName,skills:v.skills,summary:v.instruction,details:section('当前节点',v.node)});
   const delivered=new Set();
   for(const d of o.requirementDeliveries){
     const active=d.status==='running';if(active)delivered.add(d.caseId);
     add(active?running:deliveries,{title:d.title||d.requirementTitle,type:'需求',status:({succeeded:'待提测',failed:d.stage==='verification'?'验收未通过':'执行待恢复',unknown:'执行待核对',queued:'已排队'})[d.status]||({verification:'联调中',code:'编码中'})[d.stage]||'方案评审中',summary:d.summary,details:section('研发记录',d.report),project:d.projectName,employee:d.employeeName,caseId:d.caseId})
   }
   for(const v of cases){
     const result=parse(v.result_json),stage=parse(v.stage_json),type=v.goal_review||v.goal_execution?'目标':v.workflow_version_id==='delivery-document-v1'?'需求':v.problem_category?'问题':'其他';
     const row={title:v.title,employee:v.employee_name,project:v.project_name,skills:o.attentionSkills?.[v.id],type,caseId:v.id,time:stamp(v.attention_created_at||v.updated_at),
       summary:result.summary||v.error||stage.major||v.workflow_name,workflow:v.workflow_name,step:stage.minor||stage.major,agent:v.specialist_version,
       details:section('当前阶段',stage.major)+section('具体工作',stage.minor)+section('下一步',stage.next)+section('交付建议',result.recommendation)+section('仍需核实',result.limitations)+section('工作流',v.workflow_name)+fold('交付依据',para(result.proof))};
     if(v.attention_id&&!removed.has(v.attention_id))intake({...row,raw:v,key:v.attention_id,kind:'case',status:v.goal_review?'待审批':'待验收'});
     if(v.status==='running'&&!delivered.has(v.id))add(running,{...row,status:'执行中'})
   }
   for(const v of o.goalAttention.filter(active))intake({raw:v,key:v.id,kind:'goal',title:v.title,type:'目标',status:'待验收',project:o.projects.find(p=>p.goals?.some(g=>g.id===v.goal_id))?.name,summary:'目标整体验收',time:stamp(v.created_at)});
   for(const v of o.workReviews.filter(active))intake({raw:v,key:v.id,kind:'review',title:v.detail.title,type:'项目',project:project(v.project_id),status:'待核对',summary:v.detail.reason,details:section('建议',v.detail.recommendation)})
 }
 let fetching=false,previous='';
 async function load(force=false){
   if(fetching)return;
   fetching=true;
   try{
     const responses=await Promise.all(['overview','cases','v2/attention'].map(request));
     const snapshot=JSON.stringify(responses);
     if(!force&&!loading&&(sheet.open||popup.open||(!error&&snapshot===previous)))return;
     inbox.length=running.length=signals.length=deliveries.length=0;
     for(const id of rows.keys())if(id>=0)rows.delete(id);
     collect(...responses);
     previous=snapshot;error=false;
   }catch{error=true}
   finally{fetching=false}
   loading=false;render()
 }
 async function loadLearning(){
   const id=++serial;
   const key=(map,v)=>Object.keys(map).find(k=>map[k]===v)||'';
   const query=new URLSearchParams({view:'now',status:approved?'approved':'pending',page:pageNo,content:learnFilters.content||'',projectName:learnFilters.project||'',placementStatus:key(learningStates,learnFilters.status),kind:approved?'':key(learningKinds,learnFilters.type)});
   try{
     const result=await request('v2/learning?'+query);
     if(id!==serial)return;
     for(const key of rows.keys())if(key<0)rows.delete(key);
     learningId=-1;learning=[];learnPage=result;learnError=false;pageNo=result.page||1;
     if(approved){
       const facets=result.items.map(v=>({type:v.kind,project:v.project_name||v.project_id||'个人',status:'saved'}));
       learnPage={...result,facets};
     }
     for(const v of result.items){
       const ref=parse(v.reference_json);
       add(learning,{raw:v,kind:'learning',approved,type:learningKinds[v.kind]||'经验',title:v.title,summary:v.content,project:v.project_name||v.project_id||'个人',time:stamp(v.created_at),
        status:approved?'已确认':learningStates[v.placement_status||'review'],learning:true,input:ref.inputId,
        details:section('适用条件',v.applicability)+section('验证方式',v.verification)+section('来源归属',v.project_id?'项目':'个人')+section('保存说明',v.placement_reason)+section('保存位置',parse(v.receipt_json).location)+fold('原始记录',section('会话',ref.threadId)+section('轮次',ref.turnId))})
     }
     if(approved){learning=learning.filter(v=>matches(v,learnFilters));learnPage.count=learning.length}
   }catch{if(id===serial)learnError=true}
   render()
 }
 function label(v){
   const [glyph,tint]=types[v.type]||[v.learning?'star':'task','#696bb7'];
   return '<span class="row spread"><span class="badge"><span class="tile" style="--tint:'+tint+'">'+icon(glyph)+'</span>'+esc(v.type)+'</span><span class="tag" style="--dot:'+(colors[v.status]||'#8087a4')+'">'+esc(v.status)+'</span></span>'
 }
 function identity(v){
   const owner=employees.indexOf(v.employee);
   return '<span class="person">'+(v.employee?(owner>=0?avatar({owner}):'<span class="now-monogram">'+esc(v.employee[0])+'</span>')+esc(v.employee):'')+
    (v.project?'<span class="project-name">'+(v.employee?'· ':'')+esc(v.project)+'</span>':'')+'<time>'+esc(v.time)+'</time></span>'
 }
 function matches(v,f){
   return Object.entries(f).every(([k,value])=>!value||(k==='content'?[v.title,v.summary,v.project,v.employee,...v.skills].join(' ').toLowerCase().includes(value.toLowerCase()):k==='skill'?v.skills.includes(value):v[k]===value))
 }
 const count=n=>'<span class="count">'+n+'</span>';
 const line=v=>'<button class="line row" data-item="'+v.id+'"><span class="tile" style="--tint:#666bc1">'+icon(v.learning?'star':v.type==='信号'?'signal':'task')+'</span><span class="grow"><b>'+esc(v.title)+'</b><small>'+esc([v.project,v.source||v.employee,v.status].filter(Boolean).join(' · '))+'</small></span><time>'+esc(v.time)+'</time>'+icon('right')+'</button>';
 function group(n,title,total,content,tools=''){
   $('#group'+n).innerHTML='<div class="row section-head spread"><h2>'+title+count(total)+'</h2><div class="row">'+tools+'</div></div>'+content
 }
 const chips=(f,scope)=>Object.entries(f).filter(([,v])=>v).map(([k,v])=>button(scope+'-'+k,esc(v)+' ×','now-chip')).join('');
 function render(){
   if(page!=='此刻')return;
   const open=inbox,scoped=open.filter(v=>matches(v,filters)),tabs=['全部',...new Set(open.map(v=>v.status))];
   if(!tabs.includes(status))status='全部';
   if(status!==lastStatus){expandedCards=false;lastStatus=status}
   // 首屏兼顾不同类型，类型内沿用原始顺序。展开与抽屉沿同一顺序浏览。
   const buckets=new Map();
   for(const v of scoped){
     if(status!=='全部'&&v.status!==status)continue;
     if(!buckets.has(v.type))buckets.set(v.type,[]);
     buckets.get(v.type).push(v)
   }
   visibleCards=[];
   for(let i=0;visibleCards.length<6&&[...buckets.values()].some(a=>a[i]);i++){
     for(const group of buckets.values())if(group[i]&&visibleCards.length<6)visibleCards.push(group[i])
   }
   visibleCards.push(...scoped.filter(v=>(status==='全部'||v.status===status)&&!visibleCards.includes(v)));
   const visible=expandedCards?visibleCards:visibleCards.slice(0,6);
   $('#more-cards').innerHTML=visibleCards.length>6?button('cards',expandedCards?'收起关注事项':'展开其余 '+(visibleCards.length-6)+' 条关注事项 '+icon('down')):'';
   $('.number').textContent=loading||error?'':open.length;
   $('#filterLabel').textContent='筛选'+(Object.keys(filters).length?' · '+Object.keys(filters).length:'');
   $('.page .tabs').innerHTML=tabs.map(t=>'<button data-tab="'+t+'" aria-pressed="'+(status===t)+'">'+t+'<span>'+scoped.filter(v=>t==='全部'||v.status===t).length+'</span></button>').join('');
   $('#now-chips').innerHTML=chips(filters,'clear');
   $('#cards').innerHTML=error?button('reload','关注项读取失败，重新读取','choice'):loading?'<p class="subtle">正在读取关注事项…</p>':visible.map(v=>
     '<div class="attention-card"><button class="card" data-item="'+v.id+'">'+label(v)+'<span class="grow"><span class="title">'+esc(v.title)+'</span><span class="summary">'+esc(v.summary)+'</span></span>'+identity(v)+'</button>'+
     (canCloseSignal(v)?'':'<button type="button" class="card-remove" data-remove="'+v.id+'" title="移除关注" aria-label="移除关注">'+icon('close')+'</button>')+'</div>').join('');
   $('#now-delivery').innerHTML=deliveries.length?'<h2>研发交付</h2>'+deliveries.map(line).join(''):'';
   group(0,'正在执行',running.length,running.length?'<div class="now-table"><table><thead><tr>'+['工作事项','关联空间','负责数字员工','执行 Agent','当前阶段 / 下一步','进度','状态'].map(t=>'<th>'+t+'</th>').join('')+'</tr></thead><tbody>'+running.map(v=>'<tr><td><button class="jump" data-item="'+v.id+'">'+esc(v.title)+'</button></td>'+[v.project,v.employee,v.agent||'见执行详情',v.step||v.workflow,v.progress,v.status].map(t=>'<td>'+esc(t||'—')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':'',button('runs','进入执行中心 '+icon('right')));
   group(1,'重要信号',signals.length,signals.slice(0,allSignals?signals.length:3).map(line).join(''),button('signals',allSignals?'收起':'查看全部 '+icon('right')));
   const learnCount=learnPage?.total??learnPage?.items.length??0;
   $('#learnCount').textContent=approved?'':learnCount;
   group(2,approved?'自进化 · 最近确认':'自进化',learnPage?.count??learnCount,'<div class="now-chips">'+chips(learnFilters,'learnClear')+'</div>'+(learnError?button('retryLearning','读取失败，重新读取','choice'):learning.slice(0,expanded?learning.length:3).map(line).join(''))+
    (expanded&&learnPage?.lastPage>1?'<div class="row now-pager">'+(pageNo>1?button('previous','上一页'):'')+pageNo+' / '+learnPage.lastPage+(pageNo<learnPage.lastPage?button('next','下一页'):'')+'</div>':''),
    button('learnFilter',icon('filter')+'筛选')+button('approved',approved?'待确认':'已确认条目')+button('expand',expanded?'收起':'查看全部 '+icon('right')));
   group(3,'今日日程',0,'');
 }
 function filterPanel(learn=false){
   const f={...(learn?learnFilters:filters)};
   const source=learn?(learnPage?.facets||[]).map(v=>({project:v.project,type:learningKinds[v.type],status:approved?'已确认':learningStates[v.status]})):inbox;
   const fields=learn?{project:'项目',status:'状态',type:'类型'}:{project:'项目',employee:'数字员工',type:'类型',skill:'技能'};
   showPopup(learn?'筛选自进化':'筛选关注事项','<form id="now-filter"><input name="content" aria-label="内容" placeholder="搜索标题或正文" value="'+esc(f.content)+'">'+Object.entries(fields).map(([k,title])=>{
     const values=[...new Set(source.flatMap(v=>k==='skill'?v.skills:v[k]).filter(Boolean))];
     return '<details><summary>'+title+'<b>'+esc(f[k]||'全部')+'</b></summary><div>'+['',...values].map(s=>'<button type="button" class="option" data-field="'+k+'" data-value="'+esc(s)+'" aria-pressed="'+((f[k]||'')===s)+'">'+esc(s||'全部')+'</button>').join('')+'</div></details>'
   }).join('')+'<div class="row spread"><button type="button" class="choice" id="clear-fields">重置</button><button class="choice primary">应用筛选</button></div></form>');
   const form=$('#now-filter');
   form.querySelectorAll('[data-field]').forEach(b=>b.onclick=()=>{
     f[b.dataset.field]=b.dataset.value;
     const block=b.closest('details');block.open=false;block.querySelector('b').textContent=b.dataset.value||'全部';
     block.querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',x===b));block.querySelector('summary').focus()
   });
   $('#clear-fields').onclick=()=>{form.elements.content.value='';Object.keys(f).forEach(k=>delete f[k]);form.querySelectorAll('details').forEach(d=>{d.open=false;d.querySelector('b').textContent='全部';d.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',!b.dataset.value))})};
   form.onsubmit=e=>{
     e.preventDefault();f.content=form.elements.content.value.trim();
     const clean=Object.fromEntries(Object.entries(f).filter(([,v])=>v));
     popup.close();
     if(learn){learnFilters=clean;pageNo=1;expanded=true;loadLearning()}else{filters=clean;expandedCards=false;render()}
   };
   form.elements.content.focus()
 }
 function assistant(){
   showPopup('智能助理','<form id="triage-chat"><p>按影响和时效整理关注项与当前页进化候选。确认前不会改动任何条目。</p>'+
     '<select aria-label="整理范围"><option value="all">关注和进化候选</option><option value="inbox">只看关注</option><option value="learning">只看本页进化候选</option></select>'+
     '<input aria-label="整理要求" maxlength="1500" placeholder="例如，先看阻塞上线的事项"><div class="row spread"><button class="choice primary">总结与排序</button>'+
     '<button type="button" class="choice" id="stale">找出过时项</button></div>'+
     '<details class="triage-model"><summary>正在读取模型…</summary><div aria-label="选择模型"></div></details>'+
     '</form><div aria-live="polite" id="advice"></div>');
   const form=$('#triage-chat'),output=$('#advice'),input=form.querySelector('input');
   const controller=new AbortController();
   popup.addEventListener('close',()=>controller.abort(),{once:true});
   const modelMenu=form.querySelector('.triage-model'), modelLabel=modelMenu.querySelector('summary'), modelOptions=modelMenu.querySelector('div');
   let chosenModel, defaultModel, availableModels=[];
   function renderModels(){
     modelLabel.textContent=chosenModel||defaultModel+' · 默认';
     modelOptions.replaceChildren();
     for(const model of [undefined,...availableModels]){
       const option=document.createElement('button');
       option.type='button';
       option.className='choice';
       option.textContent=model||'跟随默认 · '+defaultModel;
       option.disabled=!availableModels.includes(model||defaultModel);
       option.setAttribute('aria-pressed',String(chosenModel===model));
       option.onclick=()=>{chosenModel=model;renderModels();modelMenu.open=false;modelLabel.focus()};
       modelOptions.append(option);
     }
   }
   async function loadModels(){
     try {
       const response=await fetch('/api/settings/chat-models',{signal:controller.signal});
       if(!response.ok)throw Error();
       const catalog=await response.json();
       defaultModel=catalog.model;availableModels=catalog.models;renderModels();
     } catch {
       if(controller.signal.aborted)return;
       modelLabel.textContent='模型列表暂时不可用';
       const retry=document.createElement('button');
       retry.type='button';retry.textContent='重试';retry.onclick=loadModels;
       modelOptions.replaceChildren(retry);
     }
   }
   void loadModels();
   const scope=form.querySelector('select');
   const candidates=()=>[...(scope.value==='learning'?[]:inbox),...(scope.value==='inbox'?[]:learning.filter(v=>!v.approved))];
   scope.onchange=()=>{offset=0;output.replaceChildren()};
   const fingerprint=v=>JSON.stringify([v.kind,v.key||v.raw.id,v.title,v.status,v.summary,v.raw]);
   let offset=0;
   async function post(path,payload,signal){
     const res=await fetch('/api/commands/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal});
     if(!res.ok){const detail=await res.json().catch(()=>({}));throw Error(detail.message||detail.error?.message||'请求失败，请刷新核对。')}
     return res.json();
   }
   async function rank(){
     if(defaultModel&&!availableModels.includes(chosenModel||defaultModel)){output.textContent='所选模型不可用，请重新选择模型。';return}
     await initialLoad;
     if(error||learnError||!learnPage){output.textContent='列表读取失败，请刷新后再试。';return}
     const all=candidates(),batch=all.slice(offset,offset+20);
     if(!batch.length){output.textContent='当前没有需要整理的条目。';return}
     const items=batch.map((v,index)=>({index,type:v.learning?'进化候选':'关注',project:v.project,status:v.status,time:v.time,
       title:String(v.title).slice(0,300),summary:text(v.summary).slice(0,800)}));
     const controls=[...form.elements];
     controls.forEach(el=>el.disabled=true);
     output.textContent='正在整理 '+items.length+' 条…';
     try{
       const result=await post('v2/work-preview',{kind:'triage',messages:[input.value.trim()||'总结并按重要性排序'],items,model:chosenModel},controller.signal);
       if(controller.signal.aborted)return;
       const list=result.items;
       if(list.length!==batch.length||new Set(list.map(i=>i.index)).size!==batch.length||list.some(i=>!Number.isInteger(i.index)||!batch[i.index]))throw Error('返回的条目不完整，请重新整理。');
       output.innerHTML='<p>'+esc(result.summary)+'</p><small>'+ (result.modelUsed?esc(result.modelUsed)+' · ':'')+'本批 '+(offset+1)+'–'+(offset+batch.length)+' / '+all.length+' · 仅包含当前页进化候选</small>'+
         list.map(({index,priority,reason})=>{
           const v=batch[index];
           return '<article><strong>'+esc(priority)+' · '+esc(v.title)+'</strong><p>'+esc(reason)+'</p>'+
             (v.learning?v.raw.placement_status?'' :'<label><input type="checkbox" value="'+index+'">关闭进化候选</label>':
             '<label><input type="checkbox" value="'+index+'">移除关注</label>')+'</article>';
         }).join('')+'<div class="row spread"><button id="review-clean" class="choice" disabled>核对所选</button>'+
         (offset+20<all.length?'<button class="choice" id="more-advice">下一批</button>':'')+'</div>';
       const review=$('#review-clean');
       output.onchange=()=>review.disabled=!output.querySelector('input:checked');
       if($('#more-advice'))$('#more-advice').onclick=()=>{offset+=20;rank()};
       review.onclick=()=>{
         const chosen=[...output.querySelectorAll('input:checked')].map(el=>batch[Number(el.value)]);
         showPopup('核对清理范围','<p>移除关注会保留原事项和执行记录。关闭进化候选后不再等待采纳。</p>'+
           chosen.map(v=>'<p>'+ (v.learning?'关闭候选':'移除关注')+' · '+esc(v.title)+'</p>').join('')+
           '<button id="commit-clean" class="choice primary">确认清理 '+chosen.length+' 条</button><p role="status"></p>');
         $('#commit-clean').onclick=async()=>{
           popup.querySelectorAll('button').forEach(b=>b.disabled=true);
           sheet.setAttribute('aria-busy','true');
           const status=popup.querySelector('[role=status]');
           status.textContent='正在核对最新状态…';
           let done=0;
           const skipped=[];
           try{
             await Promise.all([load(true),loadLearning()]);
             const fresh=new Set(candidates().map(fingerprint));
             for(const v of chosen){
               if(error||learnError||!fresh.delete(fingerprint(v))){skipped.push(v.title+'（状态变化或读取失败）');continue}
               const [path,payload]=buildCommand(v,v.learning?'dismiss':'remove',{});
               try{
                 const receipt=await post(path,payload,AbortSignal.timeout(30000));
                 if(receipt.id!==payload.id||(v.learning&&receipt.status!=='dismissed'))throw Error('未确认');
                 done++;
               }
               catch{skipped.push(v.title+'（结果未确认，请刷新核对）')}
             }
             await Promise.all([load(true),loadLearning()]);
             status.textContent='已提交 '+done+' 条。'+(error||learnError?'列表刷新失败，请重新读取。':'')+skipped.join('、');
           }finally{sheet.removeAttribute('aria-busy');popup.querySelector('button').disabled=false}
         };
       };
     }catch(e){output.textContent=e.message}
     finally{controls.forEach(el=>el.disabled=false)}
   }
   form.onsubmit=e=>{e.preventDefault();offset=0;rank()};
   $('#stale').onclick=()=>{input.value='找出已经过时、重复或无需再处理的条目，说明证据';form.requestSubmit()};
   input.focus();
 }
 $('#triage').onclick=assistant;
 function search(){
   showPopup('搜索工作','<input type="search" aria-label="搜索工作" placeholder="搜索标题、项目或数字员工"><div id="results"></div>');
   const input=$('#popup input');
   input.oninput=()=>$('#results').innerHTML=[...inbox,...running,...deliveries,...signals,...learning].filter(v=>matches(v,{content:input.value})).map(line).join('');
   input.onkeydown=e=>{if(e.key==='Enter')$('#results button')?.click()};input.oninput();input.focus()
 }
 async function refreshAfterCommand(){
   popup.close();sheet.close();
   previous='';
   await Promise.all([load(true),loadLearning()]);
   notify(error||learnError?'已提交，刷新失败，请重新读取。':'已提交');
 }
 $('#cards').addEventListener('click',event=>{
   const remove=event.target.closest('[data-remove]');
   if(!remove)return;
   const v=rows.get(Number(remove.dataset.remove));
   if(v&&inbox.includes(v))confirmRemoveCard(v,refreshAfterCommand);
 });
 function display(id){
   const v=rows.get(id);if(!v)return;
   if(trigger?.closest('#cards'))sequence=visibleCards.map(c=>c.id);
   current=v;
   const i=sequence.indexOf(id);
   $('#section').textContent=v.learning?'自进化':signals.includes(v)?'信号详情':inbox.includes(v)?'关注详情':'执行详情';
   $('#position').textContent=(i+1)+' / '+sequence.length;
   $('#prev').disabled=i<=0;$('#next').disabled=i>=sequence.length-1;
   $('#dismissCard')?.remove();
   const fallback=v.kind==='signal'?'':'未提供';
   const meta=[['项目',v.project||fallback],['数字员工',v.employee||fallback],['关联技能',v.skills.join('、')],['时间',v.time]].filter(([,x])=>x);
   $('#detail').innerHTML=label(v)+'<h2 id="subject">'+esc(v.title)+'</h2><dl class="now-meta">'+meta.map(([k,x])=>'<dt>'+k+'</dt><dd>'+(k==='数字员工'&&employees.includes(x)?avatar({owner:employees.indexOf(x)}):'')+esc(x)+'</dd>').join('')+'</dl>'+para(v.summary)+(v.details||'')+
    extraDetails(v);
   $('#detail').scrollTop=0;
   mountActions(v,inbox.includes(v),v.approved,refreshAfterCommand);
   if(!sheet.open)sheet.showModal();$('#close').focus()
 }
 document.addEventListener('click',e=>{
   const b=e.target.closest('[data-now]');if(!b||page!=='此刻')return;
   const key=b.dataset.now;
   if(key.startsWith('clear-')){delete filters[key.slice(6)];render();return}
   if(key.startsWith('learnClear-')){delete learnFilters[key.slice(11)];pageNo=1;loadLearning();return}
   switch(key){
     case 'cards':expandedCards=!expandedCards;render();if(!expandedCards)$('.page h1').scrollIntoView({block:'center'});break;
     case 'reload':location.reload();break;
     case 'runs':navigate('任务');break;
     case 'signals':allSignals=!allSignals;render();break;
     case 'jump':$('#group2').scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});$('#group2 h2').tabIndex=-1;$('#group2 h2').focus({preventScroll:true});break;
     case 'learnFilter':filterPanel(true);break;
     case 'retryLearning':loadLearning();break;
     case 'expand':expanded=!expanded;render();break;
     case 'approved':approved=!approved;learnFilters={};pageNo=1;expanded=true;loadLearning();break;
     case 'previous':case 'next':pageNo+=key==='next'?1:-1;loadLearning();$('#group2').scrollIntoView();break;
     case 'graph':showPopup('执行全景','<iframe title="执行全景画布" id="now-frame" src="/canvas?input='+encodeURIComponent(current.input)+'"></iframe>');break;
   }
 });
 popup.addEventListener('close',()=>{if(!popup.open)$('#now-frame')?.remove()});
 const jump=$('.page .jump');jump.removeAttribute('data-page');jump.dataset.now='jump';jump.title='跳到本页自进化';
 $('#filter').onclick=()=>filterPanel();
 $('#cards').insertAdjacentHTML('beforebegin','<div id="now-chips" class="now-chips"></div>');
 $('#cards').insertAdjacentHTML('afterend','<div id="more-cards"></div>');
 $('.date').lastChild.textContent=new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'short'});
$('#prev').onclick=()=>display(sequence[sequence.indexOf(current.id)-1]);
$('#next').onclick=()=>display(sequence[sequence.indexOf(current.id)+1]);
$('#close').onclick=()=>sheet.close();
sheet.onclose=()=>trigger?.focus({preventScroll:true});
for(const dialog of [sheet,popup]){
  dialog.oncancel=e=>{if(sheet.hasAttribute('aria-busy'))e.preventDefault()};
  dialog.addEventListener('click',e=>{
    if(sheet.hasAttribute('aria-busy'))return;
    const rect=dialog.getBoundingClientRect();
    if(e.target===dialog&&(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom))dialog.close();
  });
}
$('#search').onclick=$('#find').onclick=search;
document.addEventListener('keydown',event=>{
  if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'&&!sheet.open&&!popup.open){event.preventDefault();search()}
  if(event.key==='Escape'&&!sheet.open&&!popup.open&&innerWidth<=800)document.body.classList.remove('fold');
});
document.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button)return;
  const data=button.dataset;
  if(data.tab){status=data.tab;render();$('[data-tab="'+status+'"]').focus({preventScroll:true})}
  if(data.item!==undefined){
    sequence=[...button.parentElement.querySelectorAll('[data-item]')].map(el=>Number(el.dataset.item));
    trigger=popup.open?$('#find').offsetWidth?$('#find'):$('#search'):button;
    if(popup.open)popup.close();
    display(Number(data.item));
  }
});
 render();
 const initialLoad=Promise.all([load(),loadLearning()]);
 initialLoad.then(()=>{if(new URLSearchParams(location.search).has('lookup')&&!popup.open)search()});
 setInterval(()=>{if(!document.hidden&&!sheet.open&&!popup.open&&!document.activeElement.closest('main button'))load()},10000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!sheet.open&&!popup.open){load();loadLearning()}});
})();
