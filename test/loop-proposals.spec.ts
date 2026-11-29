import { describe, expect, it } from 'vitest'

// Imported from `shared/actions.mjs`, not `shared/state.mjs`: the latter imports
// `node:fs` at module scope, which CI's browser-mode Test job cannot load. Keeping
// the planner in a node-free module is what lets this spec run in CI at all.
import {
  PROPOSAL_MIN_BODY,
  applyActions,
  describeActions,
  planProposalIssue,
} from '../scripts/loop/shared/actions.mjs'

// A system-level loop run (sweep / retro) has no task id, so this issue is the only
// GitHub write it may make. These cases pin the four properties that keep it honest:
// the stage allow-list, the forced `needs-triage` label, the evidence floor on the
// body, and idempotency against an already-open proposal.

const body = 'Proposal body with evidence.\n'.repeat(10)
const plan = (proposal: unknown) =>
  planProposalIssue(proposal, { repo: 'o/r', stage: 'retro-scheduled', runId: 'r-1' })

type Result = { status: number; stdout: string; stderr: string }
const ok = (stdout = ''): Result => ({ status: 0, stdout, stderr: '' })
const fail = (stderr = 'boom'): Result => ({ status: 1, stdout: '', stderr })

/** Fake `gh`/`git` runner: records the argv of every call, answers by subcommand. */
function stub(answers: (args: string[]) => Result) {
  const calls: string[] = []
  const exec = (_cmd: string, args: string[]) => {
    calls.push(args.join(' '))
    return answers(args)
  }
  return { calls, exec }
}

describe('planProposalIssue', () => {
  it('plans exactly one issue, with the label forced to needs-triage', () => {
    const actions = planProposalIssue(
      { title: '  retro:  do the thing ', body, labels: ['ready-for-agent'] },
      { repo: 'o/r', stage: 'retro-scheduled', runId: 'r-1' },
    )
    expect(actions).toHaveLength(1)
    expect(actions[0].kind).toBe('issue-create')
    // whitespace collapsed: two runs must not file "the same" title twice
    expect(actions[0].title).toBe('retro: do the thing')
    // an agent-supplied label is ignored; a proposal is never claimable by the loop
    expect(actions[0].labels).toEqual(['needs-triage'])
    expect(actions[0].body).toMatch(/loop-proposal: retro-scheduled · run: r-1/)
  })

  it('refuses every shape that would let a run write blind', () => {
    expect(plan({ title: 'x', body })).toHaveLength(1)
    // task-bearing stages already have a task/PR a human is reading
    expect(planProposalIssue({ title: 'x', body }, { repo: 'o/r', stage: 'feature' })).toHaveLength(
      0,
    )
    expect(planProposalIssue({ title: 'x', body }, { stage: 'sweep' })).toHaveLength(0)
    expect(plan({ title: 'x', body: 'too short' })).toHaveLength(0)
    expect(plan({ title: '   ', body })).toHaveLength(0)
    expect(plan({ title: 'x'.repeat(121), body })).toHaveLength(0)
    expect(plan(null)).toHaveLength(0)
    expect(PROPOSAL_MIN_BODY).toBe(200)
  })

  it('describes the action for report mode', () => {
    expect(describeActions(plan({ title: 'retro: do the thing', body }))).toEqual([
      'open issue "retro: do the thing" (+label needs-triage)',
    ])
  })
})

describe('applyActions issue-create', () => {
  const actions = plan({ title: 'retro: do the thing', body })

  it('files the issue and parses the new number', () => {
    const { calls, exec } = stub((args) =>
      args[1] === 'list' ? ok('[]') : ok('https://github.com/o/r/issues/91'),
    )
    const applied = applyActions(actions, { exec, warn: () => {} })
    expect(applied).toHaveLength(1)
    expect(applied[0].number).toBe(91)
    expect(calls.some((c) => c.includes('--label needs-triage'))).toBe(true)
    // the duplicate check must run before the write, not after
    expect(calls.findIndex((c) => c.startsWith('issue list'))).toBeLessThan(
      calls.findIndex((c) => c.startsWith('issue create')),
    )
  })

  it('treats an open issue with the same title as already filed', () => {
    const { calls, exec } = stub(() =>
      ok(JSON.stringify([{ number: 77, title: 'retro: Do  the thing' }])),
    )
    const applied = applyActions(actions, { exec, warn: () => {} })
    expect(applied[0]).toMatchObject({ skipped: 'duplicate', number: 77 })
    expect(calls.some((c) => c.startsWith('issue create'))).toBe(false)
  })

  it('warns instead of throwing when gh fails', () => {
    const warns: string[] = []
    const { exec } = stub((args) => (args[1] === 'list' ? fail() : fail('HTTP 500')))
    expect(applyActions(actions, { exec, warn: (m: string) => warns.push(m) })).toEqual([])
    expect(warns.some((w) => /filing the proposal issue failed/.test(w))).toBe(true)
  })
})
