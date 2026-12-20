export function resultObject(value?: string): Record<string, unknown> {
  try { const parsed = JSON.parse(value || '{}'); return parsed && typeof parsed === 'object' ? parsed : {}; }
  catch { return {}; }
}

export function compactText(value: unknown, limit = 110) {
  const text = String(value || '').replace(/[#*`]/g, '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}

export function issueTitle(issue: {title: string; displayName?: string}) {
  const text = (issue.displayName || issue.title).replace(/^(?:能力|产品)进化员工[：:]\s*/, '');
  return compactText(text.split(/[。\n]/)[0], 48);
}

export function executionLabel(work: {executionStatus?: string; result?: string; phase?: string}) {
  const result = resultObject(work.result);
  if (work.phase === 'verify' && result.verification === 'insufficient') return '证据不足 · 待补证';
  if (work.phase === 'verify' && result.verification === 'fail') return '复验未通过';
  if (work.phase === 'verify' && result.verification === 'pass') return '复验通过';
  return ({queued:'排队中',running:'执行中',completed:'执行完成',failed:'执行失败',cancelled:'已取消'}[work.executionStatus || ''] || '尚未执行');
}

