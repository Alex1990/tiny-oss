---
name: review
description: Independent code review of a changeset by two isolated reviewer runs
  (maker/checker separation). Each run applies one distinct lens, produces a
  numbered diff-problem list, and the changeset only passes when both approve.
---
# Double review a changeset

The implementing agent (maker) must not be the only judge. The loop host runs
**two isolated reviewer processes** for `pr-review`: separate `pi` sessions
(`--session-dir`), a different `--model` for the second lens, and a read-only tool
allowlist (`read,grep,find,ls,bash`; no `edit`/`write`). Each run applies exactly one
lens and never sees the other's session or result file; the host merges the two
verdicts only after both finish. Do not try to spawn sub-agents — pi has no such
mechanism, and the isolation above is the host's job, not the reviewer's.

"Read-only" here means no `edit`/`write` tools, not a filesystem sandbox: `bash` is
present because a reviewer needs `git`/`gh` and the check gates, and it can still write
through the shell. A reviewer writes its report and result file with a `bash` heredoc
and keeps every other command read-only.

## 0. PR-contract gate (both lenses, before line-level review)

Read the PR body and confirm it carries the four author sections named in
`docs/norms/ops.md` ("The loop PR contract"): **What/why**, **Proof it works**,
**Risk tier + AI role**, **Review focus**. If any is missing or empty, the verdict is
`request-changes`, recorded as an L1 problem naming the missing sections — do not
reconstruct the intent from the diff and do not start line-level review. The author
owes the reviewer intent, proof, risk and review focus; the reviewer's job is to judge
whether they hold, not to guess them.

Then review the diff against the author's stated intent and proof.

## Test-integrity gate (both lenses, before line-level review)

A green gate proves the tests passed, not that the change is right, and the cheapest
path to green is to change the test. Before line-level review:

- **Reviewer A reads the test changes before the code changes** — a test edit is the
  fastest way to make a red change look green. Both lenses apply the same rule.
- Treat a diff that rewrites, deletes or skips **many** tests as a red flag: read each
  one, compare the new assertion with the old, and require the stated reason.
- Never accept, as the way to a passing gate: a deleted or skipped test, a relaxed
  lint/format/type/coverage or `tsconfig` setting, or an assertion edited to match the
  new behaviour without a stated reason in the PR body. The signer oracles
  (`AGENTS.md` "Hard constraints") are pinned; their expectations are never editable.
- Coverage is not this check: it proves a line ran, not that a test would notice if the
  line were wrong. Mutation testing is the check coverage cannot give.

A changeset that reaches green by weakening the check instead of fixing the behaviour
is `request-changes` (L1), citing this section and the exact rule broken — before
approving the behaviour change it hides.

## Reviewer A — Correctness & regression
- Does the change do what the task state says it should?
- Tests: read the test changes first (test-integrity gate); do new tests fail without
  the change (bug) or cover the feature surface (feature)? Are oracle/signature tests
  still green?
- Edge cases: empty inputs, part boundary, resumable-upload checkpoint,
  non-browser transports, tree-shaking impact (no cross-provider references).
- **New parse/limit/filter paths** (CLI args, page walks, response parsing): name the
  input that breaks the new path — a value-less flag, an empty page, an oversize or
  partial payload, a non-zero exit from a chained command — and check it is handled
  or disclosed. This was the single largest problem type in the first transcribed
  review window (7 of 25 findings, `state/metrics/review-problems.jsonl`).

## Reviewer B — Standards, safety & maintainability
- Conforms to AGENTS.md architecture & hard constraints (signer oracle pinning,
  self-contained entries).
- **Re-run the two or three commands quoted under "Proof it works"** and compare the
  numbers with the body. A proof number that no longer reproduces at the reviewed head
  is a finding (L2 when it is the change's headline evidence, L3 when it understates).
  Stale or unreproducible proof was one of three tied types in the first transcribed
  window (4 of 25 findings).
- Docs updated where behavior/options changed (README/API/UPGRADING).
- No secrets, no dangerous patterns, no silent behavior changes.
- Naming/types consistent with `src/types.ts` conventions.

## Output (each reviewer)
- Verdict: `approve` | `request-changes`
- Numbered problems: `[L<severity>] file:line — problem — suggested fix`
- Severity: L1 must-fix / L2 should-fix / L3 nit
- Put the problem list in the result file's `comment` field; the host copies it into
  the PR comment.
- **Append every problem to `state/metrics/review-problems.jsonl`**, one JSON object per
  line, in one `cat >> … <<'EOF'` write (the two reviewer processes run in parallel and
  a per-line append is the only safe shape):

  ```json
  {"at":"<ISO>","runId":"r-…","pr":82,"lens":"a","severity":"L1",
   "type":"edge-case|proof-drift|semantics|docs-drift|disclosure|units|redaction|coverage|gate-scope",
   "file":"scripts/loop/x.mjs:12","summary":"one line, the same words as the finding"}
  ```

  The verdict is ephemeral (the PR closes, the label moves on); this file is the only
  durable record of what the reviews actually catch, and the weekly retro turns its
  top types into checks. L3s are recorded too — they are what shows a lens is awake.

## Resolution (the host, after both runs)
- Merge the two verdicts: both `approve` → `autoReview: pass` in the run record
  (outcome `accepted`); otherwise the PR carries both reviewers' problems and the
  task stays un-merged (outcome `rejected`).
- A reviewer that produced no verdict is **never** counted as approval: a transient
  failure returns the task to `retry`, anything else goes to the human inbox
  (`failed`).
- The maker fixes every L1 and L2 problem (L3 optional), re-runs `verify`, and the
  change is re-pushed; if a reviewer problem is deliberately rejected, the rejection
  must be recorded with a reason in the PR body.

## Done when
- The PR-contract gate passed: the body carried all four author sections (a missing
  one was a `request-changes` finding, never skipped in favour of line-level review).
- The test-integrity gate passed: the test diff was read before the code diff, and no
  test was deleted/skipped and no assertion or gate config was weakened — or that was
  the `request-changes` finding, with the rule cited in the review output.
- Both reviewer runs issued a verdict into their own session and result file; all
  L1/L2 problems resolved or explicitly declined with reasons; `verify` gates green;
  verdict recorded in the run log.
- Every problem the review found is appended to `state/metrics/review-problems.jsonl`
  (`severity` + `type` + `file` at minimum): the findings survive the PR, which is the
  only way a later retro can tell which types keep recurring.
