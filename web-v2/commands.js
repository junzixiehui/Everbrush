const link=(url,label)=>'<a class="choice" target="_blank" rel="noreferrer" href="'+encode(url)+'">'+label+' ↗</a>';
const field=(name,label,max)=>'<label>'+label+'<input name="'+name+'" required maxlength="'+max+'"></label>';
const options=(name,label,choices,required=true)=>'<fieldset><legend>'+label+'</legend>'+Object.entries(choices).map(([value,title])=>
  '<label><input type="radio" name="'+name+'" value="'+encode(value)+'" '+(required?'required':'')+'>'+encode(title)+'</label>').join('')+'</fieldset>';
const opinion=(label,max=2000,required=true)=>'<label>'+label+'<textarea rows="2" name="content" maxlength="'+max+'" '+(required?'required':'')+'></textarea></label>';
const action=(name,label,primary=false)=>'<button type="button" class="choice'+(primary?' primary':'')+'" data-command="'+name+'">'+label+'</button>';

function extraDetails(v){
  const r=v.raw;
  if(v.kind==='workflow'){
    return Object.values(r.evidence).map(e=>'<p>'+encode(e.output?.summary||'')+'</p><p>'+encode(e.output?.recommendation||'')+'</p>').join('')+
      '<details><summary>结果与证据</summary><pre>'+encode(JSON.stringify(r.evidence,null,2))+'</pre></details>';
  }
  if(v.kind==='case'&&r.goal_review){
    const questions=JSON.parse(r.result_json||'null')?.gate?.unresolved||[];
    return '<p>'+encode(questions.join('\n'))+'</p>';
  }
  if(v.learning){
    const receipt=JSON.parse(r.receipt_json||'null'),d=JSON.parse(r.decision_json||'null');
    return (d?'<p>'+encode([{personal:'个人',global:'全局',project:'项目'}[d.scope],d.kind==='skill'?'技能草稿':d.medium==='fragment'?'知识片段':'知识文档',d.scopeLabel].filter(Boolean).join(' · '))+'</p>':'')+
      (receipt?.location?link('http://127.0.0.1:4418/api/v2/learning/'+encodeURIComponent(r.id)+'/file','查看已保存文件'):'');
  }
  return '';
}

function placement(r){
  const skill=r.kind==='skill',lib=skill?'技能库':'知识库';
  return options('scope','保存到',{personal:'个人'+lib,...(!skill?{global:'全局知识库'}:{}),...(r.project_id?{project:'原项目'+lib}:{})})+
    (skill?options('skillAction','生成方式',{create:'新建技能',update:'生成已有技能的新版'})+field('name','技能名称',64):
    (r.kind==='knowledge'?options('nature','知识性质',{fact:'事实',principle:'原理',method:'方法',standard:'规范',decision:'决策',acceptance:'验收',case:'案例',experience:'经验'}):'<p>知识性质 · '+(r.kind==='prompt'?'案例（提示词）':'经验')+'</p>')+
    options('scopeKind','适用范围',{global:'全局',domain:'领域',project:'项目',capability:'专项能力'})+field('scopeLabel','具体范围',200)+
    options('medium','保存形态',{fragment:'数据库片段',document:'Markdown 文档'})+field('location','片段分类位置或库内文档路径',180));
}

function mountActions(v,attention,approved,refresh){
  const box=$('#actions'),r=v.raw,kind=v.kind;
  let left=v.input?'<button type="button" class="choice graph-action" data-now="graph">'+icon('bolt')+'查看执行全景</button>':'';
  if(v.caseId)left+=link(legacy('/runs?case='+encodeURIComponent(v.caseId)+'&tab='+(r?.result_json&&JSON.parse(r.result_json)?.recommendation?'evidence':'flow')),'查看执行详情');
  if(kind==='goal')left+=link('/goals#/goals?tab=evidence&id='+encodeURIComponent(r.goal_id),'查看验收材料');
  if(kind==='signal')left+=link('/signals#/signals?origin=connected&signal='+encodeURIComponent(r.id),'查看信号');
  if(kind==='review')left+=link(legacy('/spaces?actions=1&project='+encodeURIComponent(r.project_id)),'里程碑与依赖');
  if(kind==='clarification')left+=link(legacy('/runs?case='+encodeURIComponent(r.id)),'查看执行详情');
  let fields='',buttons='',repairFields='';
  if(canCloseSignal(v))buttons=action('close-signal','关闭信号');
  if(kind==='execution'){
    const labels={clarification:'补充并继续研判',acceptance:'确认验收通过',target:'确认并继续',write_grant:'授权修改并测试',inspect:'核对原轮次',retry:'重试此节点'};
    if(r.kind==='acceptance'){
      fields=opinion('验收或退回意见');
      const repair=v.tasks.filter(t=>t.verified||(t.attemptId&&(t.effect==='analysis'||(!t.effect&&t.result?.summary&&!t.result.receipt))));
      if(repair.length===1)fields+='<input type="hidden" name="repair" value="'+encode(repair[0].id)+'">';
      if(repair.length>1)repairFields=options('repair','选择需要修复的节点',Object.fromEntries(repair.map(t=>[t.id,t.title])));
      if(repair.length)buttons=action('return','退回修改');
    }
    if(r.kind==='clarification')fields=opinion('补充必要信息',10000);
    if(r.kind==='target')fields=options('targetKey','项目与仓库',Object.fromEntries(r.options.map(t=>[t.key,[t.projectName,t.repository].filter(Boolean).join(' · ')])));
    if(r.kind==='write_grant')fields=field('file','允许修改的文件路径',240)+field('test','授权运行的仓库内 JavaScript 测试文件',240)+'<label><input name="autoAccept" type="checkbox">完成标准仅为授权文件和指定测试均通过时，允许自动验收</label>';
    if(labels[r.kind])buttons+=action('submit',labels[r.kind],true);
  }else if(kind==='case'){
    if(r.goal_review)fields=opinion(r.stage_json?'推进决定或补充信息':'批准范围与补充意见',1500);
    buttons=action('submit',r.goal_review?'确认推进决定':'确认验收',true);
  }else if(kind==='clarification'&&!['queued','running'].includes(r.status)){
    if(r.status==='failed'||r.questions?.length!==0){fields=opinion('补充信息',10000);buttons=action('submit','提交并继续澄清',true)}
    else fields='<p>等待研发核对，暂时不需要你补充。</p>';
  }else if(kind==='workflow'){
    fields=options('choice','处理决定',Object.fromEntries(r.choices.map(c=>[c.key,c.label+' · '+(c.key==='revise-design'?'重新评审':c.effect==='continue'?'继续':'结束本轮')])))+opinion('备注（退回时必填）',1000,false);
    buttons=action('submit','提交决定',true);
  }else if(kind==='review'){
    fields=opinion('你的回答');buttons=action('submit','保存回答',true);
  }else if(v.learning&&!approved){
    if(!r.placement_status)buttons=action('dismiss','关闭候选')+action('place','选择保存位置',true);
    if(r.placement_status==='failed')buttons=(r.placement_reason?.startsWith('PLACEMENT_EXISTS:')?action('place','更换位置'):'')+action('retry','重试原决定',true);
  }
  box.hidden=!(left||buttons||fields);
  box.innerHTML='<form>'+fields+'<div class="row">'+left+'<span class="grow"></span>'+buttons+'</div><p role="alert"></p></form>';
  const form=box.querySelector('form');
  form.onsubmit=e=>e.preventDefault();
  if(form.elements.content){
    const area=form.elements.content;
    area.value=v.draft||'';
    area.oninput=()=>{v.draft=area.value;form.querySelector('p[role=alert]').textContent=''};
  }
  const confirmRemoval=()=>confirmRemoveCard(v,refresh);
  const more=document.createElement('button');
  if(attention&&!canCloseSignal(v)){
    more.id='dismissCard';more.className='tool';more.title='更多操作';more.setAttribute('aria-label',more.title);more.textContent='•••';
    $('.bar').append(more);
    more.onclick=()=>{
      showPopup('更多操作','<button class="option remove-now">移除关注</button>');
      $('#popup .remove-now').onclick=confirmRemoval;
    };
  }
  function confirm(cmd,title,description){
    showPopup(title,'<p>'+encode(v.title)+'</p><p>'+encode(description)+'</p><form class="placement">'+(cmd==='return'?repairFields:'')+'<div class="row spread">'+action('cancel','取消')+action('confirm',title,true)+'</div></form><p role="alert"></p>');
    $('#popup [data-command=cancel]').onclick=()=>popup.close();
    $('#popup [data-command=cancel]').focus();
    $('#popup [data-command=confirm]').onclick=()=>{if($('#popup form').reportValidity())send(cmd,form,popup)};
  }
  form.onclick=e=>{
    const b=e.target.closest('[data-command]');if(!b||sheet.hasAttribute('aria-busy'))return;
    const cmd=b.dataset.command;
    if(cmd==='dismiss')return confirm(cmd,'关闭候选','原始执行记录会保留。');
    if(cmd==='place'){
      showPopup('选择保存位置','<form class="placement">'+placement(r)+action('approve',r.kind==='skill'?'生成技能草稿':'确认保存知识',true)+'<p role="alert"></p></form>');
      const f=$('.placement');f.onsubmit=e=>e.preventDefault();
      f.querySelector('button').onclick=()=>{if(f.reportValidity())send('approve',f,popup)};
      return;
    }
    if(!form.reportValidity())return;
    if(cmd==='close-signal')return confirm(cmd,'关闭信号','关闭后不再提醒，原消息仍可在信号页查看。不会回复发起人。');
    if(kind==='case')return confirm(cmd,b.textContent,r.goal_review?'确认后将按批准的范围或决定继续推进。':'本次验收仅针对当前交付，确认后会回填验收结果。');
    if(kind==='execution'&&['acceptance','write_grant'].includes(r.kind))return confirm(cmd,b.textContent,form.elements.content?.value||'将按所填文件和测试范围授权执行。');
    send(cmd,form,box);
  };
  function send(cmd,source,root){
    return sendNowCommand(v,cmd,source,root,refresh,repairFields);
  }
}

function confirmRemoveCard(v,refresh){
  showPopup('移除关注','<p>'+encode(v.title)+'</p><p>只从关注列表移除，原事项和执行记录保留。</p><form class="placement"><div class="row spread">'+action('cancel','取消')+action('confirm','移除关注',true)+'</div></form><p role="alert"></p>');
  const cancel=$('#popup [data-command=cancel]');
  cancel.onclick=()=>popup.close();
  cancel.focus();
  $('#popup [data-command=confirm]').onclick=()=>sendNowCommand(v,'remove',$('#popup form'),popup,refresh);
}

async function sendNowCommand(v,cmd,source,root,refresh,repairFields){
    if(sheet.hasAttribute('aria-busy'))return;
    const alert=root.querySelector('[role=alert]');
    const data=Object.fromEntries(new FormData(source));
    if(cmd==='return'&&repairFields)data.repair=new FormData($('#popup form')).get('repair');
    const controls=[...sheet.querySelectorAll('button:not(:disabled),input:not(:disabled),textarea:not(:disabled)'),...popup.querySelectorAll('button:not(:disabled)')];
    try{
      const [path,payload]=buildCommand(v,cmd,data);
      sheet.setAttribute('aria-busy','true');controls.forEach(el=>el.disabled=true);
      alert.textContent='正在提交…';
      const response=await fetch('/api/commands/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(90000)});
      if(!response.ok){
        const detail=await response.json().catch(()=>({}));
        throw Error(detail.error?.message||detail.message||(response.status>=500?'提交结果未确认，请刷新核对。':'未能提交，请检查填写内容并刷新核对。'));
      }
      await refresh();
    }catch(e){alert.textContent=e instanceof TypeError||e.name==='TimeoutError'?'连接中断，请刷新核对是否已提交。':e.message}
    finally{sheet.removeAttribute('aria-busy');controls.forEach(el=>el.disabled=false)}
}

function canCloseSignal(v){
  return v.kind==='signal'&&v.raw.status==='needs_input'&&v.raw.routing_outcome==='human';
}

function buildCommand(v,cmd,data){
  if(cmd==='close-signal'){
    if(!canCloseSignal(v))throw Error('信号状态已变化，请刷新后查看。');
    return ['dismiss-signal',{signalId:v.raw.id}];
  }
  const r=v.raw,content=data.content?.trim()||'';
  if(cmd==='remove')return ['remove-attention-card',{id:v.key}];
  if(data.content!==undefined&&!content&&v.kind!=='workflow')throw Error('请先填写处理意见。');
  switch(v.kind){
    case 'learning':return ['v2/learning',{id:r.id,action:cmd,...(cmd==='approve'?{scopeKind:'',nature:'',medium:'',skillAction:'',...data}:{})}];
    case 'case':return ['accept',{caseId:r.id,attentionId:r.attention_id,scope:r.goal_review?content:undefined}];
    case 'review':return ['answer-work-review',{id:r.id,version:r.version,answer:content}];
    case 'workflow':
      if(r.choices.find(c=>c.key===data.choice)?.effect==='stop'&&!content)throw Error('请填写退回原因。');
      return ['configured-workflow-approval',{id:r.id,choice:data.choice,reason:content}];
    case 'clarification':
      if(v.answer!==content){v.answer=content;v.requestId=crypto.randomUUID()}
      return ['reply-requirement-clarification',{caseId:r.id,revision:r.revision,requestId:v.requestId,answer:content}];
    case 'execution':{
      const {job,work}=r;
      if(cmd==='return'&&!data.repair)throw Error('请选择需要修复的节点。');
      const action=cmd==='return'?'return_delivery':({clarification:'answer',target:'select_target',write_grant:'grant_write',acceptance:'accept',retry:'retry',inspect:'inspect'})[r.kind];
      const response=r.kind==='target'?{targetKey:data.targetKey}:r.kind==='write_grant'?{file:data.file,test:data.test,autoAccept:!!data.autoAccept}:{content};
      const body={action,jobId:cmd==='return'?data.repair:job?.id,workId:work?.id,deliveryVersion:work?.delivery?.version,expectedRevision:job?.revision??work?.revision,...response};
      const key=JSON.stringify(body);
      if(v.requestKey!==key){v.requestKey=key;v.operationKey=crypto.randomUUID()}
      return ['v2/execution',{...body,operationKey:v.operationKey}];
    }
    default:throw Error('该事项不支持此操作。');
  }
}
