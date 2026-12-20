# EverBrush 业务建模 V2

想了解一次工作如何完成，可以顺着这条路径阅读。

[信号](信号.md) → [研判记录](研判记录.md) → [事项](事项.md) → [工作承接](工作承接_Assignment.md) → [计划](计划_Plan.md) → [任务运行](任务运行_TaskRun.md) → [评估记录](评估记录_Evaluation.md) → [交付记录](交付记录_Delivery.md)

[业务模型概览](../业务模型.md) · [执行端架构图预览](../执行端架构图.png) · [交互式概念关系图](概念关系图_ER.html) · [返回项目首页](../../README.md)

本目录包含 55 篇主题文档和 46 篇值对象文档。它们描述设计目标与约束，具体功能以当前版本为准。旧版映射和历史资料只保留说明。查看交互图时，请下载项目并用浏览器打开 HTML，保留同目录文件以便跳转。

关系图是设计快照，收录 97 个模型。另见[项目推进契约](项目推进契约.md)、[员工能力定义](值对象/员工能力定义_EmployeeCapabilitySpec.md)、[效果验证规格](值对象/效果验证规格_EffectVerificationSpec.md)、[进化问题](进化问题_EvolutionIssue.md)。

## 按工作过程阅读

### 信号与准入

一条消息如何成为可处理的事项？

[信号源](信号源.md) · [订阅](订阅.md) · [信号](信号.md) · [信号投递记录](信号投递记录_SignalDelivery.md) · [事件上下文](事件上下文.md) · [研判记录](研判记录.md) · [决策](决策.md) · [决策落实记录](决策落实记录_DecisionApplication.md) · [事项](事项.md)

### 项目、目标与需求

项目里谁对结果负责，怎样判断目标达成？

[工作空间](工作空间_Workspace.md) · [项目](项目.md) · [项目推进契约](项目推进契约.md) · [工作目标](工作目标.md) · [目标承接](目标承接_GoalAssignment.md) · [目标履约实例](目标履约实例_GoalOccurrence.md) · [目标推进计划](目标推进计划_GoalPlan.md) · [推进计划模板](推进计划模板_GoalPlanTemplate.md) · [推进阶段](推进阶段_PlanStage.md) · [需求](需求_Requirement.md)

### 授权与协作

员工可以做什么，什么时候需要人接手？

[数字员工](数字员工_DigitalEmployee.md) · [工作承接](工作承接_Assignment.md) · [工作授权](工作授权.md) · [策略](策略.md) · [人工处理请求](人工处理请求.md) · [等待条件](等待条件_WaitCondition.md) · [通知](通知_Notification.md)

### 计划与执行

工作如何拆解，失败时从哪里重试？

[计划](计划_Plan.md) · [任务](任务_Task.md) · [执行运行](执行运行_ExecutionRun.md) · [任务运行](任务运行_TaskRun.md) · [执行尝试](执行尝试_ExecutionAttempt.md) · [执行事件](执行事件_ExecutionEvent.md) · [执行会话](执行会话_Session.md) · [交互轮次](交互轮次_Turn.md) · [工具调用](工具调用_ToolCall.md) · [操作落实记录](操作落实记录_OperationExecution.md) · [偏差](偏差_Deviation.md)

### 能力与自动化

如何复用一项能力或定期运行工作？

[Agent定义](Agent定义_AgentDefinition.md) · [工作流定义](工作流定义_WorkflowDefinition.md) · [工具定义](工具定义_ToolDefinition.md) · [技能](技能_Skill.md) · [能力发布记录](能力发布记录_Release.md) · [自动化](自动化_Automation.md) · [自动化触发器](自动化触发器_AutomationTrigger.md) · [自动化运行](自动化运行_AutomationRun.md)

### 交付与改进

如何验证交付、记录问题并改进？

[产物](产物_Artifact.md) · [评估记录](评估记录_Evaluation.md) · [交付记录](交付记录_Delivery.md) · [复盘记录](复盘记录_Reflection.md) · [改进建议](改进建议_ImprovementProposal.md) · [进化问题](进化问题_EvolutionIssue.md) · [评测案例](评测案例_EvalCase.md) · [评测运行](评测运行_EvalRun.md) · [知识](知识_Knowledge.md) · [记忆](记忆_Memory.md)

## 值对象

值对象用来描述范围、条件、输入或结果，通常随所属对象一起保存。

### 协作与授权

[候选工作](值对象/候选工作_WorkCandidate.md) · [工作意图](值对象/工作意图_WorkIntent.md) · [工作完成记录](值对象/工作完成记录_WorkCompletionRecord.md) · [员工能力定义](值对象/员工能力定义_EmployeeCapabilitySpec.md) · [人工受理结果](值对象/人工受理结果_HumanAcceptanceResult.md) · [人工回应](值对象/人工回应_HumanResponse.md) · [回应规格](值对象/回应规格_ResponseSpec.md) · [干预记录](值对象/干预记录_Intervention.md) · [取消记录](值对象/取消记录_CancellationRecord.md) · [授权依据](值对象/授权依据_AuthorityBasis.md) · [范围](值对象/范围_Scope.md) · [约束](值对象/约束_Constraint.md) · [资源引用](值对象/资源引用_ResourceRef.md)

### 执行与控制

[会话策略](值对象/会话策略_SessionPolicy.md) · [执行上下文](值对象/执行上下文_ExecutionContext.md) · [执行入参](值对象/执行入参_ExecutionRequest.md) · [执行汇报](值对象/执行汇报_Report.md) · [执行结果](值对象/执行结果_ExecutionResult.md) · [输入规格](值对象/输入规格_InputSpec.md) · [输出规格](值对象/输出规格_OutputSpec.md) · [运行结果](值对象/运行结果_RunResult.md) · [节点结果](值对象/节点结果_TaskResult.md) · [操作规格](值对象/操作规格_ActionSpec.md) · [操作回执](值对象/操作回执_OperationReceipt.md) · [检查点](值对象/检查点_Checkpoint.md) · [监督规则](值对象/监督规则_SupervisionPolicy.md)

### 目标与自动化

[推进策略](值对象/推进策略_AdvancementPolicy.md) · [达成规则](值对象/达成规则_AchievementRule.md) · [目标达成记录](值对象/目标达成记录_GoalAchievementRecord.md) · [自动化交付策略](值对象/自动化交付策略_AutomationDeliveryPolicy.md) · [自动化动作](值对象/自动化动作_AutomationAction.md) · [自动化条件](值对象/自动化条件_AutomationCondition.md) · [自动化结果](值对象/自动化结果_AutomationResult.md) · [自动化触发配置](值对象/自动化触发配置_AutomationTriggerConfig.md) · [自动化运行策略](值对象/自动化运行策略_AutomationRunPolicy.md)

### 证据与验收

[证据](值对象/证据_Evidence.md) · [证据要求](值对象/证据要求_EvidenceSpec.md) · [质量门禁](值对象/质量门禁_QualityGate.md) · [门禁判断](值对象/门禁判断_GateDecision.md) · [验证规格](值对象/验证规格_EvaluationSpec.md) · [效果验证规格](值对象/效果验证规格_EffectVerificationSpec.md) · [交付规格](值对象/交付规格_DeliverableSpec.md) · [交付快照](值对象/交付快照_DeliverySnapshot.md) · [需求验收记录](值对象/需求验收记录_RequirementAcceptanceRecord.md) · [需求关闭依据](值对象/需求关闭依据_RequirementClosureRecord.md) · [经验条目](值对象/经验条目_Lesson.md)
