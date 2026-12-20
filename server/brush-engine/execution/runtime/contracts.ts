import { assertSignal, record, text } from '../../signal/ingress/validation.js';
import { hasValidDependencies } from '../../../brush-domain/execution/service/dependencies.js';

export const planSchema = { type: 'object', additionalProperties: false, required: ['summary','tasks'], properties: {
  summary: { type: 'string' }, tasks: { type: 'array', items: { type: 'object', additionalProperties: false,
    required: ['key','title','instruction','dependsOn','effect','outputRequirement'], properties: { key: { type: 'string' }, title: { type: 'string' },
      instruction: { type: 'string' }, dependsOn: { type: 'array', items: { type: 'string' } },
      effect: { type: 'string', enum: ['analysis','write','external'] }, outputRequirement: { type: 'string' } } } },
} };
export function validatePlan(value: unknown) {
  const input = record(value);
  assertSignal(Array.isArray(input.tasks) && input.tasks.length > 0 && input.tasks.length <= 12, 'INVALID_PLAN', '计划须有1至12个任务。');
  const tasks = input.tasks.map(value => {
    const task = record(value), key = text(task.key, '任务key', 64);
    assertSignal(/^[a-zA-Z0-9_-]+$/.test(key), 'INVALID_TASK_KEY', '任务key只能使用字母数字及连字符。');
    assertSignal(['analysis','write','external'].includes(String(task.effect)), 'INVALID_EFFECT', '任务必须声明实际效果类型。');
    assertSignal(Array.isArray(task.dependsOn) && task.dependsOn.length <= 12, 'INVALID_DEPENDENCY', '任务依赖无效。');
    return { key, title: text(task.title, '任务标题', 160), instruction: text(task.instruction, '任务指令', 8000),
      dependsOn: task.dependsOn.map(item => text(item, '依赖key', 64)), effect: String(task.effect), outputRequirement: text(task.outputRequirement, '输出要求', 2000) };
  });
  const keys = new Set(tasks.map(task => task.key));
  assertSignal(keys.size === tasks.length, 'DUPLICATE_TASK', '任务key不能重复。');
  assertSignal(hasValidDependencies(tasks), 'CYCLIC_PLAN', '任务依赖存在环或指向不存在的任务。');
  return { summary: text(input.summary, '计划依据', 4000), tasks };
}
