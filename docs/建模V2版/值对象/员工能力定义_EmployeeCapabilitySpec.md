# 员工能力定义 EmployeeCapabilitySpec

第十环节，P2，2026-12-13 批准。值对象 Value Object。属于[数字员工](../数字员工_DigitalEmployee.md)配置修订，全部组成值相等才相等，引用集合无序。调整时随员工形成新修订。

| 字段 | 约束 |
| --- | --- |
| key、name | 员工内稳定唯一的能力键及名称，必填 |
| objective、applicableScope | 可验证业务结果及适用边界，不能默认跨项目 |
| inputSpecRef、deliverableSpecRef | 固定输入及交付规格，缺少必要输入时指出缺口 |
| requiredBindingRefs | 实际依赖的工作流、专业 Agent 或技能，缺失、失效或禁用不能声明就绪 |
| policyRefs、evaluationSpecRefs | 适用策略和检查标准，引用不能扩大授权 |
| evalCaseRefs | 可空的评测案例版本集合，无案例不能声称已通过场景测试 |

例如员工体检分别检查配置、依赖、运行证据和交付验收。V1 绑定只能提供依赖线索。触发器、执行记录和评估各自保存，能力定义不维护运行状态。
