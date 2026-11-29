/**
 * Failure classification — split out of `agent.mjs` so a spec can import it.
 *
 * `agent.mjs` imports `node:child_process` at module scope, so any spec that imports it
 * fails under `vitest run --browser.headless` ("externalized for browser
 * compatibility"), which is exactly what CI's Test job runs. Same reason as
 * `shared/actions.mjs` (retro 2026-11-09): host logic that needs a test lives in a module
 * with no node builtin at import time. `agent.mjs` re-exports this, so the host's call
 * sites did not move.
 */

/**
 * Failure classification (Q6 decision): machine failure → retry; agent-judged failure →
 * inbox; unclear → retry conservatively.
 * The inbox is for humans and must not be flooded by provider flakiness (otherwise the
 * human-intervention rate loses meaning).
 * Exit codes follow the run contract: 0 done / 1 failed→inbox / 2 abort / 3 retry suggested.
 */
export function classify({ code, signal, stderr, timedOut, stopReason }) {
  if (timedOut) return { exit: 2, kind: 'abort', reason: 'run timed out and was aborted' };
  if (code === 0) {
    // Exit 0 with a provider-aborted last turn is the observed half-write shape: the
    // agent stops mid-run (`finish_reason: content_filter`) and no result file is
    // written, so the host synthesises the end row from the exit code. Before this
    // check `r-20261118-113953-r5s4` was recorded as `retry` after having already
    // rewritten the anomaly ledger's header and Open-items table (ANOMALIES §35, row 8):
    // the partial write was neither counted as a failure nor visible to the next sweep.
    // A missing result file is decided by the caller; this only stops the exit code
    // from overriding a stop reason we actually saw.
    if (stopReason === 'error' || stopReason === 'aborted') {
      return {
        exit: 1, kind: 'failed',
        reason: `pi exited 0 but the last turn ended stopReason=${stopReason} → treat as failed, not ok`,
      };
    }
    return { exit: 0, kind: 'ok', reason: 'pi exited normally' };
  }
  if (code === 143 || code === 129 || signal) {
    return { exit: 2, kind: 'abort', reason: `terminated by signal (${signal ?? code})` };
  }
  if (code === -1) {
    return { exit: 3, kind: 'retry', reason: 'pi failed to start (install/path problem)' };
  }
  const s = String(stderr ?? '');
  // Credential/config failures (missing key, invalid key, pi resolved no model): these are
  // host configuration problems, not task problems, and must never push a task into the
  // human inbox — observed: pi prints "No models available" when there is no key.
  if (/no models? available|no model resolved|use \/login|api key|unauthorized|forbidden|401|403|invalid.*(token|key)|not authenticated/i.test(s)) {
    return {
      exit: 3, kind: 'retry',
      reason: 'engine credential/config not ready → retry (check secrets)',
    };
  }
  if (/rate.?limit|429|timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|socket hang up|502|503|504|overloaded|capacity/i.test(s)) {
    return { exit: 3, kind: 'retry', reason: 'suspected transient provider/network flake → retry' };
  }
  if (stopReason === 'error' || stopReason === 'aborted') {
    return { exit: 1, kind: 'failed', reason: `agent stopReason=${stopReason} → to inbox` };
  }
  return {
    exit: 3, kind: 'retry',
    reason: `exit code ${code} unclassifiable → retry conservatively`,
  };
}
