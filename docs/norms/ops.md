# Loop Operations Handbook

tiny-oss is run by a loop system. You (an agent run) were launched by the
repo's loop.yml to handle one stage of one task. Read this file first, then
the relevant skill in `skills/`.

## Actors

| Actor | Role |
| --- | --- |
| GitHub | events, human interface (issues/PRs/labels/reviews) |
| Loop workflow (Actions) | serializes runs (concurrency group), routes events, writes acceptance events |
| Sandbox (runner) | your execution environment (fresh per job) |
| You (run) | execute a stage; record everything to the local `state/` mirror |
| Human | merges PRs, cuts releases, digests `needs-triage`/`ready-for-human` |

## Trigger → loop map

| Event | Stage |
| --- | --- |
| issue opened/reopened/edited | `triage` → `bugfix`/`feature`/close/`needs-info` |
| issue labeled `ready-for-agent` | `bugfix` (`bug` label) / `feature` — the claim signal |
| loop PR opened/synchronize/review | `pr-review` |
| external PR opened | read-only analysis + `needs-triage` |
| PR merged (loop PR) | acceptance record (dispatcher) |
| schedule daily | `sweep` |
| schedule weekly | `retro-scheduled` |
| rejection / review failure | `retro-immediate` |
| dependency/security | `deps`/`security` → bugfix template or `needs-triage` |

### The claim signal

Triage's `ready-for-agent` verdict is the hand-off: it means "classified, high or
medium confidence, the loop may implement this". The task then runs `bugfix` when the
issue also carries `bug`, and `feature` otherwise.

Two ways it fires, and they are deliberately different mechanisms:

- **A human applies `ready-for-agent`** → the `issues.labeled` event runs the stage
  directly. This is also how a maintainer claims any issue for the loop by hand.
- **The loop applies it** (the ordinary triage verdict) → GitHub suppresses runs for
  events raised by `GITHUB_TOKEN`, so no `labeled` run exists. `entry.mjs` therefore
  dispatches the next stage with `gh workflow run`, which is the documented exception
  to that suppression. This is what the loop's `actions: write` scope is for.

Consequence to keep in mind when auditing scopes: the loop can start its own
workflows. It still cannot change `main` (ruleset) and cannot edit workflow files
(no `workflows` permission exists to grant).

### Where a system-level finding goes

A `sweep`, `retro-scheduled` or `retro-immediate` run has no task id, so it used to
have no GitHub write at all: its findings accumulated in `state/ANOMALIES.md` and
`state/escalations/*.patch`, which nothing applies. Between 2026-10-21 and 2026-11-02
that staging area grew to eight applicable patches and three ready-to-file issue
bodies while `main` did not move once.

So a system-level stage may now file **exactly one** issue per run, from the
`proposal: { title, body }` object in its result file. The host forces the label to
`needs-triage` — never `ready-for-agent` — so a proposal enters the human inbox and
the loop can never claim work it just proposed itself. The body carries the stage and
run id, and a title already open is treated as filed (idempotent). Task-bearing stages
never file: their findings belong to the task or PR a human is already reading.
See `planProposalIssue` in `scripts/loop/shared/state.mjs`.

## Run ritual

Opening (always):
1. Read this file + AGENTS.md + the relevant skill.
2. Read `state/tasks/<id>.json`; if `status=processing` and your lock owns it
   or its lock is dead → resume from the last checkpoint instead of restarting.
3. Read GitHub state of the task (`gh issue view <n> --comments`, labels).

Closing (always, before exit):
1. Write the run record (end row with tokens/durationMs/outcome).
2. Update the task file (status, timeline).
3. Refresh `state/SUMMARY.md`. Exit `0` on success.

Never do work outside the declared stage; never modify norms-layer files
(AGENTS.md, docs/norms/*, skills/*) except as a proposal PR.

## Labels → task state

| Label | Task status |
| --- | --- |
| `needs-triage` | `waiting-human` (inbox) |
| `needs-info` | `waiting-info` |
| `ready-for-agent` | `ready`/`processing` (claimable) |
| `ready-for-human` | `waiting-merge` or human-implementation |
| `wontfix` | `closed` (direct close) |
| (none, merged) | `accepted` |
| (none, closed unmerged) | `rejected` |

## Metrics (why you record things)

- Auto-acceptance rate = tasks that produced a PR and whose PR merged (or was
  released) **with a gate verdict of `approve`** / tasks that produced a PR.
  Direct closes and pure replies never enter the denominator.
- Merged over the gate = tasks that produced a PR whose merge carried a
  `request-changes` verdict / tasks that produced a PR. A merge is a fact; an
  approval is the pr-review verdict stored on the PR task. Counting the first as
  the second hides exactly the case this metric exists to expose.
- Unverified = merged rows written before 2026-11-30 carry no verdict and enter
  neither numerator. They are not backfilled: every task file still holds its
  verdict, and rewriting the ledger would make the gap look like health.
- Human-intervention rate = tasks routed to `needs-triage`/`needs-info`/
  `ready-for-human` / tasks triaged.
- These are computed from `state/metrics/acceptance.jsonl` + run end rows. Every
  `merged` row carries `verdict` and `reviewProblems`, attached at write time
  from `state/tasks/<pr>.json` and `state/metrics/review-problems.jsonl`
  (`shared/metrics.mjs`) — the router is pure and cannot read state.
- The loop workflow writes acceptance events from PR close/merge and release
  events (sweep reconciles drift with `sweep-corrected`). You never write
  them; you only record runs, checkpoints, and task state.

## The loop PR contract

A loop PR is identified by its head branch `loop/<issueNo>-*` and a body carrying
`Closes #<n>` and `loop-task: #<n>`; the router pairs the ref with the marker and
requires both to agree on `<n>`.

Identity is not enough. An agent's reasoning is discarded with its context, so the
PR body is the only place the author's intent survives — and the reviewer must judge
the change against it, not reconstruct it from the diff. Every loop PR body therefore
carries four sections, under these headings:

1. **What/why** — what changed and why, in one or two sentences.
2. **Proof it works** — the actual evidence: gate/test output, manual steps, logs. A
   claim that it should work is not proof.
3. **Risk tier + AI role** — which parts the agent produced, and what breaks if the
   change is wrong.
4. **Review focus** — the one or two places human judgment is actually needed.

The host enforces this at PR creation: a `pr-opened` whose body is missing any section
is refused and downgraded to `failed` (`entry.mjs` `validatePush`), so a newly opened
loop PR always carries all four. The same evidence is collected in the run record
(`skills/verify/SKILL.md`). A reviewer that receives a loop PR missing a section
returns `request-changes` before any line-level review (`skills/review/SKILL.md`).

## Tool facts that cost runs

Three of them accounted for roughly a fifth of the failed tool calls in the
2026-10-26 session-mining corpus (10 `git`, 3 `gh-field`, part of the 31
`command-failed`), each one a wasted turn in an otherwise healthy run. Learn them
here instead of rediscovering them per stage:

- **The sandbox clone is shallow (`--depth=1`).** Only the fetched tips exist, so
  `git log --oneline` shows one commit, `git cat-file`/`git show <sha>` fail for any
  other commit, and `git diff origin/main...HEAD` fails with `no merge base` when HEAD
  is a PR head. Ask GitHub instead:
  `gh api "repos/:owner/:repo/commits?path=<p>" -q '.[0]'` for "what last touched this",
  and `gh api "repos/:owner/:repo/contents/<p>?ref=<sha>"` to read a file at a PR head.
- **`authorAssociation` is not a `gh … view --json` field** (not on `gh pr view`, not
  on `gh issue view`, checked on gh 2.102.0). It lives in the REST payload:
  `gh api repos/:owner/:repo/issues/<n> -q .author_association` works for issues and
  PRs alike; `gh pr view <n> --json comments` exposes it per comment. gh prints the
  full supported field list on an unknown field, so a typo is a whole failed call.
- **A non-zero exit is not always a failure.** `grep -c` exits 1 on no match and
  `diff` exits 1 on any difference, so a chained `… && grep -c x file` reports
  "Command exited with code 1" for a command that did its job. Use `|| true`, or
  `grep -c … || echo 0`, when the count is the output rather than a predicate.

## Quick rules

- Loop PR = head branch `loop/<issueNo>-*`, body `Closes #<n>` and
  `loop-task: #<n>`, plus the four contract sections above.
- Don't claim a task whose lock is live; don't fight a live lock.
- No self-merge; no norms-layer edits without a PR; no npm publish by the loop.
- Host changes (`scripts/loop/**`) may arrive as loop PRs like any other change: the
  loop may be the maker and the owner's review is the checker, so a host change is
  not by itself a reason to route a task to `needs-triage`. Review the diff rather
  than the run log — the same PR can edit `gh-check.mjs` and the agent prompts, i.e.
  the machinery that would otherwise corroborate it. What keeps this honest is the
  ruleset, not the loop's restraint: `require_code_owner_review` with
  `.github/CODEOWNERS` owning `*` means only the owner's approval meets the review
  requirement, so the loop cannot merge its own work. `.github/workflows/**` stays
  human-only (next item).
- **`main` is protected by the `Main branch` ruleset**, and that — not a credential
  — is what makes the line above true: every change to `main` must arrive through a
  pull request carrying one approving review, the only bypass actor is the repository
  owner, and the job token has no `administration` scope, so the loop cannot weaken
  the rule. A direct push to `main` is refused for every credential the loop can
  hold. Do not plan around it, and do not try to reproduce it with token scoping: a
  PAT acts as its owner, who *is* the bypass actor. Details and the exact payload:
  `scripts/loop/README.md` § "Branch protection is the gate".
- The job token cannot push changes to `.github/workflows/**` (no `workflows`
  permission exists for `permissions:` to grant). A task that needs one is not
  loop work — route it to `needs-triage`/`ready-for-human`.
