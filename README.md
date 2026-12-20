<p align="center"><img src="assets/brand-whale.png" width="128" alt="流鲸"></p>
<h1 align="center">EverBrush · 小刷子</h1>

<p align="center"><strong>让工作自己运转。</strong></p>
<p align="center">面向个人与开发者的 AI 原生自治工作操作系统</p>
<p align="center"><strong>Never idle. Always evolving.</strong><br>永不停歇，持续进化。</p>

<p align="center"><b>简体中文</b> · <a href="README.en.md">English</a></p>
<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-5647DB"></a>
  <img alt="Node.js 24+" src="https://img.shields.io/badge/Node.js-24%2B-38764A?logo=nodedotjs&logoColor=white">
  <img alt="预览版" src="https://img.shields.io/badge/status-preview-53627D">
</p>

<p align="center">EverBrush 开源，在本机运行。小刷子的目标是主动感知变化，规划下一步，持续执行，并从每次交付中学习和改进。</p>

<p align="center"><a href="#安装与启动">一句话启动</a> · <a href="#工作台导览">工作台导览</a> · <a href="#创建第一个目标">创建第一个目标</a> · <a href="#二次开发">二次开发</a></p>

![此刻首页的「我需要关注」，按待决定、待审批和待验收展示事项](docs/attention.png)

<p align="center"><sub>打开「此刻」，先看哪些事需要你决定、审批或验收。本文截图均来自本地界面，内容使用演示数据。</sub></p>

<details>
<summary>为什么叫 EverBrush？认识我们的标志「流鲸」</summary>

蓝紫渐变的「流鲸」（04B）把名字画进了鲸尾。向前回卷的开放曲线代表 **Ever**，寓意持续运转。尾端收尖的两道笔锋呼应 **Brush**，像刷子划过纸面留下的痕迹。圆润的头部和透空的眼睛，让小刷子有了亲切的神情。

</details>

## EverBrush 能帮你做什么？

假设你负责发布 v1.0。测试已经通过，使用文档还没人复核。现在可以评审吗？

| 你要做的决定 | EverBrush 如何帮助你 |
| --- | --- |
| 🎯 怎样才算完成？ | 在目标预览里展开「范围与验证方法」，约定交付物、检查方法和所需证据。 |
| 🔀 哪些工作可以先做？ | 用阶段和依赖描述先后顺序。安装测试与文档复核可以并行，缺少任一项就要等。 |
| 🔎 哪些结果需要人来判断？ | 对照验收标准查看交付记录。两份检查记录齐全后，再由评审人决定是否发布。 |

## 工作台导览

### 目标

在「目标」里打开 **v1.0 发布评审**，展开「验收要求与验证方法」。每项要求都列出了检查方法和需要保留的证据。

![目标概览，包含背景、范围、交付物和三项验收要求](docs/goals.png)

### 信号

一位用户反馈安装后找不到启动命令。打开「信号」，从左侧列表选中这条反馈，核对原文、来源和处理状态。

![信号列表、原始内容和接收信息](docs/signals.png)

### 问题

在「问题」中选中同一条反馈，查看负责人、处理进度和当前节点。切换到「原始信号」，可以回看用户最初描述的环境和报错。

![问题列表与当前正在核对依赖清单的执行节点](docs/issues.png)

<details>
<summary>查看问题对应的原始信号</summary>

![问题详情中的原始信号与来源](docs/source.png)

</details>

### 任务全景

进入「任务」，选中任务并点击「执行全景」。图中「复现启动错误」与「核对依赖清单」并行，两个分支汇合后才能验证修复步骤。点击节点查看负责人和执行说明，点击「适配」查看完整路径。

[![任务执行全景，从接收消息、研判、规划到并行排查和验收](docs/runs.png)](docs/runs.png)

### 数字员工

选择「数字员工 → 发布协调员」，查看职责、交付物和执行约束。右侧列出进行中的事项，方便核对谁在跟进安装问题。

![数字员工列表、发布协调员职责和进行中的事项](docs/people.png)

## 安装与启动

在 GitHub 点击 **Code → Download ZIP**，解压后用 Codex 或 Claude Code 打开包含 `package.json` 的项目文件夹，发这句话就行。

> 请帮我在本机安装并启动 EverBrush，检查 Node.js 24 和 npm，装好依赖，确认 SQLite 数据库初始化成功、网页能正常使用，然后打开工作台并告诉我地址。如果端口被占用，请换空闲端口，保留其他服务。

首次安装需要联网。如果助手提示安装工具，请按提示确认。EverBrush 首次启动会自动创建 SQLite 数据库并提供网页，无需单独安装数据库服务或前端。

默认地址是 [本机工作台](http://127.0.0.1:4497)。看到「此刻」并能切换到「目标」，就可以开始使用了。新库预置 8 名员工和 21 个工作流，不含真实任务，截图里的演示内容不会自动导入。

Codex 和 Claude Code 都可以帮你完成安装。打开工作台无需模型。要在 EverBrush 内执行 AI 任务，还需要配置本机 Codex 和模型。

**个人 Codex 会话默认不读取。** 如需开启，可告诉助手「仅本次启动时设置 `EVERBRUSH_PERSONAL_CODEX_HISTORY=1`」。开启后，工作发现可以读取个人历史，自进化会定期检查最近 24 小时的对话。部分内容可能保存在本地数据库并交给配置的模型分析。取消该设置并重启即可停止后续读取，已有记录会保留。

<details>
<summary>给编程助手的启动说明</summary>

在项目根目录使用 Node.js 24 和 npm。首次安装运行 `npm ci --include=dev`，再运行 `npm start` 并保持服务运行。API 默认使用 `PORT`（4418），网页使用 `EVERBRUSH_WEB_PORT`（4497）。检查 `.everbrush/database/everbrush.sqlite`、网页端口的 `/api/overview` 响应和实际页面。保留已有数据和密钥，仅监听本机。

</details>

## 创建第一个目标

1. **配置模型**。先在本机配置好 Codex，再打开左下角「设置 → 模型设置」，选择可用的默认模型。
2. **写下预期结果**。进入「工作 → 目标」，点击标题旁的 **＋**，输入下面这段话并发送。

   > 为 v1.0 准备发布评审。安装测试和文档复核可以并行，两项都通过后再评审。请保留两份检查记录和评审结论。

   ![在新增目标窗口输入发布要求](docs/goal.png)

3. **核对预览**。如果助手追问项目归属，可以指定为全局目标。展开「范围与验证方法」，确认范围只包括评审准备，排除实际发布。
   ![目标创建助手预览发布评审的三项验收标准](docs/preview.png)

4. **决定是否创建**。检查三项验收标准是否齐全。还需讨论就选「保存草稿」，确认后选「确认创建」。创建目标后仍需核对规划和执行安排。

<details>
<summary>🌙 切换深色主题</summary>

在「设置 → 外观」选择「深色 · 靛紫」，也可以随时切回浅色。

![深色模式下的外观设置](docs/theme.png)

</details>

> [!WARNING]
> 默认关闭 Agent 执行。仅在可信隔离环境中，确认允许完整本机权限和无需逐次审批后，启动时设置 `EVERBRUSH_ALLOW_FULL_ACCESS=1`。详见[首个真实任务](docs/快速开始.md#首个真实任务)。不要提交 `.everbrush/`、私有技能或凭据。

## 二次开发

在同一个项目文件夹里，直接告诉 Codex 或 Claude Code 你想改什么。

> 请把发布示例里的「文档复核」换成「手机端页面检查」，保留两项检查都通过才能评审的规则。改完跑一下示例，告诉我只通过一项和两项都通过时各会发生什么。

这次只改[离线示例](examples/release.ts)，不会真的检查手机页面或发布版本。想了解实现细节，可以看[快速开始](docs/快速开始.md)、[业务模型](docs/业务模型.md)和[贡献指南](CONTRIBUTING.md)。

## 开源协议

EverBrush 采用 [MIT 许可证](LICENSE)。你可以商用、修改、定制、再分发或将它集成到闭源产品中。分发软件副本或其重要部分时，须保留版权声明和许可声明。软件按原样提供，不附带担保。
