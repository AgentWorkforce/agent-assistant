# Agent-Assistant Workflow Conventions

## Shared setup helper (required)

Every cloud-sandboxed workflow in this repo that produces code changes MUST use the shared setup helper at [`workflows/lib/agent-assistant-repo-setup.ts`](./lib/agent-assistant-repo-setup.ts) for its branch checkout and install-deps steps. Do NOT copy-paste those steps inline.

**Why:** agent-assistant is a multi-package TS monorepo. Nearly every package's `package.json` points `main`/`types` at a generated `dist/`. A fresh sandbox clone doesn't have those `dist/` directories, so any agent importing from `@agent-assistant/proactive`, `@agent-assistant/surfaces`, etc. hits TS resolution errors. The helper prebuilds the workspace so cross-package imports resolve cleanly — without it, agents invent `external-modules.d.ts` shims and other workarounds that pollute the PR.

This follows the `writing-agent-relay-workflows` skill, Failure Prevention rule 9.

### Usage

```ts
import { workflow } from '@agent-relay/sdk/workflows';
import { applyAgentAssistantRepoSetup } from '../lib/agent-assistant-repo-setup';

const BRANCH = 'feat/my-change';

async function main() {
  const baseWf = workflow(NAME)
    .description('...')
    .pattern('dag')
    .channel(CHANNEL)
    .agent('lead', { ... })
    .agent('impl', { ... });

  const wf = applyAgentAssistantRepoSetup(baseWf, {
    branch: BRANCH,
    committerName: 'My Workflow Bot',
  });

  await wf
    .step('read-spec', { type: 'deterministic', dependsOn: ['install-deps'], ... })
    // ... rest of the workflow
    .run({ cwd: process.cwd() });
}
```

The helper adds two deterministic steps:

1. **`setup-branch`** — `git config` user + `git checkout -B <branch>`
2. **`install-deps`** — `npm install --legacy-peer-deps --no-audit --no-fund` + `npm run build --workspaces --if-present`

Downstream steps should depend on `install-deps`, not `setup-branch`.

### Options

| Option | Default | When to use |
|---|---|---|
| `branch` | — (required) | Target branch; helper runs `git checkout -B <branch>` |
| `committerName` | `Agent Assistant Bot` | Per-workflow attribution in commit messages |
| `committerEmail` | `agent@agent-assistant.local` | Override if your workflow needs real attribution |
| `extraSetupCommands` | `[]` | Appended to `setup-branch` (e.g. `prpm install`) |
| `skipWorkspaceBuild` | `false` | Skip the workspace prebuild. Rarely right — only use if the workflow touches no TS that imports cross-package dist |

### Maintaining the helper

If a new prerequisite becomes universal (e.g. a new workspace package whose dist must exist before agents run), add it to the helper — do NOT add it inline to one workflow.

## Agency and guidance

- Act autonomously on routine assigned work; ask forgiveness rather than permission. Preserve explicit production, release and credential gates.
- For guidance, ask the engineering leads, the agent that spawned you, or the layered owner on Agent Relay.
- Questions for the owner go through `ask_owner_question` with a priority (`blocking` or `urgent` when work is stopped or time-sensitive); never ask them in plain chat output, by DM, or in `#owner-decisions`.

## Escalating questions and approvals (Khaliq, 2026-12-15)

Khaliq, 2026-12-15 10:25 CET: "owner decisions channel should not be used, the mcp tools to escalate approvals and questions should be used." And 10:28 CET: "a worker agent should NEVER post a question to the general output in the chat but rather any question should always be escalated via mcp with a priority ranking so the human can be alerted immediately. In some cases the leader (layered-* or grok) can make a decisions as well."

- **The `#owner-decisions` channel is no longer an escalation route.** Do not post questions, approval requests or approval records there, do not ask another agent or a Grok bot to post there for you, and do not require or wait for an entry there. Do not relay a question or approval request to Khaliq through a Grok bot or any other agent. Older `#owner-decisions` entries stay as a historical audit trail, and a citation such as "(#owner-decisions 123…)" only names where a rule was recorded.
- **The agent that needs the answer files the escalation itself**, under its own Agent Relay identity, so it lands right away in the "Needs your input" section of Khaliq's Relay app.
- **Questions go through `ask_owner_question`**, always with an explicit priority (`severity`): `blocking` when dependent work has stopped; `urgent` when the answer is time-sensitive; `normal` for any other, non-blocking ask. Keep the returned request id and read the answer with `get_owner_question`.
- **Yes/no questions carry structured options.** Khaliq (2026-12-15 10:50 CET) should never have to type "yes" or "no". When an owner question has a fixed set of answers, such as yes/no, file it with `ask_owner_question` and pass structured options (for example Yes/No or Approve/Deny) so the app can render swipe or tap answers. Free-text questions are only for genuinely open asks. Structured options never replace `request_owner_approval` for gated actions: merges, deploys, releases, deletes, secret or IAM changes, production changes and real-database migrations. If your tool surface does not accept structured options, say so in the request and report the capability gap to whoever assigned the work.
- **Worker agents never ask an owner question in their plain chat or terminal output, and never wait on an owner question left there.** Every owner question a worker has goes out through `ask_owner_question` with a priority. Questions for a peer agent go through addressed Relay messaging to that peer. A worker that cannot call the owner-question tool reports that capability gap to the agent that assigned its work; it does not fall back to chat output, a DM to Khaliq, or `#owner-decisions`.
- **Leaders may decide some questions.** A leader (a `layered-*` agent or a Grok bot) may answer a question itself, but only within its own authority. A leader's decision never substitutes for an approval of a gated action.
- **Gated actions go through `request_owner_approval`**: merges (unless already approved), deploys, releases, deletes, secret or IAM changes, production changes and real-database migrations. Give the exact actions, their conditions (for example head SHA, CI green, mergeable) and a plain note; keep the request id, read the decision with `get_owner_approval_request`, and never ask Khaliq to paste an approval.
- **Still in force:** pushes, branch updates and draft PRs flow freely and need no approval. Every merge still needs an independent review and green CI on the exact final head; nobody approves their own work. A turn Khaliq types directly into an agent's own session is his own words and counts as his approval for its stated scope. Existing valid approvals and redeemed delegate approvals keep their scope.

## Cross-repo context

- Before and during changes, understand how this repo fits the wider system; consult its repo map and related-repo docs where available.
- Check relevant agents’ summaries on Agent Relay and proactively contact owning agents about dependencies, adjacent changes and work in flight.

## Pull requests (when used)

- Open PRs as ready for review by default. If merging requires Khaliq’s OK, use `merge-train:hold` instead of draft status.
- If you open a PR, immediately subscribe to its feedback through Agent Relay using [this skill](https://github.com/AgentWorkforce/skills/blob/main/skills/subscribing-relay-webhooks-and-writebacks/SKILL.md), and verify subscription readiness.
- Evaluate each review finding. Address applicable feedback and explain declined changes in the thread.
- A PR is not ready while feedback remains unaddressed or merge conflicts remain.
- When ready, alert the CODEOWNERS and the agent that spawned you on Agent Relay.
- Keep related open PRs from going stale: find their authoring agent on Agent Relay and coordinate; if that agent is no longer on the relay, escalate to the CODEOWNERS or the layered owner.
