const $ = selector => document.querySelector(selector);
const paths = {
  search:'M17 17l5 5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  now:'M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2 M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  target:'M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9M17 12a5 5 0 1 1-5-5 5 5 0 0 1 5 5M12 12h.1',
  doc:'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h5',
  issue:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6m0 4v-.4',
  task:'M20 12v8H4V4h11M9 11l3 3L21 4',
  bolt:'M14 2 4 14h7l-1 8 10-13h-7z',
  signal:'M2 12h5l3-9 4 18 3-9h5',
  people:'M15 21v-2a6 5 0 0 0-12 0v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4q5 3 0 6m1 5q4 1 3 6',
  cube:'M12 2 21 7v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M8 5l9 5',
  book:'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
  folder:'M2 6q0-2 2-2h6l2 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z',
  star:'M10 3Q9 12 2 13q7 1 8 9 1-8 8-9-7-1-8-10M19 2v6m-3-3h6',
  chart:'M4 3v17h17M9 15V9m5 6V5m5 10v-4',
  settings:'M10 2h4l1 3 3 1 3 1v4l-2 2 1 4-3 3-3-1-2 3-4-1-1-3-4-1-1-4 3-2-1-4 3-3 2 1zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  panel:'M3 4h18v16H3zM9 4v16',right:'M9 6l6 6-6 6',up:'M6 15l6-6 6 6',down:'M6 9l6 6 6-6',
  calendar:'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18M8 15h1m4 0h1',
  filter:'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  list:'M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12',close:'M6 6l12 12M6 18 18 6'
};
const icon = name => '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+paths[name]+'"/></svg>';
document.querySelectorAll('[data-icon]').forEach(el=>{
  el.innerHTML=icon(el.dataset.icon);
  if(el.title){el.classList.add('tool');if(!el.hasAttribute('aria-label'))el.setAttribute('aria-label',el.title)}
});
const menus = {
  工作:[['此刻','now'],['目标','target'],['需求','doc'],['问题','issue']],
  执行:[['任务','task'],['自动化','bolt'],['信号','signal']],
  能力:[['数字员工','people'],['技能','cube'],['知识库','book'],['项目','folder']],
  进化:[['自进化','star']],管理:[['总览','chart']]
};
const statusColors={'待验收':'#309679','待补充':'#dc902c','待决定':'#7769d1','执行中':'#4b86cf','已接收':'#87929d','待确认':'#8971cc','已安排':'#4b86cf'};
const types={目标:['target','#6155ce'],需求:['doc','#3275c5'],问题:['issue','#c26c31'],项目:['folder','#328675'],信号:['signal','#378d99'],知识:['book','#7954bc'],日程:['calendar','#407aad']};
const employees=['能力进化员工','目标管理员','研发员工','项目协同员工','办公协同员工','发布员工','系统告警运维','知识与学习员工','需求推进员工'];
const sheet=$('#sheet'),popup=$('#popup');
let status='全部',sequence=[],current,trigger,toastTimer;
const avatar=item=>'<span class="avatar" style="--pos:'+item.owner%5*25+'% '+Math.floor(item.owner/5)*100+'%"></span>';
const encode=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function notify(message){
  clearTimeout(toastTimer);
  $('#toast').textContent=message;
  toastTimer=setTimeout(()=>$('#toast').textContent='',3000);
}
function showPopup(title,content){
  popup.innerHTML='<div class="row spread"><h2 id="popTitle">'+title+'</h2><button class="tool" title="关闭" aria-label="关闭">'+icon('close')+'</button></div>'+content;
  popup.querySelector('button').onclick=()=>popup.close();
  if(!popup.open)popup.showModal();
  popup.scrollTop=0;
}
const routes={目标:'/goals',需求:'/goals?tab=requirements',问题:'/issues',任务:'/runs',自动化:'/automation',信号:'/signals',数字员工:'/people',技能:'/people?tab=toolbox',知识库:'/people?tab=knowledge',项目:'/spaces',自进化:'/memory',总览:'/project-overview',设置:'/settings'};
const legacy=path=>/^\/(runs|signals)(\?|$)/.test(path)?path.split('?')[0]+'#'+path:'/runs#'+path;
function navigate(name){
  if(name==='设置')return location.assign('/settings');
  if(name==='任务'||name==='信号')return location.assign(routes[name]);
  if(name==='自动化')return location.assign('/automation');
  if(name==='数字员工')return location.assign('/people');
  if(name==='总览')return location.assign('/project-overview');
  if(name==='自进化')return location.assign('/memory');
  if(name==='项目')return location.assign('/spaces');
  if(name==='问题')return location.assign('/issues');
  if(name==='需求')return location.assign('/requirements');
  if(name==='知识库')return location.assign('/knowledge');
  if(name==='技能')return location.assign('/skills');
  if(name==='目标')location.assign('/goals');
  else if(name==='此刻'&&location.pathname!=='/')location.assign('/');
  else if(routes[name])location.assign(legacy(routes[name]));
  else if(name==='此刻')window.scrollTo(0,0)
}
$('nav').innerHTML=Object.entries(menus).map(([group,entries])=>'<h3>'+group+'</h3>'+entries.map(([name,glyph])=>
  '<button class="nav" data-page="'+name+'">'+icon(glyph)+name+(name==='此刻'?'<span class="number"></span>':'')+'</button>').join('')).join('');
const selectedMenu=({'/runs':'任务','/signals':'信号','/people':'数字员工','/project-overview':'总览','/memory':'自进化','/spaces':'项目','/knowledge':'知识库','/skills':'技能','/goals':'目标','/requirements':'需求','/issues':'问题','/automation':'自动化'})[location.pathname]||'此刻';
const menuButton=location.pathname.startsWith('/settings')?$('#settings'):$('nav [data-page="'+selectedMenu+'"]');
function applyTheme(value){
  document.documentElement.dataset.theme=value==='dark'?'dark':'light';
}
try{applyTheme(localStorage.getItem('work-os.appearance'))}catch{applyTheme('light')}
window.addEventListener('storage',event=>{if(event.key==='work-os.appearance')applyTheme(event.newValue)});
window.addEventListener('pageshow',()=>{try{applyTheme(localStorage.getItem('work-os.appearance'))}catch{}});
menuButton.classList.add('active');
menuButton.setAttribute('aria-current','page');
$('nav').onclick=e=>navigate(e.target.closest('button')?.dataset.page);
if(!$('aside .lookup')){
  $('nav').insertAdjacentHTML('beforebegin','<button class="lookup row" id="search">'+icon('search')+'<span class="grow">搜索工作</span><kbd>⌘ K</kbd></button>');
  const lookup=()=>window.open('/?lookup=1','_blank','noopener');
  $('#search').onclick=lookup;
  document.addEventListener('keydown',event=>{
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'&&!document.querySelector('dialog[open],[role=dialog]')){
      event.preventDefault();lookup();
    }
  });
}
$('#settings').onclick=()=>navigate('设置');
$('#fold').onclick=$('#scrim').onclick=()=>document.body.classList.toggle('fold');
for(const view of ['grid','list']){
  if(!$('#'+view))continue;
  $('#'+view).onclick=()=>{
    $('#cards').classList.toggle('list',view==='list');
    for(const mode of ['grid','list'])$('#'+mode).setAttribute('aria-pressed',mode===view);
  };
}
