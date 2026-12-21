import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { useState } from 'react';

export type RequirementChatItem = { turnId: string; id: string; type: 'message' | 'tool'; text: string;
  status: string; command?: string; output?: string; exitCode?: number; tool?: string };
export type RequirementChatTurn = { id: string; prompt: string; answer: string; status: string; error?: string; model?: string };

function promptLabel(prompt: string) {
  // Historical prompts remain intact in storage; only known shortcut templates get a concise label.
  if (prompt.startsWith('排期：')) return '查看需求排期。';
  if (prompt.startsWith('提测：')) return '请创建提测单并跟进提测。';
  return prompt;
}

function ToolEvent({item, running}: {item: RequirementChatItem; running: boolean}) {
  return <details className="requirement-tool-event" data-tool-status={item.status}>
    <summary><span>{item.command ? '执行命令' : item.tool || '调用工具'}</span>
      <small>{item.status === 'running' || item.status === 'inProgress'
        ? running ? '执行中' : '执行结果待核对'
        : item.status === 'failed' || (item.exitCode !== undefined && item.exitCode !== 0) ? '失败' : '已返回'}</small></summary>
    {item.command && <pre aria-label="执行命令"><code>{item.command}</code></pre>}
    {item.output && <pre aria-label="工具输出"><code>{item.output}</code></pre>}
    {item.exitCode !== undefined && <small>退出码 {item.exitCode}</small>}
  </details>;
}

function messageRuns(items: RequirementChatItem[]) {
  const runs: {id:string;type:'message'|'tools';items:RequirementChatItem[]}[]=[];
  for(const item of items) {
    const previous=runs.at(-1);
    if(item.type==='tool' && previous?.type==='tools') previous.items.push(item);
    else runs.push({id:item.id,type:item.type==='tool'?'tools':'message',items:[item]});
  }
  return runs;
}

export function RequirementMessages({ turn, items, employee }: {
  turn: RequirementChatTurn; items: RequirementChatItem[]; employee: string;
}) {
  const [copyState, setCopyState] = useState('复制回答');
  const messages = items.filter(item => item.type === 'message');
  const finalMessage = messages.at(-1);
  const fallbackAnswer = turn.answer && (!finalMessage || finalMessage.text.trim() !== turn.answer.trim());
  return <article className="requirement-turn" aria-label="一轮需求沟通">
    <div className="requirement-user-row"><div className="requirement-user-message">{promptLabel(turn.prompt)}</div></div>
    {(items.length > 0 || turn.answer) && <small className="requirement-message-author">{employee}{turn.model ? ' · ' + turn.model : ''}</small>}
    {messageRuns(items).map(run => run.type === 'message' ? <div className="requirement-assistant-message" data-message-id={run.id} key={run.id}>
      <MarkdownContent>{run.items[0].text}</MarkdownContent>
    </div> : <details className="requirement-tool-run" key={run.id}>
      <summary>工具执行 · {run.items.length} 项{turn.status==='running' && run.items.some(item=>['running','inProgress'].includes(item.status)) ? ' · 处理中' : ''}</summary>
      {run.items.map(item=><ToolEvent item={item} running={turn.status==='running'} key={item.id} />)}
    </details>)}
    {fallbackAnswer && <div className="requirement-assistant-message"><MarkdownContent>{turn.answer}</MarkdownContent></div>}
    {turn.status === 'running' && <p className="requirement-live-status" role="status">{items.length ? '员工正在处理…' : '正在连接需求跟进员工…'}</p>}
    {turn.error && <div className="requirement-message-error" role="alert"><strong>本轮未完成</strong><p>{turn.error}</p></div>}
    {turn.status === 'completed' && turn.answer && <button type="button" className="requirement-copy-answer" title={copyState} aria-label={copyState}
      onClick={() => void navigator.clipboard.writeText(turn.answer).then(() => setCopyState('已复制回答')).catch(() => setCopyState('复制失败，请重试'))}>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {copyState === '已复制回答' ? <path d="m5 12 4 4L19 6" /> : <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></>}
      </svg>
    </button>}
  </article>;
}
