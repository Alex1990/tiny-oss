---
name: retro
description: Self-improvement loop. Immediate mode: after a rejection, review
  failure, or incident, diagnose the single case and propose rules/skill changes.
  Scheduled mode: aggregate metrics (acceptance rates, human-intervention rate,
  tokens, duration), attribute trends, and propose process changes. All outputs
  are proposals — humans merge them.
---
# Retrospective

## Immediate mode (event: rejected / review-failed / incident)
Trigger: a task the loop produced was rejected or badly failed.
1. Reconstruct: run records (`runs/`), the task file, review problems, the
   human's actual rejection reason on the PR/issue.
2. Five whys toward one of: missing rule / tool gap / bad spec input /
   context failure / model limitation.
3. Produce ONE concrete proposal:
   - a new or amended rule → AGENTS.md/docs/ops.md change, or
   - a new check in an existing skill, or
   - a note that this task class should route to `needs-triage` instead.
4. Open a PR (or draft PR) with the proposal + the case study link. Never merge
   it yourself.

## Scheduled mode (timer, e.g. weekly)
0. Read the session mining report for this run
   (`state/reports/<runId>.sessions.md`), which `entry.mjs` produces from the last
   `loop-sessions-*` artifacts before you start. It is the evidence base for this
   stage: processed tokens, engine faults, failed tool calls by class, retry loops,
   and skills the opening ritual names but the repo lacks. If the prompt says the
   report is unavailable, try `pnpm loop:sessions --limit 50 --out /tmp/sessions.md`;
   if that fails too, state in the report that the transcripts were not consumed —
   never present an unread corpus as "no signals".

### Stale outbox patches (before anything else)
An outbox patch is a delivery mechanism, and one that nothing applies is a defect in the
loop — not a finding. Three weekly retros staged `state/escalations/outbox-bundle-*`
(2026-11-02, -11-09, -11-16) and none was applied, because a system-level run has no task
to open a PR from; the inventory kept growing while `main` did not move (issue #99). So
this check runs first — before the no-delta short-circuit and before step 4's levers —
and it takes the run's single proposal issue ahead of any other candidate:

1. List the patches and read their age off the filename (`<topic>-YYYY-MM-DD.patch`); a
   patch without a date is skipped, never guessed from mtime.
2. A patch is **live** only if `git apply --check state/escalations/<name>.patch` passes
   at HEAD **and** `state/escalations/README.md` does not mark it superseded, rotted or
   a post-bundle delta (§0b/§3). A bundle that a newer bundle already contains is
   history, not a delivery candidate.
3. If a live patch is **older than 14 days**, file this run's one proposal issue about
   the **oldest** of them (`proposal: { title, body }` in the result file → a forced
   `needs-triage` issue, `docs/norms/ops.md` "Where a system-level finding goes"). The
   body names the artifact path, its age, the exact `git apply --check` result, what it
   fixes in one paragraph, and the human action it needs — including any part only a
   human can do (a `.github/workflows/**` hunk the job token cannot push). Keep the
   title stable (patch name + "older than 14 days"), with no date or age in it, so the
   host's duplicate check treats the next sweep's filing as already done.
4. Otherwise carry the patch forward and state its age in the report, so the next run
   sees it crossing the line.

A filed proposal does not retire the artifact — only a merge does. Never delete or
rewrite a staged patch to "resolve" it; the state layer is append-only and the next
sweep re-measures applicability anyway.

### No-delta mode (after the stale-outbox check)
1. Compute a **delta fingerprint** and compare it with the `fingerprint` recorded by
   the previous `state/metrics/retro-*.json`: `head`, `originMain`, the open issue/PR
   numbers with their `updatedAt`, task-status counts, and the `acceptance.jsonl` row
   count — plus the window's **task-bearing** movement, which is what "delta" means for
   this stage: whether any `triage`/`bugfix`/`feature`/`pr-review`/`deps`/`security`
   run started, and whether `acceptance.jsonl` gained a row (2026-11-23 amendment).
   A week in which the only commit is a human's dependency-merge (Dependabot or the
   owner) and no task-bearing run happened is **not** a week the loop learned anything,
   even though `head` moved: the 2026-11-17 → 2026-11-23 window was exactly that shape
   — one merge (#97), zero triage/feature/pr-review runs, zero new acceptance rows — and
   it cost a full retro on top of seven sweeps that had already re-derived the same
   state (§41e of `state/ANOMALIES.md`).
2. If nothing task-bearing moved — `git log --format=%h --no-merges <prevHead>..HEAD` is
   empty, no task-bearing run started, no acceptance row was added, and the open items
   only shrank by merges/closures the dispatcher already recorded — run in **no-delta
   mode**:
   - re-verify only what is cheap and deterministic — every staged escalation patch
     still `git apply --check`s, the defects named in `state/ANOMALIES.md` still exist
     at HEAD, `npx oxlint scripts/loop` is unchanged — and record this week's run and
     token delta;
   - repeat the carried-forward proposals with a pointer to the previous retro instead
     of re-deriving them, and write no new proposal — unless the stale-outbox check
     above already claimed this run's one issue slot;
   - report that the week had no delta, then skip to step 5.
   Fail open: if the fingerprint is missing or cannot be computed (no previous retro,
   `gh` unavailable, a different run store), or if any non-merge commit, task-bearing
   run, acceptance row, issue/PR edit, task transition or review happened, run the full
   retro below. No-delta mode must never suppress a week in which anything moved; a merge
   alone is the one thing it may ignore, because a merge is the *end* of the loop's work,
   not new work for it.

### Full retro
1. Read `state/metrics/acceptance.jsonl`, `state/metrics/review-problems.jsonl` (one
   JSON row per review finding; absent until the first review writes it — say so, do
   not present an empty taxonomy as "no problems") and the end rows of `runs/*.jsonl`.
2. Compute: auto-acceptance rate (merged+released / PR-producing tasks) and
   human-intervention rate (needs-triage/needs-info/ready-for-human / triaged),
   plus token/duration medians per stage and per failure class. Use the mining
   report's processed-token totals for cost: a run `end` row's `tokens` is the final
   context size, not the tokens processed. Also group the review findings by
   `type` × `severity` and name the top two types with their counts.
3. Attribute each trend change to: spec-input quality, triage verdict accuracy,
   verify/review misses, memory hygiene, model behavior — and to a **session
   signal**. Every signal the mining report lists must become a proposal or be
   dismissed with a stated reason; a signal carried across two retros without either
   is an unresolved escalation, not a finding.
4. Apply the four levers (each as a proposal PR, one per topic):
   - failure postmortem → rule/skill amendments (as in immediate mode)
   - trend attribution → flow changes (route harder classes to needs-triage,
     change gate order, revise review lenses)
   - review-problem taxonomy → top-N problem types get dedicated checks
   - memory/token hygiene → prune state files, promote high-frequency
     knowledge to the norms layer, shrink run context; a repeated failing tool
     command or a missing skill file is a tooling fix, not a prompt hint
5. Report the metrics in the PR bodies and in SUMMARY.md.
6. Record the run in `state/ANOMALIES.md` through the helper, never with an
   anchored `edit`: `node scripts/loop/anomaly.mjs --updated … --note-file …
   --section-file …` (flags: `skills/sweep/SKILL.md` step 6). The ledger is
   ~2 500 lines and every sweep reads it in full. `edit-mismatch` was the largest
   tool-failure class in the corpus for two windows running (12 failures / 11
   sessions, all on this file, as of 2026-11-02; still 10 / 10 as of 2026-11-09,
   whose mining report names a host file rather than the ledger as its example), so
   re-typing an anchor here is a tooling problem, not a prompt hint.

## Done when
- Every actionable insight became a proposal PR with evidence; no rule changed
  without human merge; metrics reported.
- Every signal in the mining report is either a proposal or an explicitly
  dismissed finding — none silently dropped, none carried twice without an
  escalation.
- Any outbox patch that is live and older than 14 days is this run's proposal
  issue, or is reported with its age; no patch is dropped from the inventory.
