# 操作落实记录 OperationExecution

状态：模型设计稿 · 2026-12-06。**实现映射待核验**。

## 1. 概念与职责

| 项目 | 定义 |
| --- | --- |
| 中文名称 | 操作落实记录 |
| 英文名称 | OperationExecution |
| 所属环节 | 准入、派发、控制、外部操作与交付 |
| 模型分类 | **实体 Entity** |
| 建议建设优先级 | **P0** · 基础闭环必须；建议，待对齐 |
| 优先级依据与条件 | 管理同一逻辑操作的派发、查询、批准占用及恢复。 |
| 定义 | 对一份确定操作意图的逻辑落实过程，统一追踪受理、实际调用、部分效果、未知及恢复。 |
| 身份或相等依据 | id 保持同一落实身份；operationKey 在业务作用域内稳定定位同一意图，技术重试不另造意图。 |
| 职责边界 | 不取代 DecisionApplication、Delivery 等业务过程；本实体记录单项操作落实。ExecutionAttempt 仍归 TaskRun，操作不强制先有 TaskRun。 |

## 2. 作用场景

以下为设计示例。

| 场景 | 输入 | 作用与可观察结果 |
| --- | --- | --- |
| 工作创建 | DecisionApplication 的操作规格 | 保留已创建对象，重试不再创建 |
| 控制运行 | Intervention 固定意图 | 核验实际停止与未知副作用 |
| 通知超时 | 发送请求与查询线索 | 保存实际发送受理和恢复 |

不适用：纯粹的建议、未获受理资格的文本不自动成为操作许可。

## 3. 字段

时间保存 UTC，显示按用户时区转换。引用固定实际版本，未知与不存在分别表达。

| 字段标识 | 中文名称 | 业务含义 | 类型及模型性质 | 必填性 | 取值或格式约束 | 来源与变更规则 |
| --- | --- | --- | --- | --- | --- | --- |
| `id` | 落实标识 | 定位单项逻辑操作 | 标识，基础类型 | 必填 | 实例内唯一 | 固定 |
| `ownerRef` | 业务责任 | 定位负责落实的原业务对象 | 带类型实体引用 | 必填 | DecisionApplication、Delivery、Notification、SignalDelivery、ExecutionAttempt、AutomationRun 或控制目标运行等已登记对象 | 固定 |
| `intentRef` | 原始意图 | 定位真实请求或控制意图 | 不可变来源引用，值对象 | 必填 | 如 Intervention 来源请求或业务派发键 | 固定 |
| `operationKey` | 业务操作键 | 跨重试定位同一意图 | 字符串，基础类型 | 必填 | 业务命名空间内唯一；同键参数与作用目标一致 | 固定 |
| `actionSpecRef` | 操作规格 | 固定动作及参数目标 | ActionSpec 值引用 | 必填 | 完整可回读 | 固定 |
| `authorityRef` | 授权依据 | 固定本次受理资格 | AuthorityBasis 值引用 | 必填 | 每次实际动作重核，后续核验进入历史 | 首次固定，后续依据留处理历史 |
| `approvalUses` | 批准额度使用 | 追踪本操作占用的批准次数 | 内嵌使用记录值集合 | 必填，可为空 | 需要批准的操作必须记录，同批准结果与 operationKey 唯一 | 原业务以真实处理事实更新并留全部历史 |
| `approvalUses[].attentionId` | 批准请求 | 定位批准条款来源 | Attention 实体引用 | 条件必填 | 元素存在时必填，与批准结果对应 | 固定 |
| `approvalUses[].acceptanceResultRef` | 有效批准结果 | 固定实际被业务接受的批准 | HumanAcceptanceResult 值引用 | 条件必填 | 元素存在时必填，结果必须为合法批准 | 固定 |
| `approvalUses[].operationKey` | 使用意图 | 识别该次额度对应的操作 | 字符串，基础类型 | 条件必填 | 元素存在时必填，等于本操作 operationKey | 固定 |
| `approvalUses[].state` | 额度状态 | 表达批准额度是否仍占用或已消耗 | 枚举，基础类型 | 条件必填 | reserved 已预占；consumed 已产生批准内效果并消耗；released 已证实无效果而释放；unknown 效果不明仍占用 | 以回执核验维护，旧值留史 |
| `approvalUses[].basisRef` | 使用依据 | 证明预占、消耗或释放的实际事实 | 不可变处理或回执引用，值对象 | 条件必填 | 元素存在时必填；released 必须证明无效果 | 变化保留新值 |
| `status` | 落实状态 | 表达实际处理进程 | 枚举，基础类型 | 必填 | pending 待处理；applying 处理中；succeeded 全部要求已核实；failed 已核实本次失败且效果已收束；unknown 效果不明；blocked 条件阻止；cancelled 已核实合法终止 | 真实回执维护 |
| `revision` | 状态修订 | 防止迟到覆盖 | 正整数，基础类型 | 必填 | 单调递增 | 有效更新递增 |
| `processingRefs` | 真实处理历史 | 保存每次尝试、核验、查询与控制收束 | 不可变结构化处理记录引用集合 | 必填 | 每项固定实际请求键、处理主体、权限依据、实际参数及调用句柄；未调用也如实记录 | 只追加 |
| `processingRefs[].localKey` | 处理事实键 | 唯一定位本操作内一条处理事实 | 字符串，局部标识 | 条件必填 | 元素存在时必填，操作内唯一；重复来源事实复用该键 | 事实登记时固定 |
| `processingRefs[].kind` | 处理事实类型 | 区分接纳、派发、查询、返回及终止核验 | 枚举，基础类型 | 条件必填 | 元素存在时必填：accepted 已接纳；dispatch_started 已准备外部调用；dispatch_ack 已获受理；inspect 发起或取得查询；response 实际返回；stop_requested 请求停止；settled 核验收束；rejected 拒绝处理 | 按实际事实固定，不是可变状态 |
| `processingRefs[].requestKey` | 本次调用键 | 关联一次实际技术请求及重投 | 字符串，基础类型 | 条件必填 | 元素存在时必填，同一技术请求的开始、回执及查询可共用；新技术尝试新键但 operationKey 不变 | 调用前确定并固定 |
| `processingRefs[].actionSpecRef` | 当次动作规格 | 固定实际动作、目标与参数 | ActionSpec 值引用 | 条件必填 | 元素存在时必填；派发不得越出原意图，查询和停止明确各自动作且不扩大业务效果 | 处理前固定 |
| `processingRefs[].executionRequestRef` | 执行器入参 | 固定实际发送给执行器的完整请求 | ExecutionRequest 值引用 | 可空 | 采用执行器统一契约时必填；直接确定性操作可空但 actionSpecRef 完整保存实际参数 | 处理前固定 |
| `processingRefs[].actorRef` | 实际处理主体 | 记录谁执行接纳、派发或核对 | 主体实体引用 | 条件必填 | 元素存在时必填，真实可识别 | 固定 |
| `processingRefs[].authorityRef` | 当次资格核验 | 固定该次处理采用的有效权限依据 | AuthorityBasis 值引用 | 条件必填 | 元素存在时必填，实际动作前重核范围、失效及批准额度 | 当次核验固定 |
| `processingRefs[].providerHandleRef` | 原调用句柄 | 定位实际 Provider 或外部请求 | 不可变命名空间及调用键引用，值对象 | 可空 | 外部已返回时保存真实值；响应丢失时用 requestKey 查询，不伪造句柄 | 该事实形成时固定，后获句柄另记事实 |
| `processingRefs[].sourceRef` | 原始事实来源 | 定位真实请求、响应或检查材料 | 不可变来源引用，值对象 | 条件必填 | 元素存在时必填，包含实际来源身份及固定内容 | 固定 |
| `processingRefs[].occurredAt` | 事实时间 | 记录可信来源所证明发生时间 | 时间，基础类型 | 可空 | 来源未知时为空，不用登记时间伪造发生时间 | 固定 |
| `processingRefs[].recordedAt` | 登记时间 | 系统首次保存该事实时刻 | 时间，基础类型 | 条件必填 | 元素存在时必填，重复投递不刷新 | 固定 |
| `receiptRefs` | 实际回执 | 保留已查证效果与查询快照 | OperationReceipt 值引用集合 | 必填，可为空 | 包括部分效果和未知，不能等全部成功才记录 | 只追加 |
| `statusReason` | 状态原因 | 解释失败、阻止、未知与终止 | 字符串，基础类型 | 条件必填 | failed、blocked、unknown、cancelled 必填 | 变化留史 |
| `createdAt` | 登记时间 | 首次形成逻辑过程 | 时间，基础类型 | 必填 | 实际时刻 | 固定 |
| `startedAt` | 首次处理 | 实际开始操作的时间 | 时间，基础类型 | 可空 | 未调用不可伪造 | 首次核实固定 |
| `settledAt` | 最近收束时间 | 已核实成功、失败或取消时间 | 时间，基础类型 | 条件必填 | succeeded、failed、cancelled 必填；unknown 为空；恢复新处理时原时间留历史 | 按真实核验更新 |

processingRefs 每个引用解析到上表完整的不可变处理事实值，以 operationId 和 localKey 定位，按全部字段比较。调用开始先持久化 dispatch_started，真实响应或查询生成新的事实；不改写原事实来补句柄。OperationReceipt.processingRef 引用实际产生该回执的处理事实，receiptRefs 保存全部回执，避免在处理值内维护另一份可变结果。控制 target 的暂停、恢复、取消事实可经 ExecutionEvent(type=control.accepted/control.applied/control.failed/control.unknown) 引用本操作及处理键，但权威运行状态仍由目标运行维护，不复制第二套状态。

## 4. 关系

| 关联概念 | 关系含义 | 基数与可选性 | 所属或维护责任 | 建立、变更与解除条件 |
| --- | --- | --- | --- | --- |
| DecisionApplication／Delivery／Notification／控制运行 | 关联：提供原业务责任 | 每操作 1 主责任，业务过程 0..N 操作 | 原业务方 | 不强制节点运行存在 |
| [ToolCall](工具调用_ToolCall.md) | 调用关联：具体技术调用 | 一操作可有多次合法调用 | 操作及工具方 | 重试仍保留同 operationKey |
| [OperationReceipt](值对象/操作回执_OperationReceipt.md) | 组成值：真实效果快照 | 0..N 不可变回执 | 操作核验方 | 已发生效果不抹除 |
| [AutomationRun](自动化运行_AutomationRun.md)|关联：实际检查或派发的落实责任|每操作恰好 1 个 owner，每运行 0..N 个操作|统一操作执行方|原 operationKey 去重、受理未知先查询，自动化策略不授权整次重复执行 |

无继承关系，引用不自动授权。

## 5. 约束与业务不变式

| 编号 | 适用条件 | 必须成立的业务规则 | 违反时的业务处理 | 核验示例或反例 |
| --- | --- | --- | --- | --- |
| OPE-01 | 意图唯一 | 同业务 operationKey 对应相同 ActionSpec 与稳定目标 | 拒绝内容冲突，回读旧过程 | 新重试键不能绕过创建 PR 去重 |
| OPE-02 | 未知效果 | 先查询原调用或目标资源，再决定是否安全重试 | 保持 unknown 或请求有权人工核验 | 超时不能当未执行 |
| OPE-03 | 部分成功 | 保留全部实际效果；恢复只补合法缺失部分 | 回读结果并核验当前授权 | 不能因后续失败删除已发消息 |
| OPE-04 | 权限 | 每次实际动作核验当前资格及批准次数 | blocked，不重复耗用授权 | 旧依据不能绕过撤销 |
| OPE-05 | 收束 | 未知在途效果未核实不得 failed 或 cancelled | 保持 unknown | 进程停止不证明外部停止 |
| OPE-06 | 批准额度 | 同一批准结果下 reserved、consumed、unknown 的操作数合计不得超过 maxUses；预占与接纳操作必须作为同一次一致性决定 | 拒绝超额操作并回读既有使用记录 | 两个并发操作不能各自消耗最后一次批准 |
| OPE-07 | 重试和释放 | 同 operationKey 重试复用原额度占用；unknown 不释放，仅证实无效果才 released，重新使用仍核验当前权限 | 保留占用或重新核验 | 超时不能释放额度再发第二次消息 |

## 6. 生命周期与恢复规则

pending 经核验 applying；无执行条件为 blocked；效果不明为 unknown；全部要求核实才 succeeded。failed 表示本次处理已核实失败且效果已收束，可核验资格和既有效果后在同一逻辑过程恢复 applying，保留原失败历史。blocked、unknown 可经合法查询恢复。succeeded、cancelled 不重开，后续撤回需新的有权意图。取消必须证明未执行部分已停止且已发生效果有解释。

## 7. 与 V1 模型的映射

以下为文档映射，实现及历史数据尚未核验。

| V2 概念或字段 | V1 对应概念或字段 | 映射类型 | 差异与理由 | 影响及待核实内容 | 来源 |
| --- | --- | --- | --- | --- | --- |
| OperationExecution | 无同等独立模型 | 新增 | 明确原有分散事实的责任边界 | 不按名称机械迁移，不补造历史 | V1 执行实例 |
| id | 无逐字段直接映射 | 新增 | 定位单项逻辑操作 | 实际来源、字段及完整性待核验 | 同上 |
| ownerRef | 无逐字段直接映射 | 新增 | 定位负责落实的原业务对象 | 实际来源、字段及完整性待核验 | 同上 |
| intentRef | 无逐字段直接映射 | 新增 | 定位真实请求或控制意图 | 实际来源、字段及完整性待核验 | 同上 |
| operationKey | 无逐字段直接映射 | 新增 | 跨重试定位同一意图 | 实际来源、字段及完整性待核验 | 同上 |
| actionSpecRef | 无逐字段直接映射 | 新增 | 固定动作及参数目标 | 实际来源、字段及完整性待核验 | 同上 |
| authorityRef | 无逐字段直接映射 | 新增 | 固定本次受理资格 | 实际来源、字段及完整性待核验 | 同上 |
| approvalUses | 无直接映射 | 新增 | 保存本操作批准额度使用与历史 | 并发计数及真实回执待实现核验 | 同上 |
| approvalUses[].attentionId | 无直接映射 | 新增 | 定位批准请求条款 | 历史关联不可补造 | 同上 |
| approvalUses[].acceptanceResultRef | 无直接映射 | 新增 | 固定实际有效批准 | 原业务受理结果待核验 | 同上 |
| approvalUses[].operationKey | 无直接映射 | 新增 | 技术重试复用同一意图的额度 | 幂等作用域待核验 | 同上 |
| approvalUses[].state | 无直接映射 | 新增 | 明确预占、消耗、释放与未知占用 | 不以超时推定释放 | 同上 |
| approvalUses[].basisRef | 无直接映射 | 新增 | 留存使用状态变化的真实依据 | 原回执完整性待核验 | 同上 |
| status | 无逐字段直接映射 | 新增 | 表达实际处理进程 | 实际来源、字段及完整性待核验 | 同上 |
| revision | 无逐字段直接映射 | 新增 | 防止迟到覆盖 | 实际来源、字段及完整性待核验 | 同上 |
| processingRefs | 无逐字段直接映射 | 新增 | 保存每次尝试、核验、查询与控制收束 | 实际来源、字段及完整性待核验 | 同上 |
| processingRefs[].localKey | 无直接映射 | 新增 | 定位不可变处理事实 | 来源去重与局部唯一性待核验 | 同上 |
| processingRefs[].kind | 无直接映射 | 新增 | 区分实际处理阶段和事实 | 不从当前状态推造历史 | 同上 |
| processingRefs[].requestKey | 无直接映射 | 新增 | 保留单次技术调用及重投关联 | 不混淆逻辑操作键与技术请求键 | 同上 |
| processingRefs[].actionSpecRef | 无直接映射 | 新增 | 固定实际动作与参数 | 与逻辑意图范围一致性待核验 | 同上 |
| processingRefs[].executionRequestRef | 无直接映射 | 新增 | 固定实际执行器请求 | 真实参数不能用摘要替代 | 同上 |
| processingRefs[].actorRef | 无直接映射 | 新增 | 保存真实处理主体 | 旧身份缺失不得补造 | 同上 |
| processingRefs[].authorityRef | 无直接映射 | 新增 | 保存当次资格依据 | 撤销及批准额度检查待核验 | 同上 |
| processingRefs[].providerHandleRef | 无直接映射 | 新增 | 保存实际外部调用身份 | 未返回标识不能伪造 | 同上 |
| processingRefs[].sourceRef | 无直接映射 | 新增 | 回读原始请求及响应 | 旧来源完整性待核验 | 同上 |
| processingRefs[].occurredAt | 无直接映射 | 新增 | 保留来源发生时刻 | 不用迁移时间冒充 | 同上 |
| processingRefs[].recordedAt | 无直接映射 | 新增 | 固定首次登记时刻 | 重投不得刷新 | 同上 |
| receiptRefs | 无逐字段直接映射 | 新增 | 保留已查证效果与查询快照 | 实际来源、字段及完整性待核验 | 同上 |
| statusReason | 无逐字段直接映射 | 新增 | 解释失败、阻止、未知与终止 | 实际来源、字段及完整性待核验 | 同上 |
| createdAt | 无逐字段直接映射 | 新增 | 首次形成逻辑过程 | 实际来源、字段及完整性待核验 | 同上 |
| startedAt | 无逐字段直接映射 | 新增 | 实际开始操作的时间 | 实际来源、字段及完整性待核验 | 同上 |
| settledAt | 无逐字段直接映射 | 新增 | 已核实成功、失败或取消时间 | 实际来源、字段及完整性待核验 | 同上 |

## 8. 参考与交接边界

参考第六环节的 Effect 与恢复原则、第七环节及 Intervention 的落实边界。实际队列、事务、租约和 Provider 句柄属于技术方案。

仅修改模型文档；不改变代码、数据库或真实业务状态。技术适配按本契约验证，不把文档视作已实现证明。
