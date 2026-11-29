/**
 * Friction accounting for `state/ANOMALIES.md`: the file grew to ~1 500 lines
 * rewritten by three different stages per week, and anchored `edit` calls against it
 * were the single largest failed-tool-call class in the session corpus (11–12
 * `edit-mismatch` failures in 10–11 sessions across two retro windows — the same
 * failure that made that very ledger record it).
 *
 * The defect is not the ledger, it is the update mechanism: every stage re-typed an
 * anchor ("Last updated: …", the newest dated paragraph, the next section number) and
 * lost the exact-match race whenever another stage had touched the file. So the three
 * mechanical operations live here instead — computed from small regex anchors and
 * arithmetic, never from a remembered snippet:
 *
 * - `updated` rewrites the single `Last updated:` line,
 * - `note` inserts a dated paragraph above the newest existing one (the file is
 *   newest-first), and
 * - `section` appends a numbered `## <n>. <title>` section, deriving `<n>` so nobody
 *   renumbers by hand.
 *
 * `updateAnomalies` is pure (text in, text out) so the failure modes are testable
 * without a checkout; `scripts/loop/anomaly.mjs` is the CLI wrapper that reads and
 * writes the real file atomically. The point is that a stage never has to match prose
 * to append to a 100 KB document.
 */

/** The one line every stage used to re-type by hand. */
export const UPDATED_RE = /^Last updated:.*$/m;

/**
 * Newest-first dated paragraphs: the insertion anchor. Both shapes the ledger has used
 * must match — `**2026-11-02: …**` (the original) and `**2026-11-22 (sweep, `r-9`): …** `
 * (the current daily-digest form). Anchoring on the colon form alone put every new note
 * above the oldest colon-form paragraph in the file, i.e. inside an old section and below
 * the real digest list; `state/ANOMALIES.md` §40f records the measured misfiling.
 */
const FIRST_NOTE_RE = /^\*\*\d{4}-\d{2}-\d{2}\b/m;

/** `## 16.`, `## 3e.` — the numbered sections appended at the end of the file. */
const SECTION_RE = /^##\s+(\d+)[a-z]?\./gm;

export function nextSectionNumber(text) {
  let max = 0;
  for (const m of String(text ?? '').matchAll(SECTION_RE)) max = Math.max(max, Number(m[1]));
  return max + 1;
}

/**
 * Apply any subset of `{ updated, note, section }` to the ledger text.
 *
 * `section` is `{ title, body }` (title without a number); `note` is a ready-made
 * dated paragraph. Throws — loudly, because a silent no-op would lose the finding —
 * when the file is not shaped like the ledger any more.
 */
export function updateAnomalies(text, { updated = null, note = null, section = null } = {}) {
  let out = String(text ?? '');
  if (!out.trim()) throw new Error('ANOMALIES.md is empty');

  if (updated) {
    if (!UPDATED_RE.test(out)) {
      throw new Error('ANOMALIES.md has no "Last updated:" line to replace');
    }
    out = out.replace(UPDATED_RE, () => `Last updated: ${updated}`);
  }

  if (note) {
    const m = FIRST_NOTE_RE.exec(out);
    if (!m) throw new Error('ANOMALIES.md has no "**YYYY-MM-DD:" paragraph to insert above');
    const block = String(note).trim();
    out = `${out.slice(0, m.index)}${block}\n\n${out.slice(m.index)}`;
  }

  if (section) {
    const title = String(section.title ?? '').trim();
    const body = String(section.body ?? '').trim();
    if (!title) throw new Error('section.title is required');
    if (!body) throw new Error('section.body is required');
    const n = nextSectionNumber(out);
    out = `${out.replace(/\s*$/, '')}\n\n## ${n}. ${title}\n\n${body}\n`;
  }

  return out;
}
