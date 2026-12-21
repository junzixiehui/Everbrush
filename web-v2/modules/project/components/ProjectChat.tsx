import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { MarkdownContent } from '../../../components/markdown/MarkdownContent';
import type { ProjectChatSnapshot, ProjectChatTurn } from '../../../../shared/project-chat';
import type { WorkspaceProject } from '../../../../shared/overview';
import { api } from '../../../infrastructure/http';
import { OrcaComposer } from '../../../components/ui/OrcaComposer';
import { ChatModel, useChatModel } from '../../../components/ui/ChatModel';
import type { ChatSelection, ChatCatalog } from '../../../../shared/project-chat';
import './project-chat.css';
import { ProjectFiles } from './ProjectFiles';
import './orca-session.css';

const turnStatus = {
  queued: '等待调度',
  running: 'Codex 正在处理',
  completed: '已完成',
  failed: '失败',
  interrupted: '已停止',
};
const live = (turn?: ProjectChatTurn) => turn?.status === 'queued' || turn?.status === 'running';
const post = (body: object): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

type ChatProps = {
  project: Pick<WorkspaceProject, 'id' | 'name' | 'path'>;
  branch?: string | null;
  workId?: string;
  workTitle?: string;
  visible: boolean;
  showTranscript: boolean;
  composer: HTMLElement | null;
  onOpen: () => void;
  employee?: string;
  topic?: string;
  projectPicker?: React.ReactNode;
  onLock?: (locked: boolean) => void;
};
export function ProjectChat(props: ChatProps) {
  const selectionKey =
    'everbrush.orca.' + JSON.stringify([props.project.id, props.workId, props.employee, props.topic]);
  const [pick, choose] = useState<ChatSelection>(() => {
    try {
      const selected = JSON.parse(sessionStorage.getItem(selectionKey) || '{}');
      return {
        employee: props.employee || selected.employee,
        skill: selected.skill,
        workflow: selected.workflow,
        mode: selected.mode,
        branch: selected.branch,
        topic: props.topic,
      };
    } catch {
      return { employee: props.employee, topic: props.topic };
    }
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(selectionKey, JSON.stringify(pick));
    } catch {
      /* storage may be disabled */
    }
  }, [selectionKey, pick]);
  const [draft, setDraft] = useState('');
  const [panel, expand] = useState('');
  const [reference, setReference] = useState('');
  const [catalog, setCatalog] = useState<ChatCatalog>();
  const [failure, fail] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!props.visible || !props.project.path) return;
    const controller = new AbortController();
    fail('');
    setCatalog(undefined);
    api<ChatCatalog>(
      '/api/projects/' +
        encodeURIComponent(props.project.id) +
        '/chat-options?employee=' +
        encodeURIComponent(pick.employee || ''),
      { signal: controller.signal },
    )
      .then((data) => {
        if (!controller.signal.aborted) setCatalog(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [props.project.id, props.project.path, props.visible, pick.employee, attempt]);
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(pick)) if (v) query.set(k, v);
  const params = query.toString();
  const tools = {
    pick,
    choose,
    panel,
    expand,
    catalog,
    failure,
    draft,
    setDraft,
    reference,
    setReference,
    retry: () => retry((a) => a + 1),
  };
  return <Conversation key={props.project.id + params} {...props} params={params} tools={tools} />;
}
type Tools = {
  pick: ChatSelection;
  choose: (p: ChatSelection) => void;
  panel: string;
  expand: (p: string) => void;
  catalog?: ChatCatalog;
  failure: string;
  retry: () => void;
  draft: string;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
  reference: string;
  setReference: React.Dispatch<React.SetStateAction<string>>;
};
function Conversation({
  project,
  workId,
  workTitle,
  visible,
  showTranscript,
  composer,
  onOpen,
  params,
  tools,
  employee,
  projectPicker,
  onLock,
}: ChatProps & { params: string; tools: Tools }) {
  const { pick, choose, panel, expand, catalog, failure, draft, setDraft, reference, setReference } = tools;
  const [receipt, setReceipt] = useState<{ id: string; status: string }>();
  const flow = catalog?.workflows.find((f) => f.id === pick.workflow);
  const [confirm, ask] = useState(false);
  const [browse, files] = useState<'directory' | 'knowledge'>('directory');
  const runRequest = useRef<{ message: string; id: string } | null>(null);
  const [workflowBusy, starting] = useState(false);
  useEffect(() => {
    if (
      !receipt ||
      !visible ||
      !['queued', 'running', 'pending', 'active', 'paused', 'waiting_input', 'awaiting_acceptance'].includes(
        receipt.status,
      )
    )
      return;
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        api<{ id: string; status: string }>(
          '/api/projects/' + encodeURIComponent(project.id) + '/chat-workflow/' + receipt.id,
          { signal: controller.signal },
        )
          .then(setReceipt)
          .catch((e) => {
            if (!controller.signal.aborted) setError(e.message);
          }),
      3000,
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [receipt, visible, project.id]);
  async function start() {
    if (
      !flow?.runnable ||
      !confirm ||
      !draft.trim() ||
      workflowBusy ||
      pick.branch ||
      pick.skill ||
      reference ||
      workId ||
      pick.topic
    )
      return;
    if (runRequest.current?.message !== draft) runRequest.current = { message: draft, id: crypto.randomUUID() };
    starting(true);
    setError('');
    try {
      setReceipt(
        await api(
          '/api/commands/chat-workflow',
          post({
            projectId: project.id,
            employee: pick.employee,
            workflow: flow.id,
            message: draft,
            requestId: runRequest.current.id,
            confirmed: true,
          }),
        ),
      );
      runRequest.current = null;
      setDraft('');
      ask(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      starting(false);
    }
  }
  const [snapshot, setSnapshot] = useState<ProjectChatSnapshot>();
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const request = useRef<{ id: string; message: string; reference: string; model?: string } | undefined>(undefined);
  const chatModel = useChatModel('project:' + project.id + ':' + params);
  const [copied, copy] = useState('');
  const shown = useRef(visible);
  useEffect(() => {
    shown.current = visible;
    return () => {
      shown.current = false;
    };
  }, [visible]);
  const following = useRef(true);
  useEffect(() => {
    const pane = bottom.current?.closest('.project-center-content');
    if (!pane || !visible || !showTranscript) return;
    following.current = true;
    const track = () => {
      following.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 100;
    };
    pane.addEventListener('scroll', track);
    return () => pane.removeEventListener('scroll', track);
  }, [visible, showTranscript]);
  const bottom = useRef<HTMLDivElement>(null);
  const endpoint = '/api/projects/' + encodeURIComponent(project.id) + '/chat?' + params;
  const last = snapshot?.turns.at(-1);
  const activeId = live(last) ? last?.id : undefined;
  const locked = !!activeId || busy || workflowBusy;
  useEffect(() => {
    onLock?.(locked);
    return () => onLock?.(false);
  }, [locked, onLock]);
  const canLaunch = flow?.runnable && !workId && !pick.topic && !pick.skill && !pick.branch && !reference;
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    api<ProjectChatSnapshot>(endpoint + (workId ? '&work=' + encodeURIComponent(workId) : ''), {
      signal: controller.signal,
    })
      .then((data) => setSnapshot((current) => current ?? data))
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [endpoint, workId, refresh]);

  useEffect(() => {
    if (!activeId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const params = new URLSearchParams({ turn: activeId, ...(workId ? { work: workId } : {}) });
      try {
        const data = await api<ProjectChatSnapshot>(endpoint + '&' + params, { signal: controller.signal });
        const turn = data.turns[0];
        if (!controller.signal.aborted && turn) {
          setError((current) => (current === '暂时无法刷新回复，正在重试。' ? '' : current));
          setSnapshot(
            (current) =>
              current && {
                ...current,
                turns: current.turns.map((previous) => (previous.id === activeId ? turn : previous)),
              },
          );
          if (!live(turn)) {
            setStopping(false);
            return;
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) setError('暂时无法刷新回复，正在重试。');
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 450);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [activeId, endpoint, workId]);

  useEffect(() => {
    if (!visible || !showTranscript) return;
    const scroll = bottom.current?.closest('.project-center-content');
    if (scroll && (busy || following.current)) scroll.scrollTop = scroll.scrollHeight;
  }, [visible, showTranscript, last?.status, last?.activity, last?.answer, busy]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const message = draft.trim(),
      path = reference.trim();
    if (locked || !catalog || confirm || activeId || !message || !project.path || !snapshot || chatModel.unavailable) return;
    if (request.current?.message !== message || request.current?.reference !== path || request.current?.model !== chatModel.selected)
      request.current = { id: crypto.randomUUID(), message, reference: path, model: chatModel.selected };
    setBusy(true);
    setError('');
    try {
      const response = await api<ProjectChatSnapshot>(
        '/api/commands/project-chat',
        post({
          projectId: project.id,
          selection: pick,
          workId,
          requestId: request.current.id,
          model: request.current.model,
          message,
          ...(path ? { reference: path } : {}),
        }),
      );
      const sent = response.turns[0];
      setSnapshot((current) => ({
        ...response,
        turns: [...(current?.turns.filter((turn) => turn.id !== sent.id) ?? []), sent].slice(-30),
      }));
      request.current = undefined;
      setDraft((current) => (current.trim() === message ? '' : current));
      setReference((current) => (current.trim() === path ? '' : current));
      expand('');
      if (shown.current) onOpen();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (!activeId || stopping) return;
    setStopping(true);
    try {
      await api('/api/commands/stop-project-chat', post({ id: activeId }));
    } catch (error) {
      setStopping(false);
      setError((error as Error).message);
    }
  }

  if (!visible) return null;
  return (
    <>
      {showTranscript && (
        <section className="project-chat-transcript" aria-label={workTitle ? '事项会话' : '项目会话'}>
          {workTitle && <h2>{workTitle}</h2>}
          {!snapshot && !error && <p>读取会话中…</p>}
          {snapshot && !snapshot.turns.length && (
            <p className="project-chat-empty">
              {workId ? '首次发送会创建此事项的关联会话，并附上当前进展。' : '在下方输入关于本项目的问题。'}
            </p>
          )}
          {snapshot?.turns.map((turn) => {
            const actions = turn.activity.filter((entry) => entry.label !== '推理摘要');
            return (
              <article key={turn.id} className="project-chat-turn">
                <div className="project-chat-question">
                  {turn.prompt}
                  {turn.references.length > 0 && <small>引用 {turn.references.join('、')}</small>}
                </div>
                <div className="project-chat-reply">
                  <p className="project-chat-status">
                    <strong>{catalog?.employees.find((e) => e.id === pick.employee)?.name || 'Codex'}</strong> ·{' '}
                    {turnStatus[turn.status]}
                    {turn.resumed ? ' · 已续接原会话' : ''}
                  </p>
                  {actions.length > 0 && (
                    <details className="project-chat-activity" aria-label="工具动作与进度">
                      <summary>工具执行 · {actions.length} 项</summary>
                      {actions.map((entry) => (
                        <details key={entry.id}>
                          <summary>
                            {entry.label}{' '}
                            <small>
                              {entry.status === 'running'
                                ? live(turn)
                                  ? '进行中'
                                  : '已结束'
                                : entry.status === 'failed'
                                  ? '失败'
                                  : '完成'}
                            </small>
                          </summary>
                          {entry.detail && <p>{entry.detail}</p>}
                        </details>
                      ))}
                    </details>
                  )}
                  {turn.answer && (
                    <div className="project-chat-answer">
                      {turn.model && <small>{turn.model}</small>}
                      <MarkdownContent
                        components={{
                          img: ({ alt }) => <span>{alt}</span>,
                          a: ({ children }) => <span>{children}</span>,
                        }}
                      >
                        {turn.answer}
                      </MarkdownContent>
                    </div>
                  )}
                  {turn.answer && (
                    <button
                      className="tool"
                      title="复制回复"
                      aria-label="复制回复"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(turn.answer!);
                          copy(turn.id);
                          setTimeout(() => copy(''), 1800);
                        } catch {
                          setError('无法访问剪贴板，请手动复制。');
                        }
                      }}
                    >
                      {copied === turn.id ? (
                        '✓'
                      ) : (
                        <svg viewBox="0 0 24 24">
                          <rect x="8" y="8" width="13" height="13" rx="2" />
                          <path d="M15 5V3H3V15H5" />
                        </svg>
                      )}
                    </button>
                  )}
                  {turn.error && <p role="alert">{turn.error}</p>}
                </div>
              </article>
            );
          })}
          <div ref={bottom} />
        </section>
      )}
      {composer &&
        createPortal(
          <form ref={form} className="project-composer" aria-label="项目聊天" onSubmit={send}>
            {failure && (
              <p role="alert">
                {failure}{' '}
                <button type="button" onClick={tools.retry}>
                  重试
                </button>{' '}
                <button type="button" onClick={() => choose({ employee, topic: pick.topic })}>
                  重置选择
                </button>
              </p>
            )}
            {receipt && (
              <p className="orca-note" role="status">
                工作流 · {flow?.name} ·{' '}
                {(
                  {
                    queued: '已排队',
                    running: '运行中',
                    completed: '已完成',
                    succeeded: '已成功',
                    failed: '执行失败',
                    waiting_input: '等待输入',
                    awaiting_acceptance: '等待验收',
                  } as Record<string, string>
                )[receipt.status] || receipt.status}{' '}
                · {receipt.id}
              </p>
            )}
            {confirm && (
              <div className="orca-confirm">
                将由 {catalog?.employees.find((e) => e.id === pick.employee)?.name} 在 {project.name} 正式启动「
                {flow?.name}」，按流程节点执行。
                <button type="button" disabled={workflowBusy} onClick={() => ask(false)}>
                  取消
                </button>
                <button type="button" disabled={workflowBusy} onClick={() => void start()}>
                  确认启动
                </button>
              </div>
            )}
            <OrcaComposer
              label="项目聊天草稿"
              placeholder={workId ? '询问这件事的进展…' : '输入消息，@ 选员工，/ 选技能或工作流'}
              value={draft}
              change={setDraft}
              send={() => form.current?.requestSubmit()}
              disabled={busy || confirm}
              blocked={activeId ? stopping : !catalog || !snapshot || workflowBusy || chatModel.unavailable}
              stop={activeId ? () => void stop() : undefined}
              shortcut={
                locked
                  ? undefined
                  : (symbol) => {
                      expand(symbol === '@' ? '员工' : '能力');
                    }
              }
              context={<ChatModel model={chatModel} disabled={locked || confirm}/>}
              controls={
                <>
                  <button
                    type="button"
                    className="orca-add"
                    aria-label="引用项目文件"
                    title="引用项目文件"
                    disabled={locked || confirm}
                    onClick={() => expand(panel === '文件' ? '' : '文件')}
                  >
                    ＋
                  </button>
                  <select
                    aria-label="对话模式"
                    title="对话模式"
                    disabled={locked || confirm}
                    value={pick.mode || 'discuss'}
                    onChange={(e) => choose({ ...pick, mode: e.target.value as ChatSelection['mode'] })}
                  >
                    <option value="discuss">讨论</option>
                    <option value="plan">规划</option>
                    <option value="check">只读核对</option>
                  </select>
                  <button
                    type="button"
                    title="数字员工"
                    aria-label="数字员工"
                    aria-expanded={panel === '员工'}
                    disabled={locked || confirm}
                    onClick={() => expand(panel === '员工' ? '' : '员工')}
                  >
                    @ {catalog?.employees.find((e) => e.id === pick.employee)?.name || '员工'}
                  </button>
                  <button
                    type="button"
                    aria-label="技能与工作流"
                    title="技能与工作流"
                    aria-pressed={!!(pick.skill || pick.workflow)}
                    disabled={locked || confirm}
                    onClick={() => expand(panel === '能力' ? '' : '能力')}
                  >
                    / 能力
                  </button>
                  {!showTranscript && !!snapshot?.turns.length && (
                    <button type="button" onClick={onOpen}>
                      查看会话
                    </button>
                  )}
                </>
              }
            >
              {panel === '文件' && !pick.branch && (
                <div className="orca-files">
                  <div className="orca-options">
                    {(['directory', 'knowledge'] as const).map((key) => (
                      <button type="button" key={key} aria-pressed={browse === key} onClick={() => files(key)}>
                        {key === 'directory' ? '项目文件' : '项目知识库'}
                      </button>
                    ))}
                  </div>
                  <ProjectFiles
                    projectId={project.id}
                    path={project.path}
                    selected={reference}
                    tab={browse}
                    onSelect={(path) => {
                      setReference(path);
                      expand('');
                    }}
                  />
                </div>
              )}
              {(panel === '文件' || reference) && (
                <div className="orca-options">
                  <input
                    disabled={locked || confirm}
                    autoFocus
                    aria-label="引用文件路径"
                    maxLength={1000}
                    placeholder={pick.branch ? '分支文本路径，如 docs/说明.md' : '项目文件路径，支持文本、图片'}
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={locked || confirm}
                    aria-label="移除引用"
                    title="移除引用"
                    onClick={() => {
                      setReference('');
                      expand('');
                    }}
                  >
                    ×
                  </button>
                </div>
              )}
              {(panel === '员工' || panel === '能力' || pick.skill || pick.workflow) && (
                <div className="orca-options">
                  {!employee && (panel === '员工' || !pick.employee) && (
                    <select
                      aria-label="选择数字员工"
                      disabled={locked || confirm}
                      value={pick.employee || ''}
                      onChange={(e) => {
                        choose({ ...pick, employee: e.target.value, skill: '', workflow: '' });
                        expand('能力');
                      }}
                    >
                      <option value="">项目助手</option>
                      {catalog?.employees.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {!pick.employee && catalog && (
                    <small>
                      {catalog.employees.length ? '选择员工后可用其绑定能力' : '项目未绑定启用的数字员工'}
                    </small>
                  )}
                  {pick.employee && catalog && (
                    <>
                      <select
                        disabled={locked || confirm}
                        aria-label="选择技能"
                        value={pick.skill || ''}
                        onChange={(e) => choose({ ...pick, skill: e.target.value })}
                      >
                        <option value="">{catalog.skills.length ? '选择技能' : '没有可用技能'}</option>
                        {catalog.skills.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                      <select
                        disabled={locked || confirm}
                        aria-label="选择工作流"
                        value={pick.workflow || ''}
                        onChange={(e) => choose({ ...pick, workflow: e.target.value })}
                      >
                        <option value="">{catalog.workflows.length ? '选择工作流' : '没有可用工作流'}</option>
                        {catalog.workflows.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                            {w.runnable ? '' : ' · 仅供讨论'}
                          </option>
                        ))}
                      </select>
                      {flow && <small>发送仅讨论流程</small>}
                      {canLaunch && (
                        <button
                          type="button"
                          disabled={!draft.trim() || locked || confirm}
                          onClick={() => ask(true)}
                        >
                          启动工作流
                        </button>
                      )}
                      {flow?.runnable && !canLaunch && (
                        <small>正式启动需在项目会话使用当前目录，清除技能及附件。</small>
                      )}
                    </>
                  )}
                </div>
              )}
            </OrcaComposer>
            <div className="orca-options orca-note">
              {projectPicker || (
                <span title={project.path ?? ''}>
                  {workId ? '事项会话 · ' + workTitle : '项目会话 · ' + project.name}
                </span>
              )}
              {catalog?.branches.length ? (
                <select
                  aria-label="选择分支"
                  title="指定分支按 Git 提交读取，不切换工作目录"
                  value={pick.branch || ''}
                  disabled={locked || confirm}
                  onChange={(e) => choose({ ...pick, branch: e.target.value })}
                >
                  <option value="">⑂ {catalog.current || '当前目录'} · 工作区</option>
                  {catalog.branches.map((b) => (
                    <option key={b} value={b}>
                      ⑂ {b} · 提交
                    </option>
                  ))}
                </select>
              ) : null}
              {!project.path && <span>未登记本地目录</span>}
            </div>
            {error && (
              <div className="project-chat-error" role="alert">
                {error}{' '}
                {!snapshot && (
                  <button
                    type="button"
                    onClick={() => {
                      setError('');
                      setRefresh((value) => value + 1);
                    }}
                  >
                    重试读取
                  </button>
                )}
              </div>
            )}
          </form>,
          composer,
        )}
    </>
  );
}



