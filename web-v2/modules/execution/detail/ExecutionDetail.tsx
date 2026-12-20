import { ObjectId } from '../../../components/data-display/ObjectId';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { CaseDetail, DeliveryHistory, DiagnosisResult, Evidence } from '../../../../shared/contracts';
import { problemCategoryLabels } from '../../../../shared/contracts';
import { api } from '../../../infrastructure/http';
import { AcceptButton, ReturnDeliveryButton, RetryRequirementInterruptionButton } from '../../work-item/Commands';
import { signalUrl } from '../../work-item/parts';
import { WorkJourney } from '../../work-item/components/WorkJourney';
import { MarkdownDocument } from '../../../components/markdown/MarkdownDocument';
import { ExecutionLogView } from '../log/ExecutionLogView';
import { ExecutionMaterials, MaterialFiles } from '../material/ExecutionMaterials';
import { SpaceDetailsPanel } from '../../../components/layout/SpaceDetailsPanel';
import { displayTime } from '../../../shared/utils/displayTime';

export const roleLabels: Record<string, string> = { controller: '总控 Agent', coordinator: '数字员工协调 Agent', specialist: '专业诊断 Agent' };
export const statusLabels: Record<string, string> = { queued: '等待执行', running: '运行中', completed: '本轮已完成', succeeded: '已完成', pending: '待执行', failed: '失败', unknown: '待核对' };
const Copy = ({ children }: { children: string }) => <p className="live-copy my-3">{children}</p>;
const stageNames: Record<string, string> = { controller: '识别与路由', coordinator: '制定诊断计划', specialist: '执行与验证', 'reply-operator': '回复运营' };
const planningStages: Record<string, string> = { collect: '采集并固定证据', controller: '核对路由', coordinator: '划分方案范围', specialist: '梳理链路和技术方案' };
function stepRole(detail: CaseDetail, step: string) {
  if (step === 'collect') return '系统 · document / Git';
  if (detail.workflow_version_id === 'project-delegation-v1' && step === 'specialist') return '项目执行 Agent';
  return detail.workflow_version_id === 'project-plan-v1' && step === 'specialist' ? '技术设计 Agent' : roleLabels[step];
}
function runStepLabels(detail: CaseDetail): Record<string, string> {
  if (detail.workflow_version_id === 'project-delegation-v1') return { specialist: '执行用户交办' };
  if (['project-support-v2', 'project-support-v3'].includes(detail.workflow_version_id || '')) {
    return { specialist: '排查并交付', 'reply-operator': '回复运营' };
  }
  if (detail.workflow_version_id === 'project-plan-v1') return planningStages;
  return stageNames;
}

function isExecutionRecord(item: Evidence) {
  return item.path.startsWith('execution-log:') || item.path.startsWith('invocation:');
}

export function RunActivity({ detail, compact = false }: { detail: CaseDetail; compact?: boolean }) {
  const executionRecords = detail.evidence.filter(isExecutionRecord);
  return <>
    <ExecutionLogView key={detail.run_id} detail={detail} labels={runStepLabels(detail)} compact={compact}
      actor={step => stepRole(detail, step)} evidence={(run, ids) => <ExecutionMaterials detail={run} evidenceIds={ids} />} />
    {executionRecords.length > 0 && <details className="execution-progress-card">
      <summary>Agent 输入与工具结果（{executionRecords.length}）</summary>
      <MaterialFiles key={detail.id} caseId={detail.id} kind="evidence" items={executionRecords} inline />
    </details>}
  </>;
}
function PreviousDeliveries({ detail }: { detail: CaseDetail }) {
  const [history, setHistory] = useState<DeliveryHistory>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  async function load() {
    setLoading(true);
    try { setHistory(await api<DeliveryHistory>(`/api/cases/${detail.id}/deliveries`)); setError(''); }
    catch (failure) { setError((failure as Error).message); }
    finally { setLoading(false); }
  }
  const previous = history?.snapshots.filter(snapshot => snapshot.id !== detail.delivery_snapshot_id) ?? [];
  const count = history ? previous.length : detail.previous_delivery_count ?? 0;
  return <details className="execution-delivery-history" onToggle={event => {
    if (event.currentTarget.open && !history && !loading) void load();
  }}><summary><span>历史交付</span>{count > 0 && <span className="execution-history-count" aria-label={`${count} 个历史版本`}>{count}</span>}</summary>
    {loading && <p role="status">正在读取历史交付…</p>}
    {error && <p role="alert">{error} <button className="execution-link" disabled={loading} onClick={() => void load()}>重试读取</button></p>}
    {previous.map(snapshot => {
      const decision = history?.acceptances.find(item => item.delivery_snapshot_id === snapshot.id);
      return <details key={snapshot.id}><summary>交付版本 {snapshot.subject_version} · {decision?.verdict === 'rejected' ? '已打回' : decision?.verdict === 'accepted' ? '已验收' : '历史版本'} · {displayTime(snapshot.created_at)}</summary>
        {decision?.verdict === 'rejected' && <Copy>{'打回原因：' + decision.reason}</Copy>}
        <ExecutionMaterials detail={detail} snapshot={snapshot} artifactRows />
      </details>;
    })}
  </details>;
}
export type ExecutionSection = 'flow' | 'inputs' | 'evidence' | 'logs';
const sectionIds = { flow: 'run-progress', inputs: 'run-inputs', evidence: 'run-delivery', logs: 'run-actions' };

function focusSection(section: ExecutionSection) {
  const target = document.getElementById(sectionIds[section]);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'start', behavior: 'instant' });
}

function RunProgress({ detail, logsOpen, toggleLogs }: { detail: CaseDetail; logsOpen: boolean; toggleLogs: () => void }) {
  const result: DiagnosisResult | null = detail.result_json ? JSON.parse(detail.result_json) : null;
  const activeStep = detail.steps.find(step => step.status === 'running');
  const previousStep = useRef<string | undefined>(undefined);
  const [highlightedStep, setHighlightedStep] = useState<string>();
  useEffect(() => {
    if (!activeStep || activeStep.step_key === previousStep.current) return;
    const previous = detail.steps.find(step => step.step_key === previousStep.current);
    previousStep.current = activeStep.step_key;
    setHighlightedStep(previous && ['succeeded', 'completed'].includes(previous.status) ? activeStep.step_key : undefined);
  }, [activeStep, detail.steps]);
  const latestStep = activeStep
    ?? detail.steps.filter(step => step.codex_turn_id || ['succeeded', 'failed'].includes(step.status)).at(-1);
  const failedStep = detail.steps.filter(step => step.status === 'failed').at(-1);
  const failureReason = detail.error?.trim();
  const failed = detail.status === 'failed';
  const needsAttention = !!failureReason || failed || detail.status === 'unknown';
  const requirementIntake = detail.workflow_version_id === 'delivery-document-v1' && detail.status === 'completed';
  const title = requirementIntake ? (result?.clarificationReady ? '研发准备完成' : (result?.stage?.major ?? '需求澄清')+' · 待补充')
    : needsAttention ? '执行异常' : detail.status === 'completed' ? '本轮结论' : '当前进展';
  const step = failedStep ?? latestStep;
  const stepName = step && (runStepLabels(detail)[step.step_key] || step.step_key);
  const logLabel = logsOpen ? '收起执行日志' : '查看执行日志';
  return <section id={sectionIds.flow} tabIndex={-1} className="execution-progress-card">
    <header className="execution-detail-heading"><h3>{title}</h3>
      <button type="button" className="execution-detail-icon" aria-label={logLabel} title={logLabel}
        aria-controls={sectionIds.logs} aria-expanded={logsOpen} onClick={toggleLogs}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 8h6m-6 4h6m-6 4h4" /></svg>
      </button>
    </header>
    {requirementIntake ? <p className="live-copy">{result?.summary || failureReason}</p>
    : needsAttention ? <div className="execution-risk">
      <p>{failedStep && <><strong>失败步骤 · {stepName}</strong><br /></>}
        {failureReason && failureReason !== 'Codex turn ended: failed' ? failureReason : failed ? '未记录具体失败原因。' : '执行状态待核对。'}</p>
    </div> : detail.status === 'running' && activeStep && stepName
      ? <p key={activeStep.step_key} className="live-copy execution-current-step" data-step-handoff={highlightedStep === activeStep.step_key || undefined} aria-live="polite">
        <span className="execution-step-indicator" aria-hidden="true" />正在执行 · {stepName}
      </p>
      : <p className="live-copy">{result?.summary || statusLabels[detail.status] || detail.status}</p>}
    {requirementIntake && !result?.clarificationReady && result?.recommendation
      && <MarkdownDocument>{result.recommendation}</MarkdownDocument>}
  </section>;
}

export function runReferences(detail: CaseDetail) {
  return detail.evidence.filter(item => !isExecutionRecord(item));
}

export function RunReferences({ detail }: { detail: CaseDetail }) {
  const references = runReferences(detail);
  return references.length ? <MaterialFiles key={detail.id} caseId={detail.id} kind="evidence" items={references} fileRows /> : null;
}

export function RunInputs({ detail, inlineReferences = true }: { detail: CaseDetail; inlineReferences?: boolean }) {
  return <section id={sectionIds.inputs} tabIndex={-1} className="run-inputs">
    <section className="execution-progress-card"><h3>运行属性</h3><dl className="space-info">
      <div><dt>项目</dt><dd>{detail.project_name || '未记录'}</dd></div>
      <div><dt>数字员工</dt><dd>{detail.employee_name || '未记录'}</dd></div>
      <div><dt>工作流</dt><dd>{detail.workflow_name || detail.workflow_version_id || '未记录'}</dd></div>
      <div><dt>{detail.started_at ? '开始' : '入队'}</dt><dd>{displayTime(detail.started_at ?? detail.created_at, true)}</dd></div>
      {detail.finished_at != null && <div><dt>结束</dt><dd>{displayTime(detail.finished_at, true)}</dd></div>}
      {detail.session_id && detail.project_id && detail.problem_category && <div><dt>会话</dt><dd>
        <Link className="execution-link" to={'/spaces?' + new URLSearchParams({ project: detail.project_id, session: detail.session_id })}>
          {problemCategoryLabels[detail.problem_category]}</Link>{detail.session_resumed === 1 && ' · 已续用'}</dd></div>}
    </dl></section>
    <section className="execution-progress-card"><h3>原始输入</h3>
      {detail.signal_id && <Link className="execution-link" to={signalUrl(detail.signal_id)}>{[detail.signal.sourceId, detail.signal.sender].filter(Boolean).join(' · ') || '来源信号'}</Link>}
      <p className="live-copy run-source-text">{detail.signal.content}</p>
      {detail.route && <p className="copy muted">{[detail.route.rule_id, detail.route.reason].filter(Boolean).join(' · ')}</p>}</section>
    {inlineReferences && <section className="execution-progress-card"><h3>参考资料与技能</h3><RunReferences detail={detail} /></section>}
    <details className="run-identifiers"><summary>运行标识</summary>
    <ObjectId label="运行 ID" value={detail.run_id} />
    <ObjectId label="上下文快照 ID" value={detail.context_snapshot_id} />
    {detail.context_version != null && <p className="copy muted">上下文版本 {detail.context_version}</p>}
    </details>
  </section>;
}

export function ExecutionDetail({ detail, section, actions }: { detail: CaseDetail; section: ExecutionSection; actions?: React.ReactNode }) {
  const [inputsOpen, setInputsOpen] = useState(true);
  const runState = detail.status === 'completed' ? '本轮已完成' : statusLabels[detail.status] || detail.status;
  const workState = detail.work_status === 'awaiting_acceptance' ? '事项待验收'
    : detail.work_status === 'cancelled' ? '事项已废弃' : detail.work_status === 'completed' ? '事项已完成'
    : '事项未结';
  return <section className="panel execution-detail run-detail"><SpaceDetailsPanel title="执行资料" header={<>
    <h2 tabIndex={-1}>{detail.title}</h2><p>{runState} · {workState}</p></>}
    actions={actions} panel={<RunInputs detail={detail} />} expanded={inputsOpen} onExpandedChange={setInputsOpen} openDrawer={section === 'inputs'}>
    <ExecutionContent detail={detail} section={section} deliveryFirst={detail.work_status === 'awaiting_acceptance'} />
  </SpaceDetailsPanel></section>;
}

export function ExecutionContent({ detail, section = 'flow', history, deliveryFirst = false }: {
  detail: CaseDetail; section?: ExecutionSection; history?: React.ReactNode; deliveryFirst?: boolean;
}) {
  const [technical, setTechnical] = useState(section === 'logs');
  const result: DiagnosisResult | null = detail.result_json ? JSON.parse(detail.result_json) : null;
  const goalReport = detail.goal_execution && result?.recommendation;
  const draft = detail.workflow_version_id === 'delivery-document-v1' && detail.status === 'completed' && result?.clarificationReady
    ? result.recommendation : undefined;
  const delivery = detail.requirementDelivery;
  const recentFailure = detail.journey?.findLast(event => event.runId === delivery?.id && event.status === 'failed' && event.description);
  const resumingDelivery = delivery && ['queued', 'running'].includes(delivery.status) && recentFailure && <section className="execution-progress-card" aria-label="研发重试状态">
    <h3>{recentFailure.title} · {delivery.status === 'queued' ? '重试已排队' : '重试中'}</h3>
    <p>上次失败原因 · {recentFailure.description}</p>
  </section>;
  const deliveryFailure = delivery && ['failed', 'unknown'].includes(delivery.status) && <section className="execution-progress-card" aria-label="研发失败原因">
    <h3>{delivery.step === 'code' ? '编码' : delivery.step === 'design' ? '技术方案' : '研发验收'} · {delivery.status === 'failed' ? '失败' : '待核对'}</h3>
    <p>{delivery.error || '本轮回执未记录具体失败原因。'}</p>
    {delivery.retry && <p>自动重试 {delivery.retry.retries}/{delivery.retry.limit}{delivery.retry.manual ? ' · 可手动重试' : ' · 等待调度'}</p>}
    {delivery.retry?.manual && <RetryRequirementInterruptionButton key={delivery.id} runId={delivery.id} />}
  </section>;
  useEffect(() => {
    setTechnical(section === 'logs');
    if (section === 'flow') return;
    const frame = requestAnimationFrame(() => focusSection(section));
    return () => cancelAnimationFrame(frame);
  }, [section]);
  const resultAndDelivery = <>
    <RunProgress key={detail.run_id} detail={detail} logsOpen={technical} toggleLogs={() => {
      setTechnical(!technical);
      if (!technical) requestAnimationFrame(() => focusSection('logs'));
    }} />
    <section id={sectionIds.evidence} tabIndex={-1} className="execution-progress-card"><header className="execution-delivery-heading"><h3>交付物</h3>
      {detail.delivery_version != null && <span className="execution-delivery-version">版本 {detail.delivery_version} · {detail.acceptance?.delivery_snapshot_id === detail.delivery_snapshot_id
        ? result?.requiresHumanAcceptance === false && detail.acceptance?.decided_by === 'ai-work-os' ? '已自动结项' : '已验收'
        : detail.attention_id ? '待验收' : '已归档'}</span>}</header>
      {!!goalReport && <><h4>{detail.title} · 详细报告</h4>
        {result?.stageCheck && <details>
          <summary>{result.stageCheck.major} · {result.stageCheck.passed ? '退出条件已满足' : '退出条件未满足'}</summary>
          <dl>{Object.entries(result.gate?.quotes ?? {}).map(([key,value])=>
            <div key={key}><dt>{key}</dt><dd>{result.stageCheck?.missing.includes(key) ? '缺少有效证据' : value}</dd></div>)}</dl>
          {result.gate?.unresolved.map(issue=><p key={issue}>{issue}</p>)}
        </details>}
        <MarkdownDocument>{goalReport}</MarkdownDocument>
        {result?.cause && <><h4>核查依据</h4><p>{result.cause}</p></>}
        {result?.limitations && <><h4>核查范围与限制</h4><p>{result.limitations}</p></>}</>}
      {draft && <><h4>技术方案草稿</h4>
        {delivery?.status === 'waiting_input' ? <p className="copy muted">研发流程正在等你决定。<Link to="/now">前往此刻</Link></p>
          : <p className="copy muted">{delivery?.status === 'running' || delivery?.status === 'queued'
            ? '研发流程已接续，等待本轮结果。' : delivery?.status === 'failed'
              ? '研发接续遇到阻塞。' : delivery?.status === 'succeeded' ? '研发流程已完成。' : '草稿已生成，等待研发流程接续。'}</p>}
        <MarkdownDocument name="技术方案草稿.md">{draft}</MarkdownDocument></>}
      {detail.artifacts.length ? <MaterialFiles caseId={detail.id} kind="artifacts" items={detail.artifacts} snapshotId={detail.delivery_snapshot_id ?? undefined} fileRows />
        : null}
      {detail.acceptance?.delivery_snapshot_id === detail.delivery_snapshot_id && detail.acceptance &&
        <p className="copy muted">验收人 {detail.acceptance.decided_by} · {displayTime(detail.acceptance.decided_at, true)}</p>}
      {result?.acceptanceReason && <p className="copy muted">{result.acceptanceReason}</p>}
      {detail.attention_id && detail.work_status === 'awaiting_acceptance' && <div className="actions execution-delivery-actions"><AcceptButton work={detail} label={deliveryFirst ? '验收交付' : undefined} /><ReturnDeliveryButton work={detail} /></div>}
      <PreviousDeliveries key={detail.delivery_snapshot_id ?? detail.run_id} detail={detail} />
    </section>
  </>;
  return <div className="run-detail">
    {deliveryFailure || resumingDelivery}
    {resultAndDelivery}
      <WorkJourney key={detail.run_id} detail={detail} />
      {detail.configurationReadback && <section className="execution-progress-card">
        <h3>工作流配置回读</h3>
        <p><strong>预期交付</strong> {detail.configurationReadback.output}</p>
        <ul>{detail.configurationReadback.steps.map((step, index) => <li key={index}>{step.label}
          {step.agentVersionId && <> · {step.agent?.display_name} · <ObjectId label="Agent 版本" value={step.agentVersionId} /></>}</li>)}</ul>
        {detail.configurationTrial && <Link to={'/runs?case=' + detail.configurationTrial.id}>查看新工作流试跑与验收</Link>}
      </section>}
    <section id={sectionIds.logs} tabIndex={-1} className="run-timeline" hidden={!technical} aria-label="执行日志">
      {technical && <>{history}<RunActivity detail={detail} compact /></>}
    </section>
  </div>;
}
