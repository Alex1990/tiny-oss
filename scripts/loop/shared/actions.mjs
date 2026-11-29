/**
 * Loop action planning/execution — split out of `state.mjs` so it can be imported by
 * specs that run in the repo's browser test environment.
 *
 * `state.mjs` imports `node:fs`/`node:path` at module scope, so any spec that imports
 * it fails under `vitest run --browser.headless` ("Module \"node:fs\" has been
 * externalized for browser compatibility"). CI's Test job runs exactly that command,
 * so host-logic specs must reach a module with no node builtins at import time —
 * `test/loop-proposals.spec.ts` is the case that forced this split (retro 2026-11-09).
 *
 * Everything here is pure planning plus one injected-executor write path:
 * `applyActions` takes `exec` from its caller (the host passes `spawnSync`), so this
 * module never imports a node builtin itself.
 */

/** Five canonical role labels (triage-labels.md): mutually exclusive, never stacked. */
export const ROLE_LABELS = ['needs-triage', 'needs-info', 'ready-for-agent', 'ready-for-human', 'wontfix'];

/**
 * A system-level run's one GitHub write: file a single proposal issue.
 *
 * `sweep`, `retro-scheduled` and `retro-immediate` have no task id, so `planActions`
 * returns `[]` for them and every finding they make can only be written under
 * `state/` — a staging area nobody merges. The observable cost: no change to `main`
 * between 2026-10-21 and 2026-11-02 while eight proposal patches, three
 * ready-to-file issue bodies and three open items piled up (`state/ANOMALIES.md` §16c).
 *
 * So a system-level stage may file exactly **one** issue, from its result file
 * (`proposal: { title, body }`), which is the write that turns "the loop found
 * something" into "the inbox has it". The constraints are what keep that honest:
 *
 * - **The label is forced.** `needs-triage` is the inbox, never `ready-for-agent`:
 *   the loop must not be able to file work it may then claim and implement itself
 *   (maker/checker separation).
 * - **The body has a floor** (`PROPOSAL_MIN_BODY`): a one-liner would let a run push
 *   raw model output into the tracker with no evidence next to it.
 * - **One per run**, so the write rate is bounded by the schedule, not by the model.
 * - **Idempotent**: an open issue with the same title counts as already filed.
 *
 * Pure function — `applyActions` performs the write, `entry.mjs` `validateProposal`
 * refuses a malformed one before the run is recorded.
 */
export const PROPOSAL_STAGES = ['sweep', 'retro-scheduled', 'retro-immediate'];
export const PROPOSAL_LABEL = 'needs-triage';
export const PROPOSAL_MIN_BODY = 200;

export function planProposalIssue(proposal, { repo, stage, runId } = {}) {
  if (!repo || !PROPOSAL_STAGES.includes(stage)) return [];
  if (!proposal || typeof proposal !== 'object') return [];
  const title = String(proposal.title ?? '').trim().replace(/\s+/g, ' ');
  const body = String(proposal.body ?? '').trim();
  if (!title || title.length > 120) return [];
  if (body.length < PROPOSAL_MIN_BODY) return [];
  return [{
    kind: 'issue-create',
    repo,
    title,
    // Forced, not agent-supplied: a proposal must never be claimable by the loop.
    labels: [PROPOSAL_LABEL],
    body: `${body}\n\n---\nloop-proposal: ${stage} · run: ${runId ?? 'unknown'}`
      + ' · filed by a system-level loop run (no task); triage decides what happens next\n',
  }];
}

/** Human-readable description, used by report-mode reports and the Step Summary. */
export function describeActions(actions) {
  return actions.map((a) => {
    if (a.kind === 'label') {
      return `label #${a.number}: +${a.label}${a.stripRoles ? ' (remove other role labels)' : ''}`;
    }
    if (a.kind === 'push') return `push branch ${a.branch}${a.base ? ` (base ${a.base})` : ''}`;
    if (a.kind === 'pr-create') {
      return `open PR: ${a.branch} → ${a.base ?? 'default'} — ${firstLine(a.title)}`;
    }
    if (a.kind === 'issue-create') {
      return `open issue "${firstLine(a.title)}" (+label ${(a.labels ?? []).join(',')})`;
    }
    if (a.kind === 'close') return `close #${a.number} (comment: ${firstLine(a.body)})`;
    return `comment #${a.number}: ${firstLine(a.body)}`;
  });
}

const firstLine = (s) => String(s ?? '').split('\n')[0].slice(0, 120);

/** Never let a credential reach a log: git/gh stderr can echo what we passed them. */
const redact = (s) => String(s ?? '')
  .replace(/(x-access-token:)[A-Za-z0-9_-]+/g, '$1***')
  .replace(/\b(gh[pousr]_)[A-Za-z0-9]{8,}/g, '$1***');

/**
 * Execute write actions (only called on the auto / dry-run path). Failures only
 * warn; local state is never rolled back.
 *
 * This is the only place the loop writes to GitHub, and it runs in the host's own
 * process — a division of labour, not a permission boundary: host and agent share the
 * job token, and what actually bounds the loop is the `Main branch` ruleset (every
 * change through a reviewed PR). The host still owns the writes so that they come
 * from the agent's *result file*, in one place that can enforce the branch-name,
 * clean-tree and PR-marker rules. A failed `push`/`pr-create` aborts the rest of the
 * chain instead of labelling a PR that does not exist.
 */
export function applyActions(actions, {
  log = console.log, warn = console.warn, cwd = '.', exec = null,
} = {}) {
  if (typeof exec !== 'function') {
    throw new TypeError('applyActions requires an injected `exec` (the host passes spawnSync)');
  }
  const applied = [];
  let aborted = null;
  for (const a of actions) {
    if (aborted) {
      warn(`[loop] warn: skipping ${a.kind} — ${aborted} failed`);
      continue;
    }
    const gh = (args) => exec('gh', args, { encoding: 'utf8' });
    const sub = a.gh ?? 'issue'; // PRs go to gh pr, issues to gh issue
    if (a.kind === 'push') {
      // The job token. It is the only credential in the system, and it is deliberately
      // *not* what bounds the loop: the `Main branch` ruleset refuses any push to a
      // protected ref that is not part of a reviewed pull request, whichever token
      // performs it. This check stays because the host pushes exactly one ref shape.
      const token = process.env.GH_TOKEN;
      if (!token) {
        warn('[loop] warn: the host has no GitHub credential (GH_TOKEN unset) — cannot push.'
          + ' On Actions this is `github.token`; locally, export GH_TOKEN (e.g.'
          + ' `GH_TOKEN=$(gh auth token)`).');
        aborted = 'push';
        continue;
      }
      if (!LOOP_BRANCH_RE.test(a.branch)) {
        warn(`[loop] warn: refusing to push "${a.branch}" — the host only ever pushes`
          + ' branches matching loop/<issueNo>-<slug> (ops.md)');
        aborted = 'push';
        continue;
      }
      const dirty = exec('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' });
      if (dirty.status !== 0) {
        warn(`[loop] warn: git status failed in ${cwd}: ${redact(dirty.stderr)}`);
        aborted = 'push';
        continue;
      }
      if (dirty.stdout.trim()) {
        warn('[loop] warn: the working tree is dirty — the agent left work uncommitted, so the'
          + ' branch would not carry it and the PR would ship an incomplete diff; refusing to'
          + ' push (the uncommitted work is lost with the checkout, which is why this fails'
          + ' loudly instead of opening a hollow PR)');
        aborted = 'push';
        continue;
      }
      // `http.<url>.extraheader` keeps the token out of argv and out of any URL git
      // might echo back in an error message.
      const header = 'Authorization: Basic '
        + Buffer.from(`x-access-token:${token}`).toString('base64');
      const r = exec('git', [
        '-c', `http.https://github.com/.extraheader=${header}`,
        'push', `https://github.com/${a.repo}.git`, `HEAD:refs/heads/${a.branch}`,
      ], { cwd, encoding: 'utf8' });
      if (r.status !== 0) {
        const err = redact(r.stderr);
        warn(`[loop] warn: push ${a.branch} failed: ${err}`);
        if (/workflow.*permission|refusing to allow/i.test(err)) {
          warn('[loop] warn: the commit touches `.github/workflows/**`, which the job token'
            + ' can never push (a `permissions:` block cannot grant the `workflows`'
            + ' permission, and a PAT would carry the owner\'s ruleset bypass — see'
            + ' "Branch protection is the gate" in scripts/loop/README.md). This task cannot'
            + ' be completed by the loop: report it for a human instead of retrying.');
        }
        aborted = 'push';
      } else { log(`[loop] git: pushed ${a.branch}`); applied.push(a); }
    } else if (a.kind === 'pr-create') {
      const args = ['pr', 'create', '-R', a.repo, '--head', a.branch,
        '--title', a.title, '--body', a.body];
      if (a.base) args.push('--base', a.base);
      const r = gh(args);
      if (r.status !== 0) {
        warn(`[loop] warn: opening a PR for ${a.branch} failed: ${redact(r.stderr)}`);
        aborted = 'pr-create';
      } else {
        // `gh pr create` prints the new PR's URL (and does not support --json).
        const n = Number((/\/pull\/(\d+)/.exec(r.stdout ?? '') ?? [])[1]);
        log(`[loop] gh: opened PR${Number.isInteger(n) ? ` #${n}` : ''} from ${a.branch}`);
        applied.push({ ...a, prNumber: Number.isInteger(n) ? n : null });
      }
    } else if (a.kind === 'issue-create') {
      // Idempotency: two runs must not file the same finding twice (a retried run, or
      // a weekly retro re-deriving last week's proposal). Titles are compared exactly
      // after normalising whitespace; `--search` only narrows the candidate list.
      const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
      const q = String(a.title).replace(/["]/g, '').slice(0, 100);
      const dup = gh(['issue', 'list', '-R', a.repo, '--state', 'open', '--limit', '30',
        '--search', `in:title "${q}"`, '--json', 'number,title']);
      let already = null;
      if (dup.status === 0) {
        try {
          const rows = JSON.parse(dup.stdout || '[]');
          already = rows.find((r) => norm(r.title) === norm(a.title)) ?? null;
        } catch { already = null; }
      }
      if (already) {
        warn(`[loop] skip issue-create: "${a.title}" is already open as #${already.number}`);
        applied.push({ ...a, skipped: 'duplicate', number: already.number });
        continue;
      }
      const args = ['issue', 'create', '-R', a.repo, '--title', a.title, '--body', a.body];
      for (const l of a.labels ?? []) args.push('--label', l);
      const r = gh(args);
      if (r.status !== 0) {
        warn(`[loop] warn: filing the proposal issue failed: ${redact(r.stderr)}`);
      } else {
        const n = Number((/\/issues\/(\d+)/.exec(r.stdout ?? '') ?? [])[1]);
        log(`[loop] gh: opened proposal issue${Number.isInteger(n) ? ` #${n}` : ''}`);
        applied.push({ ...a, number: Number.isInteger(n) ? n : null });
      }
    } else if (a.kind === 'label') {
      let stale = [];
      if (a.stripRoles) {
        const cur = gh([sub, 'view', String(a.number), '-R', a.repo, '--json', 'labels', '-q', '.labels[].name']);
        stale = cur.status === 0
          ? cur.stdout.trim().split('\n').filter(Boolean).filter((l) => ROLE_LABELS.includes(l) && l !== a.label)
          : [];
      }
      const args = [sub, 'edit', String(a.number), '-R', a.repo, '--add-label', a.label];
      for (const st of stale) args.push('--remove-label', st);
      const r = gh(args);
      if (r.status !== 0) warn(`[loop] warn: label ${a.label} failed: ${(r.stderr || '').trim()}`);
      else { log(`[loop] gh: #${a.number} +label ${a.label}${stale.length ? `, -label ${stale.join(', ')}` : ''}`); applied.push(a); }
    } else if (a.kind === 'close') {
      const r = gh([sub, 'close', String(a.number), '-R', a.repo, '--comment', a.body]);
      if (r.status !== 0) warn(`[loop] warn: close #${a.number} failed: `
        + `${(r.stderr || '').trim()}`);
      else { log(`[loop] gh: #${a.number} closed with comment`); applied.push(a); }
    } else if (a.kind === 'comment') {
      const r = gh([sub, 'comment', String(a.number), '-R', a.repo, '--body', a.body]);
      if (r.status !== 0) warn(`[loop] warn: comment #${a.number} failed: `
        + `${(r.stderr || '').trim()}`);
      else { log(`[loop] gh: #${a.number} commented`); applied.push(a); }
    }
  }
  return applied;
}
