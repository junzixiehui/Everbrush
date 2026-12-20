import { compilePlan, type GoalPlan } from '../server/brush-domain/goal/plan.js';

const release: GoalPlan = {
  stages: [
    { id: 'prepare', name: '发布准备', dependencies: [], exitCriteria: ['记录检查结果'] },
    { id: 'review', name: '发布评审', dependencies: ['prepare'], exitCriteria: ['记录评审结论'] },
  ],
  intents: [
    { key: 'tests', objective: '验证安装和测试', stage: 'prepare', dependencies: [], criteria: ['干净环境中测试通过'] },
    { key: 'docs', objective: '复核使用文档', stage: 'prepare', dependencies: [], criteria: ['按快速开始可运行示例'] },
    { key: 'review', objective: '评审发布准备情况', stage: 'review', dependencies: [], criteria: ['核对两项检查记录'] },
  ],
};

const plan = compilePlan(release);
const accepted = new Set<string>();
for (const key of process.argv.slice(2)) {
  if (!plan.evaluate(accepted).ready.some(item => item.key === key)) {
    console.error(`无法验收 ${key}。请检查名称、重复输入和前置条件。`);
    process.exitCode = 1;
    break;
  }
  accepted.add(key);
}
if (!process.exitCode) {
  const result = plan.evaluate(accepted);
  console.log('本次示例已验收：' + ([...accepted].join('、') || '无'));
  for (const item of result.ready) {
    console.log(`下一步 [${item.key}] ${item.objective}（${plan.criteria.get(item.key)?.join('，')}）`);
  }
  if (result.satisfied) console.log('示例计划已完成。未执行实际发布。');
}
