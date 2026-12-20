const capability = [
  ['员工必要性','对照职责与实际分派，给出保留、调整或合并依据'],
  ['配置完整性','核对角色、绑定、策略及验收规格，逐项列出缺口'],
  ['运行可用性','核对实际模型与权限，隔离执行代表性任务并回读交付'],
  ['技能发现','从重复工作提取输入输出和可复现操作'],
  ['技能评测','比较成功、失败和边界样本，保留试验结果','skillevaluator'],
  ['技能升级','用原失败和相邻成功样本对比新旧版本及恢复路径','skillevaluator'],
  ['技能治理','核对路径、版本、调用和重复绑定'],
  ['流程诊断','从失败、退回及人工介入定位责任节点'],
  ['流程优化','提出候选步骤、前置条件和恢复规则并回放'],
  ['流程覆盖','逐阶段检查正常、异常与人工接管分支'],
  ['流程评估','按版本比较耗时、失败及人工介入'],
  ['经验提取','从纠正和验收中提取来源、条件、反例'],
  ['知识检查','复核冲突、失效引用和实际采用版本'],
  ['经验转化','选择知识、记忆、技能或策略并核对实际使用'],
  ['自动化发现','评估重复操作的收益和风险'],
  ['自动化检查','对照触发、运行和业务回读定位漏执行与重复'],
  ['效率分析','按同类任务计算耗时、返工和闭环情况'],
  ['效果验证','按基线、窗口及最低样本检查改善、退化与复发'],
];
const product = [
  ['问题发现','定位反馈对应任务、入口和版本','product-definition'],
  ['需求提炼','定义场景、价值、非目标和验收条件','product-definition'],
  ['优先级规划','比较影响、成本及依赖，说明排序依据','product-builder'],
  ['体验检查','从真实入口复现路径、异常和可访问性问题','product-review'],
  ['页面设计','推演正常与恢复路径，确认关键交互','product-design'],
  ['交互回归','浏览器验证窄屏、键盘、恢复和原任务','feature-delivery'],
  ['模型检查','按实际任务推演对象关系、授权与状态','domain-modeling'],
  ['模型调整','确认契约、影响与迁移后回放场景','domain-modeling'],
  ['架构核对','比对数据、接口和运行时权威状态','system-design'],
  ['功能研发','按确认方案完成实现及真实验收','feature-delivery'],
  ['故障诊断','以日志和版本重现故障，区分假设和结论','product-review'],
  ['故障恢复','隔离修复后验证原执行恢复及去重','feature-delivery'],
  ['回归建设','将可复现缺陷转为测试并检验修复前后','product-review'],
  ['版本验证','比对构建、迁移、服务和实际入口','product-review'],
  ['成效追踪','比较操作效率、错误、任务成功和恢复成本','product-evolution'],
];

export function specifications(productRole: boolean, ref: (name: string) => string) {
  return (productRole ? product : capability).map(([name, objective, skill], index) => ({
    key: (productRole ? 'P' : 'C') + String(index + 1).padStart(2,'0'), name, objective,
    applicableScope: ref('范围'), inputSpecRef: ref('输入'), deliverableSpecRef: ref('交付'),
    requiredBindingRefs: [skill ?? 'product-evolution'], policyRefs: [ref('授权')],
    evaluationSpecRefs: [ref('验收')], evalCaseRefs: [],
  }));
}
