/**
 * Acceptance-ledger enrichment (#109).
 *
 * `route.mjs` builds the row inside a pure router, so all it can know is that a
 * PR merged — it writes `accepted: merged`. That makes "merged after the gate
 * approved" and "merged over the gate" the same row, and the retro's headline
 * auto-acceptance rate reports 100% for a PR its own reviewers rejected.
 *
 * The judgement already exists three minutes earlier: the pr-review run stores
 * it on the PR task (`decision.verdict`) and the reviewers append their findings
 * to `review-problems.jsonl`. `handleMetrics` holds that state and calls this
 * module; the classification stays pure so CI's browser-mode test job can load
 * it — `shared/state.mjs` imports `node:fs` and cannot.
 *
 * Historical rows are never backfilled: their task files still hold every
 * verdict, and rewriting the ledger would turn "unverified" into "approved".
 */

export const VERDICT_APPROVE = 'approve';
export const VERDICT_REQUEST_CHANGES = 'request-changes';

/**
 * Attach the PR task's gate verdict and the PR's review-problem count.
 *
 * A missing task or decision leaves `verdict: null`, which `acceptanceClass`
 * treats as unverified — never as approval. Returns a new object; neither the
 * caller's row nor the task is mutated.
 *
 * @param {object} row acceptance row (event / taskId / pr / ...)
 * @param {{task?: object|null, problems?: object[]}} ctx
 * @returns {object}
 */
export function enrichAcceptanceRow(row, { task = null, problems = [] } = {}) {
  const verdict = task?.decision?.verdict ?? null;
  const pr = row?.pr;
  const reviewProblems = pr == null
    ? 0
    : problems.filter((p) => String(p?.pr) === String(pr)).length;
  return { ...row, verdict, reviewProblems };
}

/**
 * The metric split `docs/norms/ops.md` defines.
 *
 * - `merged` + `approve` → gate-approved: the merge agrees with the review.
 * - `merged` + `request-changes` → merged-over-gate: the review said no and the
 *   merge happened anyway. This is the number #109 exists to make visible.
 * - `merged` + no verdict → unverified (rows written before 2026-11-30).
 * - anything else → null (closed-unmerged / released are not gate events).
 *
 * @param {object} row
 * @returns {'gate-approved'|'merged-over-gate'|'unverified'|null}
 */
export function acceptanceClass(row) {
  if (!row || row.event !== 'merged') return null;
  if (row.verdict === VERDICT_APPROVE) return 'gate-approved';
  if (row.verdict === VERDICT_REQUEST_CHANGES) return 'merged-over-gate';
  return 'unverified';
}
