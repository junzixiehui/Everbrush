import { useEffect, useRef, useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Link } from 'react-router';
import { Icon } from '../../components/icons/Icon';
import { ChatModel, useChatModel } from '../../components/ui/ChatModel';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { displayTime } from '../../shared/utils/displayTime';
import { runUrl } from '../work-item';
import type { GoalDetail, RunCommand } from './types';
import './conversation.css';

type Props = {detail:GoalDetail; run:RunCommand; busy:boolean; error:string};

export function GoalConversation({detail,run,busy,error}:Props) {
  const {goal,conditions,operations,executions} = detail;
  const [open,setOpen] = useState(false);
  const chatModel = useChatModel('goal-plan:' + goal.id);
  const [message,setMessage] = useState('');
  const [attachment,setAttachment] = useState('');
  const [fileError,setFileError] = useState('');
  const [reading,setReading] = useState(false);
  const [pending,setPending] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const rows = operations.filter(row => ['goal.alignment_message','goal.proposed','goal.alignment_failed','goal.alignment_confirmed',
    'goal.plan_message','goal.plan_proposed','goal.plan_failed','goal.plan_adopted'].includes(row.action));
  const latest = rows.find(row => row.action.startsWith('goal.plan_') && row.detail.version === goal.version);
  const proposal = latest?.action==='goal.plan_proposed' && latest.detail.expectedPlanVersion===(detail.progression?.version ?? 0)
    ? latest.detail : undefined;
  const approval = executions.find(item => item.work_status === 'awaiting_acceptance');
  const running = executions.some(item => ['queued','running','unknown'].includes(item.status));
  const project = detail.context.find(item => item.kind === 'project')?.project_name;

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      if (body.current) body.current.scrollTop = body.current.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  },[open,rows.length,pending]);

  function show(visible:boolean) {
    setOpen(visible);
    if (visible && !proposal && !busy && conditions.length && !approval && !running && !detail.progression) {
      void run('propose-plan',{model:chatModel.selected});
    }
  }

  async function attach(input:File) {
    setReading(true);
    setFileError('');
    setAttachment('');
    try {
      if (input.size > 48000 || !/\.(md|txt|csv|json)$/i.test(input.name)) throw new Error('请选择 48 KB 以内的 Markdown、文本、CSV 或 JSON 文件。');
      const content = input.name+'\n'+await input.text();
      if (content.length > 12000) throw new Error('附件最多 12000 字，请截取相关部分。');
      setAttachment(content);
    } catch (reason) { setFileError((reason as Error).message); }
    finally { setReading(false); }
  }

  async function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || reading || approval || running || !message.trim() || chatModel.unavailable) return;
    setPending(message);
    if (await run('propose-plan',{message,attachment,model:chatModel.selected})) {
      setMessage('');
      setAttachment('');
    }
    setPending('');
  }

  return <Dialog.Root open={open} onOpenChange={show}>
    <Dialog.Trigger disabled={!conditions.length} title="打开目标推进对话">{detail.progression || proposal ? '对话' : '开启'}</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="goal-chat-shade" />
      <Dialog.Content className="goal-chat">
        <header>
          <div><Dialog.Title>{goal.title}</Dialog.Title>
            <Dialog.Description>{executions[0]?.employee_name ?? '目标推进助手'} · {project ?? '目标对齐'} · {approval ? (approval.review ? '待审批' : '待验收') : running ? '执行中' : '进行中'}</Dialog.Description></div>
          <Dialog.Close title="关闭对话" aria-label="关闭对话"><Icon name="close" /></Dialog.Close>
        </header>
        <div className="goal-chat-log" ref={body} role="log" aria-label="目标对话记录">
          {!!detail.documents?.length && <details><summary>关联文档（{detail.documents.length}）</summary>
            {detail.documents.map((document,index) => <p key={index}><strong>{document.source.split('/').pop()}</strong> · {document.content}</p>)}
          </details>}
          {rows.slice().reverse().map(({sequence,detail:item,occurred_at,action}) => {
            const mine = !!item.message && !item.opening;
            if (item.opening) return null;
            return <article key={sequence} data-mine={mine}>
              <small>{mine ? '我' : '目标推进助手'} · {displayTime(occurred_at)}{item.model ? ' · '+item.model : ''}</small>
              {item.message && <p>{item.message}</p>}
              {item.plan && <><strong>推进计划 · {item.employeeId}</strong>
                <p>{item.rule?.mode==='delivery' ? '一次性交付' : '沿用当前达成规则'} · 确认后自动派工</p>
                <ol>{item.plan.intents.map(intent=>{
                  const stage=item.plan?.stages.find(row=>row.id===intent.stage);
                  return <li key={intent.key}><strong>{stage ? stage.name+' · ' : ''}{intent.objective}</strong>
                    <p>验收条件　{[...new Set([...intent.criteria,...(stage?.exitCriteria ?? [])])].join('、')}</p>
                    {!!intent.dependencies.length && <small>依赖　{intent.dependencies.map(key=>item.plan?.intents.find(row=>row.key===key)?.objective).join('、')}</small>}
                  </li>;
                })}</ol></>}
              {item.attachment && <details><summary>{item.attachment.split('\n')[0]}</summary><pre>{item.attachment}</pre></details>}
              {item.proposal && <>
                <MarkdownContent disallowedElements={['img']}>{item.proposal.reply}</MarkdownContent>
                {item.proposal.stage && <p>阶段建议　{item.proposal.stage.major} · {item.proposal.stage.minor}</p>}
                {item.proposal.plan && <MarkdownContent disallowedElements={['img']}>{item.proposal.plan}</MarkdownContent>}
                <details><summary>查看目标调整建议</summary><strong>{item.proposal.title}</strong><p>{item.proposal.requirement}</p><p>{item.proposal.verification}</p></details>
              </>}
              {item.threadId && <a href={'codex://threads/'+item.threadId}>打开原始会话</a>}
              {item.reason && <p>{item.reason}</p>}
              {action === 'goal.alignment_confirmed' && <p>已确认目标版本 {item.version}</p>}
            </article>;
          })}
          {pending && <article data-mine="true"><p>{pending}</p></article>}
          {busy && <p role="status">{pending ? '正在分析你的补充…' : '正在处理目标和上下文…'}</p>}
          {!busy && latest?.action === 'goal.plan_message' && <p role="status">本轮计划尚未回读，可稍后重新打开核对。</p>}
          {executions[0] && <Link to={runUrl(executions[0].id)}>查看最近执行过程</Link>}
        </div>
        <footer>
          {approval && <Link to="/now">请先在「我需要关注」处理{approval.review ? '待审批' : '待验收'}工作，再继续规划</Link>}
          {running && <p>当前执行尚未结束，请核对执行结果。</p>}
          {(error || fileError) && <p role="alert">{fileError || error}</p>}
          {!approval && !running && !proposal && (detail.progression || latest || error) &&
            <button disabled={busy || chatModel.unavailable} onClick={() => void run('propose-plan',{model:chatModel.selected})}>重新规划</button>}
          <form onSubmit={send}>
            <textarea aria-label="对话内容" placeholder="补充背景或调整推进计划…" disabled={busy || !!approval || running} maxLength={2000} value={message}
              onChange={event => setMessage(event.target.value)} onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }} />
            <input hidden ref={file} type="file" accept=".md,.txt,.csv,.json" onChange={event => {
              const input = event.target.files?.[0];
              if (input) void attach(input);
              event.target.value='';
            }} />
            <div className="goal-chat-bar">
              <button type="button" title="添加文本附件" aria-label="添加文本附件" disabled={busy || reading || !!approval || running} onClick={() => file.current?.click()}><Icon name="plus" /></button>
              {attachment && <button type="button" disabled={busy} onClick={() => setAttachment('')} title="移除附件">{attachment.split('\n')[0]} ×</button>}
              <ChatModel model={chatModel} disabled={busy || running}/>
              <button title="发送" aria-label="发送" disabled={busy || reading || !!approval || running || !message.trim() || chatModel.unavailable}><Icon name="send" /></button>
            </div>
          </form>
          <div className="goal-chat-bar">
            <Dialog.Close>取消</Dialog.Close>
            <button className="goal-advance" disabled={busy || reading || !!approval || running || !proposal || !!message.trim() || !!attachment}
              onClick={async () => {
                if (proposal?.proposalId && await run('adopt-plan',{proposalId:proposal.proposalId,confirmed:true})) setOpen(false);
              }}>确认推进</button>
          </div>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
