import { describe, expect, it } from 'vitest'

// Imported from `shared/classify.mjs`, not `shared/agent.mjs`: `agent.mjs` imports
// `node:child_process` at module scope, which CI's browser-mode Test job cannot load.
// Same split, same reason as `shared/actions.mjs` (see test/loop-proposals.spec.ts).
import { classify } from '../scripts/loop/shared/classify.mjs'

// A run that exits 0 and writes no result file is the host's blind spot: the end row is
// synthesised from the exit code alone, so a provider-aborted turn looks like success.
// `r-20261118-113953-r5s4` (sweep, `finish_reason: content_filter`) is the case: it had
// already rewritten the anomaly ledger's header and Open-items table, was recorded as
// `retry`, and left the next run to notice the dangling references (ANOMALIES §35, row 8).

describe('classify — exit code 0', () => {
  it('is ok when the last turn ended normally', () => {
    expect(classify({ code: 0, stopReason: 'stop' })).toMatchObject({ exit: 0, kind: 'ok' })
  })

  it('is ok when no stop reason was reported at all', () => {
    expect(classify({ code: 0 })).toMatchObject({ exit: 0, kind: 'ok' })
  })

  it('is NOT ok when the provider aborted the last turn (content_filter → stopReason error)', () => {
    const cls = classify({ code: 0, stopReason: 'error' })
    expect(cls).toMatchObject({ exit: 1, kind: 'failed' })
    expect(cls.reason).toContain('stopReason=error')
  })

  it('is NOT ok when the provider aborted the last turn (stopReason aborted)', () => {
    expect(classify({ code: 0, stopReason: 'aborted' })).toMatchObject({ exit: 1, kind: 'failed' })
  })
})

describe('classify — the machine/agent split', () => {
  it('aborts on a timeout, before any code check', () => {
    expect(classify({ code: 0, timedOut: true })).toMatchObject({ exit: 2, kind: 'abort' })
  })

  it('aborts on a signal', () => {
    expect(classify({ code: null, signal: 'SIGTERM' })).toMatchObject({ exit: 2, kind: 'abort' })
    expect(classify({ code: 143 })).toMatchObject({ exit: 2, kind: 'abort' })
  })

  it('retries when pi never started', () => {
    expect(classify({ code: -1 })).toMatchObject({ exit: 3, kind: 'retry' })
  })

  it('retries on credential/config stderr rather than pushing a task to the inbox', () => {
    expect(classify({ code: 1, stderr: 'No models available' })).toMatchObject({
      exit: 3,
      kind: 'retry',
    })
    expect(classify({ code: 1, stderr: '401 Unauthorized' })).toMatchObject({
      exit: 3,
      kind: 'retry',
    })
  })

  it('retries on a transient provider/network failure', () => {
    expect(classify({ code: 1, stderr: 'socket hang up' })).toMatchObject({
      exit: 3,
      kind: 'retry',
    })
  })

  it('fails into the inbox when the agent turn itself errored', () => {
    expect(classify({ code: 1, stopReason: 'error' })).toMatchObject({ exit: 1, kind: 'failed' })
  })

  it('retries conservatively on an unclassifiable non-zero exit', () => {
    expect(classify({ code: 7, stderr: 'something new' })).toMatchObject({ exit: 3, kind: 'retry' })
  })
})
