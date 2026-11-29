import { describe, expect, it } from 'vitest'

import { nextSectionNumber, updateAnomalies } from '../scripts/loop/shared/anomalies.mjs'

// `state/ANOMALIES.md` is updated by three different stages per week. Anchored `edit`
// calls against it were the largest failed-tool-call class in the session corpus
// (11–12 mismatches in 10–11 sessions across two retro windows), so the update is now
// mechanical: these cases pin the three anchors (the `Last updated:` line, the
// newest-first dated paragraph, the section number) that used to be re-typed by hand.

const ledger = [
  '# Loop anomalies — open items the loop cannot file or fix itself',
  '',
  'Last updated: 2026-11-01 (`r-1`, daily **sweep**), HEAD `a0e9b54`',
  '',
  '**2026-11-01: one day of budget.**',
  'Body of the 11-01 note.',
  '',
  '**2026-10-31: loop work returned.**',
  'Body of the 10-31 note.',
  '',
  '## 15. 2026-11-01 sweep',
  '',
  'Text.',
  '',
  '## 16. 2026-11-02 sweep',
  '',
  'Text.',
  '',
].join('\n')

describe('updateAnomalies', () => {
  it('rewrites only the "Last updated" line', () => {
    const out = updateAnomalies(ledger, { updated: '2026-11-02 (`r-2`, weekly **retro**)' })
    expect(out).toContain('Last updated: 2026-11-02 (`r-2`, weekly **retro**)')
    expect(out).not.toContain('Last updated: 2026-11-01')
    // nothing else moved
    expect(out.replace(/^Last updated:.*$/m, 'X')).toBe(ledger.replace(/^Last updated:.*$/m, 'X'))
  })

  it('inserts a dated note above the newest one, keeping newest-first order', () => {
    const out = updateAnomalies(ledger, { note: '**2026-11-02: new note.**\nDetails.' })
    expect(out.indexOf('2026-11-02: new note')).toBeLessThan(out.indexOf('2026-11-01: one day'))
    expect(out.indexOf('2026-11-01: one day')).toBeLessThan(out.indexOf('2026-10-31: loop work'))
    // the header block stays above the notes
    expect(out.indexOf('# Loop anomalies')).toBeLessThan(out.indexOf('2026-11-02: new note'))
  })

  it('inserts above a parenthetical digest heading too, not only the colon form', () => {
    // `state/ANOMALIES.md`'s daily digests read `**2026-11-22 (sweep, \`r-1\`): …**`. A
    // colon-only anchor therefore matched an *old* paragraph deep in the file and filed
    // every new note below the real digest list, inside an old section (ANOMALIES §40f).
    const digestLedger = [
      '# Loop anomalies',
      '',
      'Last updated: 2026-11-22 (`r-1`, daily **sweep**)',
      '',
      '## Daily digests (newest first)',
      '',
      '**2026-11-22 (sweep, `r-1`): the newest digest.**',
      '',
      '**2026-11-01: an old colon-form note.**',
      '',
    ].join('\n')
    const out = updateAnomalies(digestLedger, { note: '**2026-11-23 (sweep, `r-2`): today.**' })
    expect(out.indexOf('2026-11-23 (sweep')).toBeLessThan(out.indexOf('2026-11-22 (sweep'))
    expect(out.indexOf('2026-11-22 (sweep')).toBeLessThan(out.indexOf('2026-11-01: an old'))
  })

  it('derives the section number instead of trusting the caller', () => {
    expect(nextSectionNumber(ledger)).toBe(17)
    const out = updateAnomalies(ledger, { section: { title: 'weekly retro', body: 'Findings.' } })
    expect(out).toContain('## 17. weekly retro\n\nFindings.')
    expect(nextSectionNumber(out)).toBe(18)
  })

  it('applies all three operations in one pass', () => {
    const out = updateAnomalies(ledger, {
      updated: '2026-11-02',
      note: '**2026-11-02: note.**',
      section: { title: 't', body: 'b' },
    })
    expect(out).toContain('Last updated: 2026-11-02')
    expect(out).toContain('## 17. t')
    expect(out.indexOf('2026-11-02: note')).toBeLessThan(out.indexOf('## 17. t'))
  })

  it('fails loudly on a file it no longer recognises', () => {
    expect(() => updateAnomalies('', { note: 'x' })).toThrow(/empty/)
    expect(() => updateAnomalies('# nothing here\n', { updated: 'x' })).toThrow(/Last updated/)
    expect(() => updateAnomalies('# nothing here\nLast updated: x\n', { note: 'y' })).toThrow(
      /no "\*\*YYYY-MM-DD:/,
    )
    expect(() => updateAnomalies(ledger, { section: { title: '', body: 'b' } })).toThrow(/title/)
  })
})
