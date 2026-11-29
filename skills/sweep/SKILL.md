---
name: sweep
description: Scheduled consistency pass over the loop system itself — reconcile
  GitHub state against the state layer, expire stale tasks (needs-info without
  reply, abandoned waiting-merge), fold dependency/security notifications into
  tasks or triage, and refresh the human summary. Runs on a timer (e.g. daily).
---
# Sweep the system

## Steps
1. Fetch open issues and PRs (`gh issue list --state open`, `gh pr list
   --state open`) and compare with `state/tasks/*.json`:
   - GitHub item missing in state → create task file (`status: new`).
   - State says `processing` but lock expired and run dead → mark interrupted,
     re-triage or resume per memory doc §3.8.
   - `waiting-merge` PR merged/closed since last run → record acceptance
     event if the dispatcher missed it (label it `sweep-corrected`).
2. Expiry rules:
   - `needs-info` unanswered > 30 days → close with comment, `status: closed`.
   - `waiting-merge` untouched > 14 days → comment nudge once; if the human
     then closes without merging → `rejected` (counted).
3. Dependency/security notifications (Dependabot alert, security advisory
   event): triage them — patch/minor risk → create/queue a `deps` task with
   `ready-for-agent`; major/breaking or unclear → `needs-triage`.
4. Rebuild `state/SUMMARY.md` from the current state files.
5. Write a sweep run record; surface anomalies (state/gh mismatch unresolved,
   deadlocks) in the summary for the human.
6. Update `state/ANOMALIES.md` **through the helper, never with an anchored
   `edit`**: `state/ANOMALIES.md` is ~1 500 lines rewritten by three stages a
   week, and exact-match edits against it were the largest failed-tool-call
   class in the session corpus (12 mismatches in 11 sessions). It rewrites the
   `Last updated:` line, inserts your dated paragraph above the newest one and
   derives the next section number:

   ```
   node scripts/loop/anomaly.mjs \
     --updated "<date> (`<runId>`, daily **sweep**), HEAD `<sha>`" \
     --note-file /tmp/note.md --section-file /tmp/section.md
   ```

   `/tmp/note.md` is the dated `**YYYY-MM-DD: …**` paragraph (newest first);
   `/tmp/section.md` is `title` on line 1, body after it. Both optional.
7. Stale outbox patches are this run's proposal issue — the same rule as
   `skills/retro/SKILL.md` "Stale outbox patches". A patch under `state/escalations/`
   that still `git apply --check`s at HEAD, is **not** marked superseded/rotted in
   `state/escalations/README.md`, and is older than **14 days** becomes the run's
   `proposal: { title, body }` (one issue, label forced to `needs-triage`), oldest
   first: the artifact path, its age, the `git apply --check` result, what it fixes and
   the human action it needs — including a `.github/workflows/**` hunk no loop token
   can push. Keep the title stable (patch name + "older than 14 days", no date in it)
   so the host's duplicate check makes a second filing a no-op. A merged patch stops
   qualifying on its own, because `git apply --check` then fails.

## Done when
- State and GitHub agree on every open item; expiry rules applied; summary
  refreshed; anomalies listed — and the ledger was written by the helper (no
  failing `edit` retry loop).
- Every outbox patch that is live and older than 14 days is named in this run's
  proposal issue (or reported as carried forward with its age).
