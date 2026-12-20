<p align="center"><img src="assets/brand-whale.png" width="128" alt="Flowing Whale"></p>
<h1 align="center">EverBrush · 小刷子</h1>

<p align="center"><strong>Let work run itself.</strong> · 让工作自己运转。</p>
<p align="center">An AI-native operating system for autonomous work, built for individuals and developers</p>
<p align="center"><strong>Never idle. Always evolving.</strong><br>永不停歇，持续进化。</p>

<p align="center"><a href="README.md">简体中文</a> · <b>English</b></p>
<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-5647DB"></a>
  <img alt="Node.js 24+" src="https://img.shields.io/badge/Node.js-24%2B-38764A?logo=nodedotjs&logoColor=white">
  <img alt="Preview" src="https://img.shields.io/badge/status-preview-53627D">
</p>

<p align="center">EverBrush is open source and runs locally. Our goal is for Little Brush (小刷子) to notice changes, plan the next step, keep work moving and learn from each delivery.</p>

<p align="center"><a href="#install">Start with one prompt</a> · <a href="#workspace-tour">Workspace tour</a> · <a href="#create-a-goal">Create a goal</a> · <a href="#customize">Customize</a></p>

![The Now dashboard groups items awaiting a decision, approval or acceptance](docs/attention.png)

<p align="center"><sub>Start in Now (此刻) to see what needs your attention. All screenshots show the local app with sample data. The interface is in Chinese.</sub></p>

<details>
<summary>Why EverBrush? Meet the Flowing Whale (流鲸)</summary>

Our blue-to-purple whale logo (04B) carries the name in its tail. The open curve sweeps forward to evoke continuous motion, the **Ever** in EverBrush. Two tapered strokes at the tip suggest the marks of a **Brush** on paper. A rounded head and a tiny cutout eye give Little Brush a friendly expression.

</details>

## What can EverBrush help you decide?

You're preparing v1.0. Tests passed, but nobody has checked the setup guide. Can the release review start?

| Decision | How EverBrush helps |
| --- | --- |
| 🎯 What counts as done? | Expand the goal preview to check scope, deliverables, verification methods and evidence. |
| 🔀 What can run in parallel? | Define stages and dependencies. Installation tests and documentation checks can run together. Review waits for both. |
| 🔎 When should a person step in? | Compare the two records against the agreed criteria before deciding whether to ship. |

## Workspace tour

### Goals

Open the **v1.0 release review** under Goals (目标). Expand 验收要求与验证方法 to see how to check each requirement and what evidence to keep.

![Goal overview with scope, deliverables and three acceptance criteria](docs/goals.png)

### Signals

A user reports a missing startup command after installation. Select the message in Signals (信号) to see the original report, its source and its status.

![Signal inbox with the original report and receipt details](docs/signals.png)

### Issues

Select the report in Issues (问题) to check the owner, progress and current step. Switch to Original signal (原始信号) to verify the environment and error the user described.

![Issues list with the dependency check highlighted in the execution graph](docs/issues.png)

<details>
<summary>See the original signal behind this issue</summary>

![Original message and source in the issue detail view](docs/source.png)

</details>

### Task panorama

Select a task under Tasks (任务) and open Execution panorama (执行全景). Reproducing the startup error and checking dependencies can run in parallel. Both must finish before the fix can be verified. Select a node to inspect its owner and instructions, or click 适配 to fit the full graph on screen.

[![Execution graph from intake and planning through parallel checks and acceptance](docs/runs.png)](docs/runs.png)

### Digital employees

Open Digital employees (数字员工) and select the release coordinator (发布协调员). Check the role, deliverables and constraints, then look at the work in progress on the right to see who is following up.

![Release coordinator profile and current assignments](docs/people.png)

## Install

Download **Code → Download ZIP** on GitHub and unzip it. Open the folder containing `package.json` in Codex or Claude Code and send this message.

> Set up and start EverBrush locally. Check Node.js 24 and npm, install dependencies, start the app, verify SQLite and the web interface, then open the workspace and tell me its address. If a port is busy, use a free one without stopping other services.

The first install needs internet access. Your assistant may ask for permission to install tools. EverBrush creates SQLite on first start and serves the web interface automatically. No separate database server or frontend install is needed.

The default address is [http://127.0.0.1:4497](http://127.0.0.1:4497). When Now (此刻) opens and you can switch to Goals (目标), the workspace is ready. New databases include 8 employees and 21 workflows with no personal tasks. The screenshots use sample data.

Codex or Claude Code can help with setup. Opening the workspace needs no model. Running agents inside EverBrush requires a configured local Codex runtime and model.

**Personal Codex history is off by default.** To opt in, ask your assistant to set `EVERBRUSH_PERSONAL_CODEX_HISTORY=1` for this launch only. Work discovery can then read personal history, and the learning worker periodically scans recent conversations from the past 24 hours. Excerpts may be stored locally and sent to the configured model for analysis. Unset the variable and restart to stop future reads. Existing records are retained.

<details>
<summary>Setup notes for coding assistants</summary>

Use Node.js 24 and npm at the repository root. Run `npm ci --include=dev` on first install, then keep `npm start` running. The API uses `PORT` (4418) and the UI uses `EVERBRUSH_WEB_PORT` (4497). Verify `.everbrush/database/everbrush.sqlite`, the UI's `/api/overview` response and the rendered workspace. Preserve existing data and keys. Never expose these ports publicly.

</details>

## Create a goal

1. **Choose a model.** Configure Codex locally, then open Settings → Model settings (设置 → 模型设置) in the lower left and select an available default model.
2. **Describe the outcome.** Under Work → Goals (工作 → 目标), click **＋** next to the heading. Send a request like this one.

   > Prepare the v1.0 release review. Run installation tests and check the documentation in parallel. Start the review only after both pass. Keep both check records and the review decision.

   ![Entering a release review request](docs/goal.png)

3. **Check the preview.** If asked about the project, specify a global goal (全局目标). Expand Scope and verification (范围与验证方法). Include review preparation and exclude publishing.
   ![Goal assistant preview with three acceptance criteria](docs/preview.png)

4. **Check all three criteria.** Save a draft (保存草稿) if anything needs discussion, or confirm creation (确认创建). Review the plan and execution arrangements separately.

<details>
<summary>🌙 Switch to dark mode</summary>

Open Settings → Appearance (设置 → 外观) and choose 深色 · 靛紫. Select 浅色 to return to light mode.

![Dark theme in appearance settings](docs/theme.png)

</details>

> [!WARNING]
> Agent execution is disabled by default. Set `EVERBRUSH_ALLOW_FULL_ACCESS=1` at startup only in a trusted isolated environment. This grants full local access without per-action approval. Keep `.everbrush/`, private skills and credentials out of Git. See [third-party notices](THIRD_PARTY_NOTICES.md).

## Customize

Describe a small change to Codex or Claude Code in the same folder.

> In the release example, replace the documentation check with a mobile layout check. Keep the rule that both checks must pass before review. Run the example to show me what happens before and after both checks pass.

This changes only the [offline example](examples/release.ts). It doesn't run real checks or publish a release. See [Contributing](CONTRIBUTING.md) and [business rules (Chinese)](docs/业务模型.md).

## License

The [MIT License](LICENSE) allows commercial use, customization, redistribution and integration into proprietary products. Include the copyright and permission notices in all copies or substantial portions of the software. The software comes without warranty.
