# 效果验证规格 EffectVerificationSpec

第十环节，P2，2026-12-13 批准。值对象 Value Object，供进化问题解决条件、建议验证计划和发布观测共同引用。全部值相等才相等，变更另建快照，旧评估不重算。

| 字段 | 约束 |
| --- | --- |
| baselineRef、metricDefinitions | 固定可比基线、适用样本、指标分母与口径 |
| observationWindow、minimumSamples | 有限观察窗口、正整数最低有效样本数 |
| successCriteria、regressionCriteria | 必填的成功条件和不可退化条件，退化优先处置 |
| recurrenceRule、recoveryPolicyRef | 同类问题识别及受授权约束的恢复策略 |

例如比较相同类型协议改动前后由契约遗漏引发的返工，同时验证独立任务未被误拦。窗口未结束、样本不足或证据不可比均不得判定改善。结果由 Evaluation 保存。V1 的已采用记录只能证明处置，不能推定成效。
