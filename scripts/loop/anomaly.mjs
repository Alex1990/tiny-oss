#!/usr/bin/env node
/**
 * Append to `state/ANOMALIES.md` without matching prose — see
 * `shared/anomalies.mjs` for why the anchored-edit approach kept failing.
 *
 *   node scripts/loop/anomaly.mjs \
 *     --updated "2026-11-02 (\`r-…\`, weekly **retro**), HEAD \`a0e9b54\`" \
 *     --note-file /tmp/note.md \
 *     --section-file /tmp/section.md        # first line = title, rest = body
 *
 * Every flag is optional but at least one is required. The write is atomic
 * (`ANOMALIES.md.tmp` + rename) so an interrupted run cannot truncate the ledger, and
 * the file is re-read only at the start: two stages running at once would still race,
 * which is why the workflow keeps one Loop run at a time (`.github/workflows/loop.yml`
 * concurrency group).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { updateAnomalies } from './shared/anomalies.mjs';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const key = a.slice(2);
  const next = process.argv[i + 1];
  if (next && !next.startsWith('--')) { args[key] = next; i++; } else { args[key] = true; }
}

const file = args.file ?? 'state/ANOMALIES.md';

const text = async (flag) => (args[flag] ? fs.readFile(String(args[flag]), 'utf8') : null);

const note = await text('note-file');
const rawSection = await text('section-file');
const updated = args.updated ? String(args.updated) : null;

if (!note && !rawSection && !updated) {
  console.error('nothing to do: pass --updated, --note-file and/or --section-file');
  process.exit(2);
}

let section = null;
if (rawSection) {
  const lines = rawSection.replace(/\r\n/g, '\n').trim().split('\n');
  section = { title: lines[0].replace(/^#+\s*/, '').trim(), body: lines.slice(1).join('\n').trim() };
}

const before = await fs.readFile(file, 'utf8');
const after = updateAnomalies(before, { updated, note, section });
const tmp = path.join(path.dirname(file), `${path.basename(file)}.tmp`);
await fs.writeFile(tmp, after, 'utf8');
await fs.rename(tmp, file);
console.log(`[loop] ${file}: +${after.length - before.length} bytes`);
