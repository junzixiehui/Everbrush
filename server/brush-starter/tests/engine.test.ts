import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlan } from '../../brush-engine/execution/runtime/contracts.js';
import { evaluateDelivery, machineCriteria } from '../../brush-engine/evaluation/delivery.js';
import { validateAssessment } from '../../brush-engine/signal/processing/contracts.js';
import { compilePlan } from '../../brush-domain/goal/plan.js';

test('要求新建工作时需要明确验收条件', () => {
  const request = { outcome: 'create', title: '检查安装流程', reason: '核对文档' };
  assert.throws(() => validateAssessment(request), /完成标准/);
  const completionCriteria = ['示例能启动'];
  assert.deepEqual(validateAssessment({ ...request, completionCriteria }).completionCriteria, completionCriteria);
});

test('公开版计划支持文档来源，拒绝未登记的来源', () => {
  const intent = { key: 'review', objective: '校对指南', dependencies: [], criteria: ['链接可用'] };
  const plan = compilePlan({ stages: [], intents: [{ ...intent, contextSource: 'document' }] });
  assert.equal(plan.evaluate(new Set()).ready.length, 1);
  const invalid = JSON.parse('{"contextSource":"unregistered"}');
  assert.throws(() => compilePlan({ stages: [], intents: [{ ...intent, ...invalid }] }), /核对/);
});

test('任务依赖必须能够完成', () => {
  const task = { key: 'read', title: '检查说明', instruction: '检查链接', effect: 'analysis', outputRequirement: '链接清单' };
  const check = (dependsOn: string[]) => validatePlan({ summary: '审阅文档', tasks: [{ ...task, dependsOn }] });
  assert.equal(check([]).tasks.length, 1);
  assert.throws(() => check(['read']), /依赖/);
  assert.throws(() => check(['missing']), /依赖/);
});

test('未验证、未授权或额外要求人工判断时不得自动验收', () => {
  const task = { verified: true, auto: true };
  assert.equal(evaluateDelivery(machineCriteria, [task]).auto, true);
  assert.equal(evaluateDelivery(machineCriteria, [{ ...task, verified: false }]).auto, false);
  assert.equal(evaluateDelivery(machineCriteria, [{ ...task, auto: false }]).auto, false);
  assert.equal(evaluateDelivery([...machineCriteria, '读者能独立上手'], [task]).auto, false);
});
