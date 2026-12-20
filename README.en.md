<p align="center"><img src="assets/brand-whale.png" width="112" alt="Flowing Whale"></p>
<h1 align="center">EverBrush · 小刷子</h1>
<p align="center"><strong>Let work run itself. · 让工作自己运转。</strong><br>Never idle. Always evolving. · 永不停歇，持续进化。</p>
<p align="center">An open-source, AI-native operating system for autonomous work, built for individuals and developers.</p>
<p align="center"><a href="README.md">简体中文</a> · <b>English</b></p>
<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-5647DB"></a>
  <img alt="Node.js 24+" src="https://img.shields.io/badge/Node.js-24%2B-38764A?logo=nodedotjs&amp;logoColor=white">
  <img alt="Preview" src="https://img.shields.io/badge/status-preview-53627D">
</p>

<p align="center"><a href="#install"><b>Start with one prompt</b></a> · <a href="#your-first-task">Try a task</a> · <a href="#meet-your-team">Meet the team</a> · <a href="#customize">Customize</a></p>

**🐋 Hi, I'm Little Brush. What can I take off your plate today?**

> We're shipping Friday. Keep an eye on installation tests and the docs review. Bring it back to me when both pass. Don't publish anything.

That's one goal, two tasks that can run in parallel and a decision that stays with you. Open Now (此刻) to see what's moving and what needs your attention.

[![22-second tour of goals, acceptance criteria, employees, task dependencies and pending reviews](docs/tour.gif)](docs/tour.gif)

<p align="center"><sub>22-second tour · Recorded in segments with sample data in the local app. Static screenshots follow. The interface is in Chinese. New workspaces don't include demo tasks.</sub></p>

## Install

[Download the source ZIP](https://github.com/junzixiehui/Everbrush/archive/refs/heads/main.zip), unzip it and open the folder containing `package.json` in **Codex or Claude Code**. Paste this prompt.

```text
Follow the README to install and start EverBrush. Check the database and web app, then open the workspace. Leave agent execution and personal chat history off.
```

The first install needs internet access. Your assistant may request permission to install tools. SQLite and the web app start with EverBrush. Open [Now](http://127.0.0.1:4497), then try Digital employees (数字员工). A fresh database comes with **7 digital employees and 21 workflows**. Some workflows need additional setup or authorization.

External requirement actions are disabled by default. See [requirement extensions (Chinese)](docs/需求扩展.md).

<details>
<summary>Setup notes for coding assistants</summary>

Use Node.js 24 and npm at the repository root. Run `npm ci --include=dev` on first install, then keep `npm start` running. The API defaults to port `4418` and the UI to `4497`. If busy, choose free ports via `PORT` and `EVERBRUSH_WEB_PORT`. Leave other services running. Bind to loopback only and preserve existing data and keys.

Verify `.everbrush/database/everbrush.sqlite`, the UI's `/api/overview` response and the rendered Now and Goals pages. Return the actual URL. Leave `EVERBRUSH_ALLOW_FULL_ACCESS` and `EVERBRUSH_PERSONAL_CODEX_HISTORY` off for this tour.

</details>

## Your first task

### Can we start the review yet?

**Tests passed. Nobody checked the docs. Can we review the release?** Ask your coding assistant to run the [offline example](examples/release.ts). No EverBrush model setup is needed.

```text
Run the release example three ways. Accept only the tests, accept both checks, then try skipping straight to review. Explain what's allowed in each case.
```

<details>
<summary>Reveal the answer</summary>

1. Tests alone leave only the documentation check ready.
2. Both checks unlock review.
3. Skipping to review is rejected with exit code 1.

The example simulates dependencies. It runs no actual tests, creates no workspace tasks and publishes nothing.

</details>

### Create a goal

> [!IMPORTANT]
> Browsing the workspace needs no model. Agent execution is off by default. Before you run a task, read the [first real task guide (Chinese)](docs/快速开始.md#首个真实任务). Configure local Codex, its login directory and a model only in a trusted, isolated environment. Setting `EVERBRUSH_ALLOW_FULL_ACCESS=1` grants full local access without per-action approval. Model charges may apply.

After setup, open Goals (目标), click **＋** and adapt one of these prompts.

**Prepare a release**

```text
Prepare the v1.0 release review. Run installation tests and the docs check in parallel. When both pass, give me both records and a recommendation. Don't publish.
```

**Turn a meeting into a plan**

```text
We agreed on a draft by Wednesday and a review on Friday. Nobody owns it yet. List the actions, dependencies and decisions I need to make. Don't guess the owner.
```

**Learn by building**

```text
I have 30 minutes a day for two weeks to build my first personal website. Plan one working deliverable per week and tell me how to check it.
```

Review the scope, deliverables and acceptance criteria. Clarify anything missing or save a draft (保存草稿). After confirming creation (确认创建), check the plan separately.

<details>
<summary>See how a prompt turns into acceptance criteria</summary>

![Entering a release goal](docs/goal.png)

![Preview with scope and three acceptance criteria](docs/preview.png)

</details>

## A day with Little Brush

Follow a sample release review. The times and tasks illustrate the workflow. Actual progress depends on your setup and inputs.

### 09:00 · What needs me?

Now (此刻) separates decisions, approvals and reviews. First question of the day — should we check offline installation too?

![Now with attention cards and important signals](docs/attention.png)

### 09:10 · What does ready mean?

Open the goal and expand 验收要求与验证方法. Each criterion tells you what to verify and what to keep, from test logs to the review decision.

![Goal scope and verification methods](docs/goals.png)

### 11:30 · Someone can't start the app

<table>
<tr><td width="42%"><b>Signals (信号) · Read the report</b><br><br>The user mentions a missing startup command. Check the source, message and status.</td><td><a href="docs/signals.png"><img src="docs/signals.png" alt="Signal inbox and original message"></a></td></tr>
<tr><td><b>Issues (问题) · Who's on it?</b><br><br>Check the owner and current step. Revisit the <a href="docs/source.png">original signal</a> whenever you need the details.</td><td><a href="docs/issues.png"><img src="docs/issues.png" alt="Issue list and dependency check"></a></td></tr>
</table>

### 14:00 · What's blocking the fix?

Reproducing the error and checking dependencies can run in parallel. Both must finish before verification. In Tasks → Execution panorama (任务 → 执行全景), select a node for details or click 适配 to fit the graph.

[![Task graph with parallel checks, verification and acceptance](docs/runs.png)](docs/runs.png)

### 17:30 · Your call

Return to Now → Pending acceptance (此刻 → 待验收). Compare the evidence with this morning's criteria. **Approving a review and publishing a release are separate decisions.** If the report just says “tested”, ask where it ran and where to find the log.

### 18:00 · Save the next person a headache

Keep the verified steps in the knowledge base. If the same check keeps getting missed, add it to the workflow. Review suggestions in Self-improvement (自进化) and decide which lessons apply beyond this release.

## Meet your team

![A new workspace showing the team and coordinator profile](docs/people.png)

| What's on your mind? | Who to start with |
| --- | --- |
| Who should own each part of the goal? | Team coordinator · 员工总管 |
| Which dependency could delay delivery? | Delivery lead · 需求推进员工 |
| What do we owe after the meeting? | Office coordinator · 办公协同员工 |
| Does last week's lesson still apply? | Knowledge and learning · 知识与学习员工 |
| What's missing from this draft? | Content editor · 内容运营员工 |
| Where does the product get in the way? | Product improvement · 产品进化员工 |
| How could the team work better? | Capability improvement · 能力进化员工 |

## Data and permissions

- Local state lives in `.everbrush/`. Keep it, keys and private skills out of Git. Model providers may receive task content.
- Personal Codex history is off by default. Opt in with `EVERBRUSH_PERSONAL_CODEX_HISTORY=1` only when needed. Work discovery can then read personal history, and the learning worker checks conversations from the past 24 hours. Excerpts may be stored locally and sent to the configured model. Unset the variable and restart to stop future reads. Existing records remain.
- “Don't publish” describes intent. Enforce access limits separately through isolation.

## Customize

Ask Codex or Claude Code for one small change in the project folder.

```text
Change only the offline release example. Replace the docs check with a mobile layout check. Keep both checks mandatory. Show me an early review being rejected and a valid review passing.
```

[Quick start (Chinese)](docs/快速开始.md) · [Business rules (Chinese)](docs/业务模型.md) · [Contributing](CONTRIBUTING.md) · [Report an issue](https://github.com/junzixiehui/Everbrush/issues)

## Architecture

Follow a signal to a delivery record in the [101 domain and value object articles (Chinese)](docs/建模V2版/README.md).

The [architecture preview](docs/执行端架构图.png) is a design draft and includes planned capabilities. Download the repo and open the [interactive architecture](docs/执行端架构图.html) or [concept map](docs/建模V2版/概念关系图_ER.html) in a browser to explore further.

<details>
<summary>Why EverBrush?</summary>

Our blue and violet Flowing Whale carries the name in its tail. The open curve suggests continuous motion, the **Ever** in EverBrush. Two tapered tips trace a **Brush** stroke.

![Dark theme under Settings → Appearance](docs/theme.png)

</details>

## License

The [MIT License](LICENSE) allows commercial use, customization and redistribution. Keep the copyright and permission notices in copies or substantial portions. The software comes without warranty. See [third-party notices](THIRD_PARTY_NOTICES.md).

<p align="center"><b>🐋 What would you hand off tomorrow?</b><br>If EverBrush saved you time, a Star helps others find it.</p>
