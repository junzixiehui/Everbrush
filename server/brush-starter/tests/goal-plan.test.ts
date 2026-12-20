import test from 'node:test';
import assert from 'node:assert/strict';
import { assessWindows, type AchievementRule } from '../../brush-domain/goal/achievement.js';
import { compilePlan, verifiedOutput, type GoalPlan } from '../../brush-domain/goal/plan.js';

function reportPlan(): GoalPlan {
  return {
    stages: [
      { id:'collect', name:'材料收集', dependencies:[], exitCriteria:['材料来源'] },
      { id:'facts', name:'项目数据', parent:'collect', dependencies:[], exitCriteria:['数据口径'] },
      { id:'write', name:'撰稿', dependencies:['collect'], exitCriteria:['正文'] }
    ],
    intents: [
      { key:'metrics', objective:'提取项目指标', stage:'facts', dependencies:[], criteria:['年度数据'] },
      { key:'cases', objective:'整理代表案例', stage:'collect', dependencies:[], criteria:['典型案例'] },
      { key:'draft', objective:'撰写年度述职', stage:'write', dependencies:[], criteria:['成果摘要'] }
    ]
  };
}

test('年度述职按父阶段汇合，单个分支完成不放行撰稿', () => {
  const plan = compilePlan(reportPlan());
  assert.deepEqual(plan.criteria.get('metrics'), ['年度数据','数据口径','材料来源']);
  assert.deepEqual(plan.evaluate(new Set()).ready.map(row => row.key), ['metrics','cases']);
  assert.deepEqual(plan.evaluate(new Set(['metrics'])).ready.map(row => row.key), ['cases']);
  const gathered = plan.evaluate(new Set(['metrics','cases']));
  assert.deepEqual(gathered.ready.map(row => row.key), ['draft']);
  assert.equal(gathered.satisfied, false);
  assert.equal(plan.evaluate(new Set(['metrics','cases','draft'])).satisfied, true);
});

test('简单校对无需阶段，空计划不可采用', () => {
  const plan = compilePlan({ stages:[], intents:[{ key:'edit', objective:'校对标题', dependencies:[], criteria:['改动清单'] }] });
  assert.equal(plan.evaluate(new Set()).ready.length, 1);
  assert.throws(() => compilePlan({ stages:[], intents:[] }), /工作意图/);
});

test('拒绝跨层反向依赖、孤立引用和重复意图', () => {
  const plan = reportPlan();
  plan.intents[0].dependencies = ['draft'];
  assert.throws(() => compilePlan(plan), /循环/);
  plan.intents[0].dependencies = ['missing'];
  assert.throws(() => compilePlan(plan), /缺失/);
  plan.intents.push(plan.intents[0]);
  assert.throws(() => compilePlan(plan), /重复/);
});

test('缺少原文及来源不能通过', () => {
  assert.equal(verifiedOutput(['报告'], {}), false);
  assert.equal(verifiedOutput(['报告'], {proof:[], evidenceIds:[]}), false);
});

test('周期分母来自应履约窗口，左闭右开，漏期与豁免分开', () => {
  const rule: AchievementRule = { mode:'recurring', ruleKey:'daily', ongoing:false,
    windows:[{key:'first',start:0,end:10},{key:'second',start:10,end:20}] };
  const first = { ...rule.windows[0], status:'met' as const };
  assert.equal(assessWindows(rule, [first], 9).eligibleForReview, false);
  assert.equal(assessWindows(rule, [first], 10).current?.key, 'second');
  const missed = assessWindows(rule, [first], 20);
  assert.equal(missed.required, 2);
  assert.equal(missed.due[1].status, 'unknown');
  assert.equal(missed.eligibleForReview, false);
  const records = [first, { ...rule.windows[1], status:'exempt' as const }];
  assert.equal(assessWindows(rule, records, 20).required, 1);
  assert.equal(assessWindows(rule, records, 20).eligibleForReview, true);
  assert.equal(assessWindows({...rule,ongoing:true}, records, 20).eligibleForReview, false);
  assert.throws(() => assessWindows(rule, [{...first,end:11}], 20), /窗口不可移动/);
});
