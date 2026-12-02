import { describe, expect, it } from 'vitest'

import { acceptanceClass, enrichAcceptanceRow } from '../scripts/loop/shared/metrics.mjs'

// #109: `route.mjs` writes `accepted: merged`, so the ledger alone cannot tell
// "merged after the gate approved" from "merged over the gate". These cases pin
// the split that stops an overridden review from counting as health.

const mergedRow = {
  at: '2026-11-29T05:32:38.829Z',
  event: 'merged',
  taskId: 99,
  pr: 107,
  accepted: true,
  writer: 'workflow',
}

const reviewTask = (verdict: string | null) => ({
  id: 107,
  decision: verdict === null ? null : { verdict },
})

const reviewProblems = [
  { pr: 107, severity: 'L2', type: 'semantics' },
  { pr: 107, severity: 'L3', type: 'docs-drift' },
  { pr: 99, severity: 'L1', type: 'edge-case' },
]

describe('enrichAcceptanceRow', () => {
  it('attaches an approve verdict and counts only this PR problems', () => {
    const row = enrichAcceptanceRow(mergedRow, {
      task: reviewTask('approve'),
      problems: reviewProblems,
    })
    expect(row).toMatchObject({ verdict: 'approve', reviewProblems: 2 })
    expect(acceptanceClass(row)).toBe('gate-approved')
  })

  it('classifies a request-changes merge as merged-over-gate', () => {
    const row = enrichAcceptanceRow(mergedRow, {
      task: reviewTask('request-changes'),
      problems: reviewProblems,
    })
    expect(acceptanceClass(row)).toBe('merged-over-gate')
  })

  it('leaves a missing PR task unverified, never approved', () => {
    const row = enrichAcceptanceRow(mergedRow, { task: null, problems: reviewProblems })
    expect(row.verdict).toBeNull()
    expect(acceptanceClass(row)).toBe('unverified')
  })

  it('treats a task without a decision as unverified', () => {
    const row = enrichAcceptanceRow(mergedRow, { task: reviewTask(null) })
    expect(acceptanceClass(row)).toBe('unverified')
  })

  it('does not mutate the caller row or task', () => {
    const row = { ...mergedRow }
    const task = reviewTask('request-changes')
    enrichAcceptanceRow(row, { task, problems: reviewProblems })
    expect(row).not.toHaveProperty('verdict')
    expect(task.decision.verdict).toBe('request-changes')
  })
})

describe('acceptanceClass', () => {
  it('returns null for non-merged gate events', () => {
    expect(acceptanceClass({ event: 'closed-unmerged', pr: 107 })).toBeNull()
    expect(acceptanceClass({ event: 'released', taskId: 99 })).toBeNull()
  })

  it('keeps historical rows without a verdict out of both numerators', () => {
    expect(acceptanceClass({ event: 'merged', taskId: 28, pr: 29 })).toBe('unverified')
  })
})
