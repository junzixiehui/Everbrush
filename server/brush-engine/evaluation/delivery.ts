export const machineCriteria = ['仅修改授权文件', '指定测试通过'];

export function evaluateDelivery(criteria: string[], tasks: readonly { verified: boolean; auto: boolean }[]) {
  const verified = tasks.length === 1 && tasks[0].verified;
  const checks = criteria.map(criterion => ({
    criterion,
    verdict: verified && machineCriteria.includes(criterion) ? 'passed' : 'human',
  }));
  const auto = verified && tasks[0].auto && checks.length > 0 &&
    machineCriteria.every(criterion => criteria.includes(criterion)) &&
    checks.every(check => check.verdict === 'passed');
  return { checks, auto };
}
