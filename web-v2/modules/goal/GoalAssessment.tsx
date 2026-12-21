import { useState, type Ref } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Icon } from '../../components/icons/Icon';
import {ChatModel,useChatModel} from '../../components/ui/ChatModel';
import type { GoalDetail, RunCommand } from './types';
import './conversation.css';
import { StageDocument } from './StageDocument';

type Answer = { choice:number|null; text:string };
const labels = {objective:'预期结果',motivation:'动机',value:'定位与重点',domain:'业务领域',facts:'已知事实',gap:'当前差距',scope:'范围',delivery:'交付方式',constraints:'约束',acceptance:'验收依据',risks:'风险与假设'};
const checks:Record<string,string>={intent:'真实诉求',value:'业务价值',scope:'范围',delivery:'交付',success:'成功标准',decisions:'关键决定'};
export function GoalAssessment({detail,run,busy,error,closeRef}:{
  detail:GoalDetail;run:RunCommand;busy:boolean;error:string;closeRef?:Ref<HTMLButtonElement>;
}) {
  const [open,setOpen]=useState(false);
  const chatModel=useChatModel('goal-assessment:'+detail.goal.id);
  function analyze(action:'assess'|'plan-outline'|'plan-stage', input:Record<string,unknown>={}) {
    if (chatModel.unavailable) return Promise.resolve(false);
    return run(action,{...input,model:chatModel.selected});
  }
  const [draft,setDraft]=useState<Record<number,Answer>>({});
  const assessment=detail.assessment;
  const result=assessment?.result;
  const answered=assessment?.answers;
  const review=result?.status==='review';
  const [revisit,setRevisit]=useState(false);
  const preview=detail.outline?.preview && !revisit;
  const saved=result?.status==='clarify'?preview:answered;
  const [revision,setRevision]=useState('');
  async function advance() {
    if (!assessment) return;
    const previous=assessment.assessmentId;
    if (result?.status==='verify') {
      await analyze('assess',{previous});
      return;
    }
    if (review && revision.trim()) {
      if (await analyze('assess',{previous,feedback:revision})) setRevision('');
      return;
    }
    if (!answered && !(await run('answer-assessment',{assessmentId:previous,answers,confirm:review}))) return;
    if (!review && await analyze('assess',{previous})) setDraft({});
  }
  const [feedback,setFeedback]=useState('');
  const [editing,setEditing]=useState(false);
  const outline=detail.outline;
  const plan=saved?outline?.result.stages:null;
  const stage=detail.stageDraft;
  const [trial,setTrial]=useState<Record<string,string>>({});
  function generate(regenerate=false) {
    return analyze('plan-outline',{assessmentId:assessment?.assessmentId,previous:outline?.id,preview:result?.status==='clarify',
      regenerate:regenerate || !!(outline && !plan),feedback:regenerate?'':feedback});
  }
  const answers=result?.questions.map((_,index)=>draft[index]) ?? [];
  const ready=answers.length>0 && answers.every(a=>a && (a.choice!==null || a.text.trim()));
  function choose(index:number,choice:number|null,text=draft[index]?.text ?? '') {
    setDraft(previous=>({...previous,[index]:{choice,text}}));
  }
  return <Dialog.Root open={open} onOpenChange={visible=>{
    setOpen(visible);
    if (!visible) setTrial({});
    if (visible && !assessment && !busy) void analyze('assess');
  }}>
    <Dialog.Trigger>{stage?'查看工作明细':outline?'查看规划详情':assessment?'查看研判详情':'开始研判'}</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="goal-chat-shade goal-assessment-shade" />
      <Dialog.Content className="goal-chat goal-assessment">
        <header><div><Dialog.Title>{detail.goal.title}</Dialog.Title>
          <Dialog.Description>{saved?(outline?.employeeName ?? 'Brush'):'Brush 智能助理'} · {stage?'工作预览，还没开始执行':'目标推进'}</Dialog.Description></div>
          <Dialog.Close ref={closeRef} aria-label="关闭" title="关闭"><Icon name="close" /></Dialog.Close>
        </header>
        <ol className="goal-steps" aria-label="目标推进步骤">
          {['目标研判','目标规划','阶段执行','目标评测'].map((name,i)=><li key={name} aria-current={i===(stage?2:saved?1:0)?'step':undefined}>
            <b>0{i+1} {name}</b><span>{['研判技能','规划技能','阶段规划技能','核对成果'][i]}</span>
          </li>)}
        </ol>
        <div className="goal-chat-log" key={stage?.threadId??(plan?outline?.id:assessment?.assessmentId)}>
          {stage && <>
            <strong>第 {stage.stage} 阶段 · {stage.title}</strong>
            <p className="stage-count">{stage.items.length} 项工作 · 预计生成 {stage.items.flatMap(w=>w.documents).length} 份文档 ·
              {' '}执行时需确认 {stage.items.filter(w=>w.method==='人工确认').length} 次</p>
            {stage.items.map(w=><section className="stage-work" key={w.number}>
              <div><strong>{String(w.number).padStart(2,'0')}　{w.name}</strong>
                <span data-human={w.method==='人工确认'}>{w.method==='人工确认'?'执行时需确认':w.method==='缺少能力'?'暂时无法执行':'由 AI 处理'}</span></div>
              <p>{w.description}</p>
              {!!w.questions?.length && <details className="stage-questions"><summary>试选 {w.questions.length} 个问题 · 已选 {w.questions.filter(q=>trial[q.question]?.trim()).length} 项</summary>
                <small>可修改建议，也可自己填。只影响下方文档预览，不会提交。</small>
                <ul>{w.questions.map((q,index)=><li key={q.question}>
                <details open={index===0}><summary>{index+1}. {q.question}</summary>
                  {q.options.map((o,i)=><label key={o}>
                    <input type="radio" name={q.question} checked={trial[q.question]===o}
                      onChange={()=>setTrial(prev=>({...prev,[q.question]:o}))}/>
                    <span>{o}{i===0&&<em>建议</em>}</span></label>)}
                  <small>{q.reason}</small>
                  <textarea rows={2} aria-label={'试填：'+q.question} placeholder="自己填，或修改选中的建议" maxLength={1000}
                    value={trial[q.question]??''} onChange={event=>setTrial({...trial,[q.question]:event.target.value})}/>
                </details>
              </li>)}</ul></details>}
              {w.documents.map(title=><StageDocument key={title} title={title} stage={stage} choices={trial} answers={assessment?.history}/>)}
              <details className="work-info"><summary>执行详情</summary>
                <p>预期结果　{w.output}</p>
                {!!w.dependencies.length && <p>先完成　{w.dependencies.map(n=>stage.items[n-1]?.name).join('、')}</p>}
                <p>使用能力　{w.skillId||w.workflowId||w.method}</p><p>选择理由　{w.reason}</p>
                {w.instruction && <p>执行说明　{w.instruction}</p>}
                <p>完成条件　{w.acceptance}</p>
              </details>
            </section>)}
          </>}
          {!assessment && !error && <p role="status">正在核对目标、历史进展与待确认事项…</p>}
          {saved && !plan && <p role="status">{busy?'正在分析已有进展，规划大阶段…':assessment?.match ?? '研判已确认，尚未生成规划。'}</p>}
          {plan && !stage && <>
            <strong>目标规划 · 共 {plan.length} 步</strong>
            {plan.map((s,i)=><details className="serial-step" key={i}>
              <summary>第 {i+1} 步　{s.name}<small>待开始</small></summary>
              <p>{s.description}</p><p><b>完成条件　</b>{s.completion}</p>
            </details>)}
            {editing && <textarea aria-label="调整意见" placeholder="写下想增加、删除或修改的步骤" maxLength={2000}
              disabled={busy} value={feedback} onChange={event=>setFeedback(event.target.value)}/>}
          </>}
          {result && !plan && <details open={!saved}><summary>第 {assessment?.round ?? 1} 轮 · {result.status==='verify'?'待核实事实':review?'目标研判报告':answered?'已保存回答':'请你选择'} · {result.achievementMode}</summary>
            {result.factGaps?.map(gap=><p key={gap.fact}>{gap.fact} · {gap.reason}。建议补充材料：{gap.source}</p>)}
            <p>{result.conclusion}</p>
            <details open={review && !saved}><summary>查看研判报告</summary>
              <strong>{result.objective}</strong>
              {(Object.keys(labels) as (keyof typeof labels)[]).slice(1).map(key=>
                <p key={key}><b>{labels[key]}　</b>{result[key]}</p>)}
              {Object.entries(result.checks??{}).map(([k,v])=><p key={k}>{checks[k]} · {v.met?'已明确':'待澄清'}　{v.evidence}</p>)}
              {assessment?.history?.map((h,i)=><p key={i}>{h.question}　{h.answer}</p>)}
            </details>
            {review && !saved && <textarea aria-label="修订意见" placeholder="有不同意见可在此补充并重新研判" disabled={busy}
              value={revision} maxLength={2000} onChange={e=>setRevision(e.target.value)}/>}
            {!preview && result.questions.map((q,index)=><fieldset key={index}>
              <legend>{index+1}. {q.question}</legend>
              {answered ? <p>你的回答　{answered[index].answer}</p> : <>
                {q.options.map((option,i)=><label key={i}>
                  <input type="radio" name={'answer-'+index} checked={draft[index]?.choice===i}
                    disabled={busy} onChange={()=>choose(index,i)}/>
                  <span>{option}{i===0 && <em>推荐</em>}</span>
                </label>)}
                <label><input type="radio" name={'answer-'+index} checked={draft[index]?.choice===null}
                  disabled={busy} onChange={()=>choose(index,null)}/>自定义回答</label>
                {draft[index]?.choice===null && <textarea aria-label={'第'+(index+1)+'题自定义回答'}
                  rows={3} maxLength={2000} placeholder="写下你的判断…" value={draft[index].text}
                  disabled={busy} onChange={event=>choose(index,null,event.target.value)}/>}
              </>}
              <details><summary>为什么推荐第一项？</summary><small>{q.reason}</small></details>
            </fieldset>)}
          </details>}
        </div>
        <footer>
          {error && <p role="alert">{error}</p>}
          <div className="goal-chat-bar">
            {(stage?.model ?? (plan ? outline?.model : assessment?.model)) && <small>本次回复 · {stage?.model ?? (plan ? outline?.model : assessment?.model)}</small>}
            <ChatModel model={chatModel} disabled={busy}/>
          </div>
          {stage ? <small>现在不用确认。关闭工作预览会清空试选，不会派发任务。</small> : plan ? <div className="goal-chat-bar">
            {outline?.confirmed && <button className="goal-advance" disabled={busy} onClick={()=>void analyze('plan-stage',{
              assessmentId:assessment?.assessmentId,outlineId:outline.id,stage:1,preview:!!outline.preview})}>{busy?'正在拆解…':'预览第一阶段'}</button>}
            <small role="status">{busy?'处理中…':outline?.confirmed?'已保存，未启动执行':'待确认'}</small>
            {!outline?.confirmed && <>
              <button disabled={busy} onClick={()=>void generate(true).then(ok=>{if(ok){setFeedback('');setEditing(false);}})}>重新规划</button>
              <button disabled={busy} onClick={()=>setEditing(!editing)}>{editing?'取消':'调整规划'}</button>
              <button className="goal-advance" disabled={busy || (editing&&!feedback.trim())}
                onClick={async()=>{if(editing){if(await generate()){setFeedback('');setEditing(false);}}
                  else await run('confirm-outline',{assessmentId:assessment?.assessmentId,previous:outline?.id,preview:!!outline?.preview});}}>
                {editing?'更新规划':'确认规划'}</button>
            </>}
          </div> : <>
          {result?.status==='clarify' && !answered && !!assessment?.history?.length &&
            <button disabled={busy} onClick={()=>outline?setRevisit(!revisit):void generate()}>
              {preview?'补充回答':busy?'正在生成规划…':'先看规划'}</button>}
          <div className="goal-chat-bar"><small role="status">{result?.status==='verify'?'可在推进全景中让员工查找材料，也可自行补充。':saved?'仅生成规划，不执行。':review?'确认后可单独发起规划。':answered?'已保存，继续检查还缺什么。':'已答 '+answers.filter(a=>a && (a.choice!==null||a.text.trim())).length+' / '+answers.length+' · 可自定义回答'}</small>
            {assessment && !answered && !result?.status ? <button disabled={busy} onClick={()=>void analyze('assess',{replaceAssessmentId:assessment.assessmentId})}>重新研判</button> : saved ? <button className="goal-advance" disabled={busy} onClick={()=>void generate()}>
              {busy?'规划中…':'生成规划'}</button> : result ?
              <button className="goal-advance" disabled={busy || (result.status!=='verify' && !review && !answered && !ready)}
                onClick={()=>void advance()}>{busy?'研判中…':review?(revision.trim()?'重新研判':'确认报告'):'继续研判'}</button>
              : error && <button disabled={busy} onClick={()=>void analyze('assess')}>重新研判</button>}
          </div></>}
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
