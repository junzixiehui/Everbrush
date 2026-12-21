import { CodexClient } from './codex-client.js';
import { resolve } from 'node:path';
import { dispatchCodex } from './codex-dispatch.js';

export function structuredCodex({ database, category, projectId, ...request }) {
  return dispatchCodex(database, { category, projectId, conversationId: request.conversationId, worktreeId: request.worktreeId }, dispatch => runStructuredCodex(dispatch, request));
}

export function conversationalCodex({ database, projectId, conversationId, ...request }) {
  return dispatchCodex(database, { category: 'project_chat', projectId, conversationId },
    dispatch => runStructuredCodex(dispatch, { ...request, plainText: true }));
}

async function runStructuredCodex(dispatch, { root, model, developerInstructions, userPrompt, input, outputSchema, timeoutMs = 90000,
  onTurnStarted, onEvent, onTurnFinished, interactiveChat = false, enableShell = interactiveChat, plainText = false, signal, image = undefined }) {
  let resolveTurn, rejectTurn, threadId, turnId, timeout;
  const earlyCompletions = new Map();
  let awaitingStartReply = false;
  const completed = new Promise((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
  completed.catch(() => {});
  const client = new CodexClient((method, params) => {
    if (method === 'stderr' || (threadId && params.threadId === threadId)) onEvent?.(method, params);
    if (method === 'turn/completed' && threadId && params.threadId === threadId) {
      if (turnId && params.turn?.id === turnId) resolveTurn(params.turn);
      else if (awaitingStartReply && params.turn?.id && earlyCompletions.size < 32) earlyCompletions.set(params.turn.id, params.turn);
    }
  }, rejectTurn, enableShell, false, dispatch.category==='public_research', interactiveChat);
  const interrupt = () => {
    if (threadId && turnId) client.request('turn/interrupt', { threadId, turnId }).catch(rejectTurn);
  };
  try {
    signal?.throwIfAborted();
    await client.initialize();
    const options = { cwd: resolve(root), model, developerInstructions };
    const started = await dispatch.open(client, options);
    threadId = started.thread.id;
    signal?.throwIfAborted();
    timeout = setTimeout(() => rejectTurn(new Error(plainText ? 'Codex 回复超时，轮次状态待核对' : 'Codex 结构化输出超时')), timeoutMs);
    // Orca receives turn events independently of the turn/start reply. Arm
    // before dispatch and match the returned turn before settling this call.
    awaitingStartReply = true;
    const { turn } = await dispatch.startTurn(client, {
      input: [{ type: 'text', text: userPrompt ?? JSON.stringify(input) },...(image?[{type:'image',url:image}]:[])], outputSchema,
    });
    turnId = turn.id;
    awaitingStartReply = false;
    onTurnStarted?.({ threadId, turnId: turn.id, resumed: started.resumed, week: dispatch.week, model, scope: dispatch.scope });
    if (earlyCompletions.has(turnId)) resolveTurn(earlyCompletions.get(turnId));
    earlyCompletions.clear();
    if (!signal?.aborted) signal?.addEventListener('abort', interrupt, { once: true });
    else if (!terminalTurn(turn)) interrupt();
    const finished = await completed;
    dispatch.finishTurn(finished, turn.id);
    onTurnFinished?.(finished.status);
    if (finished.status !== 'completed') throw new Error(finished.error?.message || 'Codex 执行未完成');
    const history = await client.request('thread/read', { threadId, includeTurns: true });
    const items = history.thread.turns.find(item => item.id === turn.id)?.items ?? [];
    const response = items.filter(item => item.type === 'agentMessage').at(-1);
    const commandReceipts = items.filter(item => item.type === 'commandExecution')
      .map(({ id, status, exitCode }) => ({ id, status, exitCode }));
    // A batched open is reported as "other". Only view references prove a page was opened.
    const openedPages=dispatch.category==='public_research' ? items
      .filter(item=>item.type==='webSearch' && item.completedAtMs)
      .flatMap(item=>item.results??[])
      .filter(result=>/^turn\d+view\d+$/.test(result.ref_id) && typeof result.url==='string')
      .map(result=>result.url) : [];
    return { openedPages, output: plainText ? response?.text ?? '' : JSON.parse(response?.text ?? 'null'),
      ...(['goal_assessment','goal_planning','stage_planning'].includes(dispatch.category) ? {rawOutput:response?.text} : {}), threadId, turnId: turn.id, resumed: started.resumed,
      week: dispatch.week, model, scope: dispatch.scope, commandReceipts };
  } finally {
    signal?.removeEventListener('abort', interrupt);
    clearTimeout(timeout);
    client.close();
  }
}

function terminalTurn(turn) {
  return ['completed', 'failed', 'interrupted'].includes(turn.status);
}
