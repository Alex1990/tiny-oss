/**
 * tiny-oss Loop state-layer primitives — shared by the local host `run.mjs` and
 * the Actions orchestrator `run-stage.mjs`.
 * Single-writer principle: both entry points touch `state/` only through this module,
 * so the two implementations cannot drift (#33 during A0 was manual drift).
 *
 * schema: task files / run rows / locks / SUMMARY — see scripts/loop/README.md;
 * state machine + dual metrics: docs/norms/ops.md, docs/norms/triage-labels.md.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/* ------------------------------------------------------------ domain constants */

/**
 * Terminal task states (ops.md state machine). Single definition on purpose:
 * this list used to be written out inline in several places, and duplicated
 * lists are how this codebase drifts.
 */
export const TERMINAL_STATUSES = ['accepted', 'rejected', 'closed'];

/** outcome → task terminal status + label to apply (ops.md "Labels → task state"). */
export const OUTCOME_MAP = {
  'triaged':      { status: 'ready',         label: 'ready-for-agent' },
  'needs-info':   { status: 'waiting-info',  label: 'needs-info' },
  'needs-triage': { status: 'waiting-human', label: 'needs-triage' },
  'pr-opened':    { status: 'waiting-merge', label: 'ready-for-human' },
  'closed':       { status: 'closed',        label: null },
  'rejected':     { status: 'rejected',      label: null },
  'accepted':     { status: 'accepted',      label: null },
  'failed':       { status: 'waiting-human', label: 'needs-triage' },
  // Host extension (not in the ops.md outcome table): transient provider/network
  // failures return the task to claimable, not the inbox (the inbox is for humans; exit 3).
  'retry':        { status: 'ready',         label: 'ready-for-agent' },
};

/** stage → whitelist of allowed successful outcomes (D5 guard); others allow all. */
const COMMON_OUTCOMES = ['failed', 'rejected', 'accepted', 'retry'];

/**
 * System-level run (sweep / retro / release precheck) outcomes — they only record
 * "how this round went" and map to no task status.
 *
 * Why task outcomes cannot be reused: `closed` means "closed outright, not part
 * of the acceptance denominator". A system-level run recording `closed` would
 * make retro count sweep/retro runs as closed tasks, skewing the dual-metric.
 */
export const SYSTEM_OUTCOMES = ['completed', 'failed', 'retry', 'aborted'];

export const STAGE_OUTCOMES = {
  triage: ['triaged', 'needs-info', 'needs-triage', 'closed'],
  bugfix: ['pr-opened'],
  feature: ['pr-opened'],
  deps: ['pr-opened', 'needs-triage'],
  security: ['pr-opened', 'needs-triage'],
};

export function outcomeAllowed(stage, outcome) {
  const extra = STAGE_OUTCOMES[stage];
  if (!extra) return true;
  return COMMON_OUTCOMES.includes(outcome) || extra.includes(outcome);
}

export function allowedOutcomes(stage) {
  return [...COMMON_OUTCOMES, ...(STAGE_OUTCOMES[stage] ?? [])];
}

/* ---------------------------------------------------------------- clock */

const pad = (n) => String(n).padStart(2, '0');

export const nowIso = () => new Date().toISOString();
export const rand4 = () => Math.random().toString(36).slice(2, 6).padEnd(4, '0');

export const newRunId = () => {
  const d = new Date();
  return `r-${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`
    + `-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}-${rand4()}`;
};

/* ------------------------------------------------------------ state-layer paths */

/**
 * Build a state-layer handle. `stateRoot` defaults to `<repoRoot>/state`; override
 * it with `STATE_DIR` (job workdir on the runner, repo root locally).
 */
export function makeState(repoRoot) {
  const root = process.env.STATE_DIR ? path.resolve(process.env.STATE_DIR) : path.join(repoRoot, 'state');
  const d = (k) => path.join(root, k);
  return {
    root,
    tasksDir: d('tasks'),
    runsDir: d('runs'),
    locksDir: d('locks'),
    metricsDir: d('metrics'),
    reportsDir: d('reports'),
    summaryFile: path.join(root, 'SUMMARY.md'),
    acceptanceFile: path.join(d('metrics'), 'acceptance.jsonl'),
    reviewProblemsFile: path.join(d('metrics'), 'review-problems.jsonl'),
    taskFile: (id) => path.join(d('tasks'), `${id}.json`),
    runFile: (rid) => path.join(d('runs'), `${rid}.jsonl`),
    lockFile: (id, stage) => path.join(d('locks'), `${id}-${stage}.lock`),
  };
}

export async function ensureDirs(s) {
  await Promise.all(
    [s.tasksDir, s.runsDir, s.locksDir, s.metricsDir, s.reportsDir]
      .map((p) => fs.mkdir(p, { recursive: true })),
  );
}

/* --------------------------------------------------------------- file IO */

export async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

export async function writeJson(file, obj) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

export async function readJsonl(file) {
  try {
    const raw = await fs.readFile(file, 'utf8');
    return raw.trim() ? raw.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

async function appendJsonl(file, row) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, JSON.stringify(row) + '\n', 'utf8');
}

export const appendRunRow = (s, rid, row) => appendJsonl(s.runFile(rid), row);
export const readRunLines = (s, rid) => readJsonl(s.runFile(rid));

/* ------------------------------------------------------------ task operations */

export async function listTasks(s) {
  const files = (await fs.readdir(s.tasksDir).catch(() => [])).filter((f) => f.endsWith('.json'));
  const out = [];
  for (const f of files) {
    const t = await readJson(path.join(s.tasksDir, f));
    if (t) out.push(t);
  }
  return out;
}

export async function loadTask(s, id) {
  const t = await readJson(s.taskFile(id));
  if (!t) throw new Error(`task #${id} not found (${s.taskFile(id)})`);
  return t;
}

export async function saveTask(s, t) {
  t.updatedAt = nowIso();
  await writeJson(s.taskFile(t.id), t);
}

/** Next local task id: max numeric filename + 1; empty dir starts at 9000 (skips GH ids). */
export async function nextTaskId(s) {
  const files = await fs.readdir(s.tasksDir).catch(() => []);
  const nums = files.map((f) => /^(\d+)\.json$/.exec(f)?.[1]).filter(Boolean).map(Number);
  return nums.length ? Math.max(...nums) + 1 : 9000;
}

/* ------------------------------------------------------------------ locks */

/**
 * In the fully-hosted form, mutual exclusion comes from the workflow `concurrency`;
 * the lock file degrades to a record and a guard.
 */
export const lockExpired = (lockedBy) =>
  !lockedBy || Date.now() - Date.parse(lockedBy.since) > (lockedBy.ttl || 3600) * 1000;

export async function acquireLock(s, t, stage, rid) {
  const at = nowIso();
  const lock = { runId: rid, taskId: t.id, since: at, ttl: 3600 };
  t.status = 'processing';
  t.stage = stage;
  t.lockedBy = lock;
  t.runs.push(rid);
  t.timeline.push({ at, event: 'claimed', by: rid, detail: `stage=${stage}` });
  await saveTask(s, t);
  await writeJson(s.lockFile(t.id, stage), lock);
}

export async function releaseLock(s, t, stage) {
  await fs.rm(s.lockFile(t.id, stage), { force: true });
}

/* -------------------------------------------------------------- acceptance writes */

const acceptanceKey = (r) => `${r.taskId}|${r.event}|${r.pr ?? ''}`;

/**
 * Append an acceptance event; skipped when the same `taskId+event+pr` already
 * exists (idempotent). Writer = the workflow job (agents never write); sweep
 * corrections carry `sweep-corrected`. Returns true when a row was actually written.
 */
export async function appendAcceptance(s, row) {
  const existing = await readJsonl(s.acceptanceFile);
  if (existing.some((r) => acceptanceKey(r) === acceptanceKey(row))) return false;
  await appendJsonl(s.acceptanceFile, row);
  return true;
}

/**
 * Move a task to a terminal state in response to a GitHub gate event.
 *
 * ops.md defines `waiting-merge → accepted (merged) / rejected (closed-unmerged)`,
 * and GitHub is the source of truth for "a human accepted or rejected this".
 * Nothing else in the host performed that transition: the router recorded the
 * acceptance row and left the task sitting in `waiting-merge` forever, where it
 * kept showing up under "Awaiting human merge" and no sweep could correct it
 * (sweep reconciles by listing *open* GitHub items, which cannot see this
 * direction). A loop PR merged with nobody watching would strand its task.
 *
 * Idempotent on the task's own state rather than on the acceptance row: if the
 * process dies between writing the row and the transition, a repeated event
 * still repairs the task.
 *
 * @returns {{task: object|null, changed: boolean, from?: string, reason?: string}}
 */
export async function markTaskTerminal(s, taskId, to, { event, detail, by = 'workflow' } = {}) {
  if (!TERMINAL_STATUSES.includes(to)) {
    throw new Error(`markTaskTerminal: ${to} is not terminal (expected one of ${TERMINAL_STATUSES.join(', ')})`);
  }
  const t = await readJson(s.taskFile(taskId));
  if (!t) return { task: null, changed: false, reason: `task #${taskId} does not exist` };
  if (TERMINAL_STATUSES.includes(t.status)) {
    return { task: t, changed: false, reason: `already ${t.status}` };
  }
  const from = t.status;
  t.status = to;
  t.labels = []; // terminal states carry no role label
  t.timeline.push({
    at: nowIso(),
    event,
    by,
    detail: `${detail}${from === 'waiting-merge' ? '' : ` (was ${from})`}`,
  });
  await saveTask(s, t);
  return { task: t, changed: true, from };
}

/** The router's gate events → the terminal state they imply. */
export const GATE_TRANSITIONS = {
  merged: 'accepted',
  'closed-unmerged': 'rejected',
};

/* -------------------------------------------------------------- SUMMARY */

export async function renderStateSummary(s) {
  const tasks = await listTasks(s);
  const L = [];
  L.push(`# Loop state summary (updated ${nowIso()})`);
  L.push('');
  const sec = (title, rows) => {
    if (!rows.length) return;
    L.push(`## ${title}`, '');
    for (const r of rows) L.push(`- ${r}`);
    L.push('');
  };
  const tag = (t) => (t.labels?.length ? ` [${t.labels.join(',')}]` : '');
  const when = (t) => (t.updatedAt ?? '').slice(0, 16).replace('T', ' ');

  sec('In progress', tasks.filter((t) => t.status === 'processing').map((t) => {
    const lk = t.lockedBy
      ? ` (locked ${t.lockedBy.runId}, TTL ${new Date(Date.parse(t.lockedBy.since) + t.lockedBy.ttl * 1000).toISOString().slice(11, 16)}Z)`
      : '';
    return `#${t.id} ${t.stage} — ${t.title}${lk}`;
  }));

  sec('Awaiting human merge (waiting-merge)',
    tasks.filter((t) => t.status === 'waiting-merge').map((t) => {
    const prs = t.prs?.length ? ` PR #${t.prs.join(', #')}` : '';
    return `#${t.id}${prs} — ${t.title}${tag(t)} (${when(t)})`;
  }));

  sec('Inbox (waiting-human / waiting-info)',
    tasks.filter((t) => ['waiting-human', 'waiting-info'].includes(t.status))
      .map((t) => `#${t.id} — ${t.title}${tag(t)} (${when(t)})`));

  sec('Ready to claim (ready)', tasks.filter((t) => t.status === 'ready').map((t) => {
    const d = t.decision ? ` decision=${t.decision.verdict}/${t.decision.confidence}` : '';
    return `#${t.id} — ${t.title}${d} (${when(t)})`;
  }));

  // `new` = the event is stored but not yet triaged. Easiest for humans to miss,
  // so it must appear in the summary (tasks just filed by sweep are this kind).
  sec('Unprocessed (new)', tasks.filter((t) => t.status === 'new').map((t) => {
    const kind = t.kind === 'pr' ? 'PR' : 'issue';
    return `#${t.id} (${kind}) — ${t.title} (${when(t)})`;
  }));

  const terminal = tasks.filter((t) => TERMINAL_STATUSES.includes(t.status));
  if (terminal.length) {
    const c = (st) => terminal.filter((t) => t.status === st).length;
    L.push('## Terminal counts', '');
    L.push(`closed=${c('closed')} accepted=${c('accepted')} rejected=${c('rejected')}`, '');
  }

  // Recent acceptance (metrics/acceptance.jsonl: written by the workflow, not agents)
  const acc = (await readJsonl(s.acceptanceFile)).slice(-5);
  if (acc.length) {
    L.push('## Recent acceptance', '');
    for (const r of acc) {
      // A merge is a fact; the verdict is the pr-review judgement attached at write
      // time (#109). Historical rows carry no verdict — render them as `-`, not as
      // approval, so the summary never silently counts an overridden review as health.
      const gate = r.event === 'merged'
        ? ` verdict=${r.verdict ?? '-'}`
          + (Number.isInteger(r.reviewProblems) ? ` problems=${r.reviewProblems}` : '')
        : '';
      L.push(`- ${r.event} task #${r.taskId}${r.pr ? ` pr #${r.pr}` : ''} accepted=${r.accepted ?? '-'}${gate} (${r.writer ?? '?'})`);
    }
    L.push('');
  }

  // Tail of recent runs (<= 5, to keep the file short)
  const runFiles = (await fs.readdir(s.runsDir).catch(() => []))
    .filter((f) => f.endsWith('.jsonl')).sort().slice(-5);
  if (runFiles.length) {
    L.push('## Recent runs', '');
    for (const f of runFiles) {
      const rid = f.slice(0, -'.jsonl'.length);
      const rows = (await readRunLines(s, rid)).filter((r) => ['start', 'end'].includes(r.event));
      const st = rows.find((r) => r.event === 'start');
      const en = rows.find((r) => r.event === 'end');
      // System-level run (sweep / retro / release precheck) has no taskId
      if (st) {
        const what = st.taskId ? `task #${st.taskId}` : 'system';
        L.push(`- ${rid} ${what} ${st.stage}${en ? ` → ${en.outcome}` : ' (unfinished)'}`);
      }
    }
    L.push('');
  }

  const summary = L.join('\n').split('\n').slice(0, 60).join('\n');
  await fs.writeFile(s.summaryFile, summary.trimEnd() + '\n', 'utf8');
}

/* ------------------------------------------------------------ GitHub actions */

export function ghRepoOf(url) {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:issues|pull)\/\d+/.exec(url ?? '');
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * The only branch shape the host will push (ops.md): `loop/<issueNo>-<slug>`. The
 * host holds a `Contents: write` credential that the agent never sees, so this
 * check is what keeps that credential from becoming a general push capability.
 */
export const LOOP_BRANCH_RE = /^loop\/\d+-[a-z0-9][a-z0-9._-]*$/;

/**
 * The four sections every loop PR body must carry (#73). The identity markers
 * (`Closes` / `loop-task`) say *which* task a PR belongs to; these say *what the
 * author owes the reviewer*: an agent's reasoning is discarded with its context, so
 * the reviewer must not have to reconstruct intent, proof, risk tier and review
 * focus from the diff. Fixed headings on purpose — the host's check, the maker
 * prompt and the reviewer's gate all find them mechanically, so the requirement is
 * enforceable rather than aspirational.
 */
export const PR_CONTRACT_SECTIONS = [
  'What/why',
  'Proof it works',
  'Risk tier + AI role',
  'Review focus',
];

/**
 * Markdown section heading — ATX (`## X`) or a bold marker (`**X**`), optionally
 * followed by `: <text>`. The colon form is what authors actually write
 * (`**What/why**: intent...`); without it `missingPrContractSections` reported all
 * four sections missing for a compliant body and `validatePush` refused it.
 */
const PR_SECTION_HEADING_RE = /^(?:#{1,6}\s+(.+?)|(?:\*\*|__)(.+?)(?:\*\*|__))\s*(?::\s*.*)?$/;

/** Normalise a heading for comparison: case, markup and `/`-`+`-`&` spacing. */
const normalizePrSection = (s) => String(s ?? '')
  .toLowerCase()
  .replace(/\s*([/+&])\s*/g, ' $1 ')
  .replace(/[^a-z0-9 /+&-]/g, '')
  .replace(/\s+/g, ' ')
  .trim();

/** Section names present in a PR body (markdown headings or bold lines). */
export function prContractSections(body) {
  const found = new Set();
  for (const line of String(body ?? '').split('\n')) {
    const m = PR_SECTION_HEADING_RE.exec(line.trim());
    const text = (m?.[1] ?? m?.[2] ?? '').trim();
    if (text) found.add(normalizePrSection(text));
  }
  return found;
}

/** The required sections a PR body is missing, in contract order. */
export function missingPrContractSections(body) {
  const present = prContractSections(body);
  return PR_CONTRACT_SECTIONS.filter((s) => !present.has(normalizePrSection(s)));
}

/**
 * The loop-PR test lives in the router (`loopTaskOf`): head ref `loop/<n>-*` **and**
 * a body carrying `loop-task: #<n>`, agreeing on `<n>`. A PR missing the marker is
 * treated as a non-loop PR — it never enters the acceptance rate and its merge
 * closes the task by the wrong path. That is a structural contract, so the host
 * enforces it rather than trusting the model to remember it.
 *
 * This function only ever *repairs* the identity markers: they are bookkeeping the
 * host owns. The four author sections are content the host cannot fabricate, so a
 * missing one is a refusal (`entry.mjs` `validatePush`), never a placeholder.
 */
export function ensureLoopPrBody(body, id) {
  const b = String(body ?? '').trim();
  const has = (re) => new RegExp(`(^|\\n)\\s*${re}\\b`, 'i').test(b);
  const missing = [];
  if (!has(`Closes\\s+#${id}`)) missing.push(`Closes #${id}`);
  if (!has(`loop-task:\\s*#${id}`)) missing.push(`loop-task: #${id}`);
  return [b, ...missing].filter(Boolean).join('\n\n');
}

/**
 * The two actions that create the PR: the branch push and the PR itself. Split out
 * because `finishRun` must execute exactly these *before* it decides the task's fate —
 * a `pr-opened` whose push or PR creation fails is a task that would otherwise wait in
 * `waiting-merge` for a PR that does not exist, which is the D33 failure mode in a new
 * place.
 */
export function planPush(t, push, repo) {
  return [
    { kind: 'push', repo, branch: push.branch, base: push.base ?? null },
    {
      kind: 'pr-create', gh: 'pr', repo, number: t.id,
      branch: push.branch, base: push.base ?? null, title: push.title,
      body: ensureLoopPrBody(push.body, t.id),
    },
  ];
}

/**
 * Derive the GitHub write-action list from the outcome — **pure function, never
 * touches the network**.
 * report mode only calls this function and writes `describeActions` output into the
 * report; auto mode (L2+ / dry run) hands it to `applyActions` — the one "report
 * only" switch: no apply, no GitHub writes.
 *
 * `push` is the agent's PR proposal (`{ branch, base, title, body }`), read from
 * `<runId>.result.json`. It only matters for `pr-opened`: the agent commits locally
 * and the *host* pushes and opens the PR, so the label and the comment are queued
 * behind `pr-create` — `applyActions` aborts the chain when the push or the PR
 * creation fails, rather than labelling a PR that never appeared.
 */
export function planActions(t, outcome, { label, comment, note, push = null } = {}) {
  if (!t.url) return []; // a local synthetic task has no GitHub target
  if (outcome === 'retry') return []; // nothing actually ran (failure/draft), so no write actions
  const repo = ghRepoOf(t.url);
  if (!repo) return [];
  // PR and issue are different gh subcommand surfaces: `gh issue edit` on a PR number fails.
  const gh = t.kind === 'pr' ? 'pr' : 'issue';
  const acts = [];
  const l = label ?? OUTCOME_MAP[outcome]?.label ?? null;

  if (outcome === 'pr-opened' && push) {
    acts.push(...planPush(t, push, repo));
  }
  // `pr-opened` without a `push` proposal is the local/A0 shape: there the agent runs
  // with the developer's own credentials, so it opened the PR itself and reported the
  // number. Labelling still applies — the PR exists either way. (On Actions `entry.mjs`
  // refuses that shape outright: the agent holds no `Contents`, so it cannot have
  // pushed anything, and a task must not sit in `waiting-merge` waiting for a PR that
  // was never created.)
  //
  // The label goes to the task's own item (`gh`'s issue and PR surfaces differ, and
  // `gh issue edit <pr-number>` fails).
  if (l) acts.push({ kind: 'label', gh, repo, number: t.id, label: l, stripRoles: true });
  if (outcome === 'closed') {
    acts.push({ kind: 'close', gh, repo, number: t.id, body: comment ?? note ?? 'Closed by the loop.' });
  } else if (comment) {
    acts.push({ kind: 'comment', gh, repo, number: t.id, body: comment });
  }
  return acts;
}

import { applyActions, describeActions, planProposalIssue } from './actions.mjs';

// Re-exported so existing importers (`entry.mjs`, `run.mjs`, the loop specs) keep
// resolving these names from `shared/state.mjs`; the definitions live in a node-free
// module so the browser-mode Test job can import them.
export * from './actions.mjs';


/* ---------------------------------------------------------- run lifecycle */

/**
 * Claim a task and write the start row, returning the runId. `task` = null means a
 * system-level run (sweep / retro / release precheck).
 */
export async function beginRun(s, t, stage, { sandbox, trigger = 'manual', model = null } = {}) {
  const rid = newRunId();
  if (t) await acquireLock(s, t, stage, rid);
  await appendRunRow(s, rid, {
    runId: rid, taskId: t?.id ?? null, kind: t?.kind ?? null, stage,
    event: 'start', at: nowIso(), sandbox, model, trigger,
  });
  return rid;
}

/** report mode: append pending human write actions to this run's report file. */
export async function appendActionBlock(s, runId, actions) {
  const file = path.join(s.reportsDir, `${runId}.md`);
  await fs.mkdir(s.reportsDir, { recursive: true });
  const block = [
    '', '## Pending GitHub actions (write level=report)', '',
    ...describeActions(actions).map((d) => `- [ ] ${d}`), '',
  ].join('\n');
  await fs.appendFile(file, block, 'utf8');
  return file;
}

/**
 * Finish a run: write the end row → update the task → release the lock → GitHub
 * actions (report lists only, auto executes) → refresh SUMMARY. Shared by the local
 * CLI and the runner orchestrator, so idempotency and the whitelist have one home.
 */
export async function finishRun(s, {
  runId, outcome, note = null, comment = null, label = null, decision = null, pr = null,
  push = null, proposal = null, repo = null, tokens = null,
  writeLevel = 'report', noGithub = false,
  cwd = process.cwd(), exec = spawnSync, log = () => {}, warn = () => {},
}) {
  if (!outcome) throw new Error('outcome is required');
  const rows = await readRunLines(s, runId);
  if (!rows.length) throw new Error(`run ${runId} not found (${s.runFile(runId)})`);
  if (rows.some((r) => r.event === 'end')) throw new Error(
    `run ${runId} already has an end row; duplicate finish is rejected (idempotent)`,
  );
  const start = rows[0];
  // A system-level run (sweep/retro/release precheck) has no task file: it only
  // records the run row, no status transition, and no task outcome semantics (e.g. closed).
  const t = start.taskId ? await loadTask(s, start.taskId) : null;
  if (!t) {
    if (!SYSTEM_OUTCOMES.includes(outcome)) {
      throw new Error(`system-level run (no task) outcome must be in `
        + `{${SYSTEM_OUTCOMES.join(', ')}}, got ${outcome}; task outcome semantics `
        + `(e.g. closed) must not appear on a system-level run (dual-metric pollution)`);
    }
  } else {
    if (!OUTCOME_MAP[outcome]) {
      throw new Error(`outcome must be one of `
        + `{${Object.keys(OUTCOME_MAP).join(', ')}}, got ${outcome}`);
    }
    if (!outcomeAllowed(start.stage, outcome)) {
      throw new Error(`stage=${start.stage} disallows outcome=${outcome} (D5; `
        + `allowed: ${allowedOutcomes(start.stage).join(', ')})`);
    }
  }
  const at = nowIso();

  // `pr-opened` is only true if the PR actually exists, so the two actions that create it
  // run *before* the outcome is recorded and the task moves. A failed push or PR creation
  // downgrades the run to `failed`: the task goes to the inbox, where a human sees it,
  // instead of `waiting-merge`, where nothing would ever resolve it.
  let created = null;
  let executed = [];
  if (t && !noGithub && writeLevel === 'auto' && outcome === 'pr-opened' && push) {
    executed = applyActions(planPush(t, push, ghRepoOf(t.url)), { log, warn, cwd, exec });
    created = executed.find((a) => a.kind === 'pr-create' && a.prNumber) ?? null;
    if (created) pr = created.prNumber;
    else {
      outcome = 'failed';
      note = `${note ? `${note} — ` : ''}the host could not open the PR `
        + '(see the push/pr-create warnings above); the task returns to the inbox '
        + 'rather than waiting for a PR that does not exist';
      warn(`[loop] ${note}`);
    }
  }

  await appendRunRow(s, runId, {
    runId, event: 'end', at, outcome,
    durationMs: Date.now() - Date.parse(start.at),
    tokens: tokens ?? start.tokens ?? null, note, pr: pr ?? undefined, writeLevel,
  });

  if (!t) {
    // The one write a system-level run may make: file its proposal (see
    // `planProposalIssue`). At `report` write level it is queued in the report like
    // any other action, so a dry run still shows what a human would have to file.
    let systemActions = [];
    let systemApplied = [];
    if (proposal && !noGithub) {
      systemActions = planProposalIssue(proposal, {
        repo: repo ?? process.env.GITHUB_REPOSITORY ?? null, stage: start.stage, runId,
      });
      if (!systemActions.length) {
        warn('[loop] warn: the result file carried a proposal the host refused to file '
          + `(stage=${start.stage}; title/body missing or too short) — not filed`);
      } else if (writeLevel === 'auto') {
        systemApplied = applyActions(systemActions, { log, warn, cwd, exec });
      } else {
        await appendActionBlock(s, runId, systemActions);
      }
    }
    await renderStateSummary(s);
    return { task: null, actions: systemActions, applied: systemApplied };
  }

  if (decision) {
    t.decision = typeof decision === 'string' ? JSON.parse(decision) : decision;
  }
  if (pr) {
    const n = Number(pr);
    if (!Number.isInteger(n) || n <= 0) throw new Error('pr must be a positive integer');
    if (!t.prs.includes(n)) t.prs.push(n);
  }
  const m = OUTCOME_MAP[outcome];
  t.status = m.status;
  t.labels = m.label ? [m.label] : [];
  t.timeline.push({ at, event: 'ended', by: runId, detail: `outcome=${outcome}${note ? ` — ${note}` : ''}` });
  await saveTask(s, t);
  await releaseLock(s, t, t.stage);

  // What the run reports as its GitHub actions. The two that create the PR already ran
  // above and are prepended, so the Step Summary and the log count them: reporting only
  // the label and comment would hide the two writes that matter most.
  const rest = noGithub ? [] : planActions(t, outcome, {
    // Passing the push proposal again would re-plan actions that have already executed;
    // `null` here drops their replanning while keeping the label and the comment.
    label: label ?? m.label, comment, note, push: created ? null : push,
  });
  const actions = [...executed, ...rest];
  let applied = [...executed];
  if (rest.length) {
    if (writeLevel === 'auto') applied = [...applied, ...applyActions(rest, { log, warn, cwd, exec })];
    else await appendActionBlock(s, runId, rest);
  }

  // A PR the host just opened exists on GitHub but not yet in the state layer: record
  // its number right after the action ran, so the task file carries it without a second
  // writer (`planActions` cannot know a number it does not create).
  if (created) {
    if (!t.prs.includes(created.prNumber)) t.prs.push(created.prNumber);
    t.timeline.push({
      at: nowIso(), event: 'pr-created', by: runId, detail: `pr #${created.prNumber}`,
    });
    await saveTask(s, t);
  }

  await renderStateSummary(s);
  return { task: t, actions, applied, outcome };
}

/* ------------------------------------------------------------------ CLI */

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        out[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        out[a.slice(2)] = argv[++i];
      } else {
        out[a.slice(2)] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}
