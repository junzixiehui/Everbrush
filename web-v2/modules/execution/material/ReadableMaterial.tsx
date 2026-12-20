import type { ReactNode } from 'react';
import { displayTime } from '../../../shared/utils/displayTime';

type Fields = Record<string, unknown>;
type StructuredContent = { value: Fields | unknown[]; introduction?: string };
const fieldLabels: Record<string, string> = {
  plan: '推进计划', observation: '观察记录', checkpoints: '里程碑', dependencies: '依赖关系', issues: '风险与问题',
  actions: '协调行动', report: '分析报告', title: '名称', owner: '负责人', state: '满足情况', status: '状态',
  goalStatus: '目标状态', goalVersion: '目标版本', goalDeadline: '目标截止时间', executionStatus: '执行状态',
  objectStatus: '事项状态', executionError: '执行错误', reason: '依据', requirement: '要求', recommendation: '建议',
  required_by: '要求完成时间', promised_at: '承诺完成时间', created_at: '记录时间', resolved_at: '解除时间',
  next_check_at: '下次核对时间', source_ref: '来源依据', version: '版本', answer: '处理说明',
  condition: '依赖条件', satisfied: '是否满足', evidenceVersion: '证据版本', predecessor: '前置里程碑', successor: '后续里程碑',
  summary: '摘要', content: '内容', input: '输入', output: '输出', result: '结果', error: '错误', message: '消息',
  item: '事件内容', turn: '执行轮次', type: '类型', command: '命令', arguments: '参数', cwd: '工作目录',
  aggregatedOutput: '工具输出', exitCode: '退出码', tool: '工具', query: '查询', text: '正文',
};
const stateLabels: Record<string, string> = { active: '进行中', pending: '待处理', resolved: '已解除',
  review: '待核验', satisfied: '已满足', unmet: '未满足', completed: '已完成', succeeded: '已完成',
  failed: '失败', awaiting_acceptance: '待验收', following: '跟进中', cancelled: '已取消' };
const timestampFields = new Set(['required_by', 'promised_at', 'created_at', 'resolved_at', 'next_check_at', 'goalDeadline']);
const previewLimit = 20;

function isRecord(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function readStructuredContent(content: string, allowIntroduction: boolean): StructuredContent | undefined {
  const text = content.trim();
  const start = allowIntroduction && !/^[\[{]/.test(text) ? text.search(/\n\s*[\[{]/) : -1;
  const valueText = start < 0 ? text : text.slice(start).trim();
  if (!/^[\[{]/.test(valueText)) return;
  try {
    const value: unknown = JSON.parse(valueText);
    if (isRecord(value) || Array.isArray(value)) return { value, introduction: start < 0 ? undefined : text.slice(0, start).trim() };
  } catch {
    return undefined;
  }
}

function label(key: string) {
  return Object.hasOwn(fieldLabels, key) ? fieldLabels[key] : key.replace(/_/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2');
}

function fieldValue(value: unknown, field: string): ReactNode {
  if (value == null || value === '') return '未记录';
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'number' && timestampFields.has(field) && Math.abs(value) <= 8.64e15) return displayTime(value, true);
  if (typeof value === 'string' && /^(?:state|status|.*Status)$/.test(field) && Object.hasOwn(stateLabels, value)) return stateLabels[value];
  return String(value);
}

function FieldsView({ fields, depth }: { fields: Fields; depth: number }) {
  const entries = Object.entries(fields);
  const technical = entries.filter(([key]) => key === 'id' || /(?:Id|_id|_hash)$/.test(key));
  const business = entries.filter(([key]) => !technical.some(([technicalKey]) => technicalKey === key));
  if (!entries.length) return null;
  return <><dl className="readable-fields">{business.slice(0, previewLimit).map(([key, value]) => <div key={key}>
    <dt>{label(key)}</dt><dd><StructuredValue value={value} field={key} depth={depth + 1} /></dd>
  </div>)}</dl>
    {technical.length > 0 && <details><summary>技术标识</summary><dl className="readable-fields">{technical.slice(0, previewLimit).map(([key, value]) => <div key={key}>
      <dt>{label(key)}</dt><dd>{fieldValue(value, key)}</dd></div>)}</dl></details>}
    {business.length > previewLimit && <p className="copy muted">其余字段可在原文查看。</p>}
  </>;
}

function StructuredValue({ value, field, depth }: { value: unknown; field: string; depth: number }) {
  if (depth > 8) return <span className="muted">更深层内容可在原文查看。</span>;
  if (isRecord(value)) return <FieldsView fields={value} depth={depth} />;
  if (!Array.isArray(value)) return <span className="live-copy">{fieldValue(value, field)}</span>;
  if (!value.length) return <span className="muted">无</span>;
  return <ol className="readable-records">{value.slice(0, previewLimit).map((entry, index) => <li key={index}>
    {isRecord(entry) ? <details><summary>{typeof entry.title === 'string' ? entry.title : typeof entry.name === 'string' ? entry.name : `第 ${index + 1} 项`}
      {entry.state != null || entry.status != null ? <> · {fieldValue(entry.state ?? entry.status, 'status')}</> : null}</summary>
      <FieldsView fields={entry} depth={depth + 1} /></details> : <StructuredValue value={entry} field={field} depth={depth + 1} />}
  </li>)}{value.length > previewLimit && <li className="muted">其余 {value.length - previewLimit} 项可在原文查看。</li>}</ol>;
}

function CheckpointSnapshot({ data }: { data: Fields }) {
  const observation = (data.observation as Fields).content as Fields;
  const plan = data.plan as Fields;
  const checkpoints = Array.isArray(observation.checkpoints) ? observation.checkpoints.filter(isRecord) : [];
  const names = new Map(checkpoints.map(item => [item.id, item.title]));
  const dependencies = Array.isArray(observation.dependencies) ? observation.dependencies.filter(isRecord).map(item => ({
    title: `${names.get(item.predecessor_id) ?? '前置里程碑'} → ${names.get(item.successor_id) ?? '后续里程碑'}`,
    condition: item.condition, satisfied: item.satisfied,
  })) : [];
  return <><h3>{typeof plan.title === 'string' ? plan.title : '推进概况'}</h3>
    <FieldsView fields={{ goalStatus: observation.goalStatus, goalVersion: observation.goalVersion,
      ...(observation.goalDeadline != null ? { goalDeadline: observation.goalDeadline } : {}) }} depth={0} />
    {[['checkpoints', checkpoints], ['dependencies', dependencies], ['issues', observation.issues], ['actions', observation.actions]].map(([key, value]) =>
      typeof key === 'string' && Array.isArray(value) && <section className="readable-business-group" key={key}>
        <h3>{label(key)} <small>{value.length}</small></h3><StructuredValue value={value} field={key} depth={0} /></section>)}
  </>;
}

export function ReadableMaterial({ data, original }: { data: StructuredContent; original: string }) {
  const { value, introduction } = data;
  const hasCheckpoints = isRecord(value) && isRecord(value.plan) && isRecord(value.observation) && isRecord(value.observation.content)
    && Array.isArray(value.observation.content.checkpoints);
  return <div className="readable-material material-preview-body">
    {introduction && <section className="readable-business-group"><h3>执行说明</h3><p className="live-copy">{introduction}</p></section>}
    {hasCheckpoints ? <CheckpointSnapshot data={value} /> : <StructuredValue value={value} field="" depth={0} />}
    <details className="readable-original"><summary>查看原文</summary><pre className="live-copy">{original}</pre></details>
  </div>;
}
