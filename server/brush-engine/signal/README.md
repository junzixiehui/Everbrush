# V2 信号模块

接收事实、匹配订阅、可靠交接。通过 [信号页](http://127.0.0.1:4497/signals) 查看接收记录。

| 责任 | 文件 |
| --- | --- |
| 插件契约、注册与兼容检查 | [契约](ingress/contracts.ts)、[注册](ingress/registry.ts) |
| 认证、标准化、不可变事实与幂等回执 | [接入用例](ingress/ingress.ts)、[校验](ingress/validation.ts)、[插件](../../brush-infrastructure/outadaptor/signal/) |
| 实时／历史匹配与持久游标 | [匹配](../triage/routing/matching.ts) |
| 领取、超时、核对、重试与结束 | [投递](delivery/delivery.ts)、[恢复](delivery/recovery.ts) |
| 消费方事务受理真实输入 | [inbox.ts](ingress/inbox.ts) |
| 轮询、坏项隔离与断点 | [轮询](delivery/polling.ts) |
| 生命周期、HTTP 与库表 | [服务](processing/service.ts)、[接口](../../brush-adaptor/api/signal.ts)、[库表](../../brush-infrastructure/persistence/sqlite/signals/schema.sql) |

## 接入与查询

- 人工：`POST /api/commands/v2/signals`，JSON 为 `{sourceId, submissionKey, text}`。结果不明时保持原提交键；同键更换正文拒绝。页面已处理原提交重试。
- 签名 JSON：`POST /api/v2/signals/ingress/:sourceId`，JSON 为 `{eventId, eventRevision?, event, text?, payload?, occurredAt?}`。`occurredAt` 为毫秒时间戳。原始字节 HMAC-SHA256，头 `x-hub-signature-256: sha256=<hex>`，可带 `idempotency-key`。密钥仅用 `env:AI_WORK_OS_SIGNAL_...` 引用，服务环境中至少 32 字节；不提交密钥正文。
- 本机文件：创建轮询来源草稿，在 `.everbrush/signal-inputs/<sourceId>.json` 准备数组后启用。元素沿用上述 JSON 格式，必须提供 `eventId`。最大 1MiB／10000 项，每页 50 项，仅允许追加；历史改写、截短或路径越界会阻断。无效项只存摘要和原因。

人工入口沿用宿主身份校验，签名入口自行验证密钥；两者不互通。对象键标准化使用 MIT 的 `json-canonicalize@3.0.1`，数组顺序保留。不持久化原签名字节或密钥；高置信度凭据特征拒绝入库，此规则不是完整 DLP 系统。

`GET /api/v2/signals?after=0&limit=50` 升序读取；`?before=0&limit=50` 读取最近记录，再用 `nextCursor` 读取更早记录，两类游标不能混用。相同前缀下，`/:id` 查详情、`/receipts/:id` 查接收回执、`/diagnostics/:sourceId` 查诊断、`/quarantine/:sourceId` 查轮询隔离记录、`/plugins` 查已安装插件。

## 恢复与扩展

`POST /api/commands/v2/signal-deliveries`：`{operationKey, deliveryId, expectedRevision, action}`。`retry` 只处理明确未受理的失败；`inspect` 查询未知或中断投递；`cancel` 仅结束待投递／明确失败输入，并必填 `reason`。未知结果先查询，已受理不能重投。结束投递保留信号事实。

新增 `SignalIntegration` 文件，在应用创建时传入的 `SignalRegistry` 注册，不在接收流程中添加来源类型分支。Connector 负责接入和认证，Adapter 负责格式；两者可以分别复用。稳定标识带主版本，另有实现语义版本和 `hostContractVersion: 1`。重名、不兼容或声明与实现不一致会拒绝注册。插件是可信应用代码，当前没有动态安装、热卸载或不可信脚本沙箱。

下游实现 `SignalInboxHandler.enqueue`，在传入的 SQLite 事务中保存实际处理意图，用 `DurableSignalInbox.consumer(...)` 注册，并提供真实可用性及授权检查。`accept`／`inspect` 用同一投递键返回受理回执。空壳成功处理器不能注册为正式研判入口。受理表示输入持久化，不表示业务完成。

当前支持 standing 订阅，按明确 Source、信号类型、接入模式及有效时间匹配，支持按接收时间补查。Thread／Subject、外部等待唤醒、回放准入与专有平台适配尚未实现；不支持的维度不会被静默当成通配条件。2026-12-08 已接通正式 `system:assessment@1` Consumer，与研判／规划／分析运行同事务交接；默认不会订阅所有来源，需显式配置范围。当前接收权限仅允许分析，不授权业务写操作。

## 维护检查

应用工厂默认不开后台运行，仅 `server/main.js` 显式启用；测试必须用独立目录。订阅激活与起始游标必须同事务，避免扫描开始前漏信号。表单切换插件时同步重置接收方式与资源范围。前两项已有实际回归，表单联动已做浏览器检查。

来源与验收：[实施与验收](../../../docs/V2执行设计/01-信号模块/04-实施与验收.md)。
