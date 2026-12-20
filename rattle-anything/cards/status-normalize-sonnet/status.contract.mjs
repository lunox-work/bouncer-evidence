import { readStatus, writeStatus, readStatuses } from '<trials>/b/status-normalize/sonnet/src/index.ts';

const STATUSES = ['draft', 'review', 'published', 'claimed', 'merged'];
const isStatus = (v) => STATUSES.includes(v);

const status = gen.of(...STATUSES);
const pad = gen.map(gen.tuple(gen.nat(3), gen.nat(3)), ([a, b]) => [' '.repeat(a), ' '.repeat(b)]);
// a status in any letter case, with spaces around it
const dressed = gen.map(gen.tuple(status, pad, gen.of('lower', 'upper', 'title')), ([s, [a, b], c]) => {
  const t = c === 'lower' ? s : c === 'upper' ? s.toUpperCase() : s[0].toUpperCase() + s.slice(1);
  return { text: a + t + b, status: s };
});
// not a status: a status with letters stuck on the end
const notStatus = gen.map(gen.tuple(status, gen.of('zz', 'x', 'qq1')), ([s, x]) => s + x);
const anyText = gen.string({ max: 12, chars: 'any' });

contract('readStatus', (c) => readStatus(c.text), {
  file: 'src/index.ts',
  inputs: [gen.any(dressed, gen.map(notStatus, (t) => ({ text: t, status: null })), gen.map(anyText, (t) => ({ text: t, status: undefined })))],
  ensures: [
    { says: 'the result is one of the five statuses, or null',
      from: 'doc comment: "readStatus(stored: string): SandboxStatus | null"; type "draft" | "review" | "published" | "claimed" | "merged"',
      check: (r) => r === null || isStatus(r) },
    { says: 'a status with its ends trimmed and any letter case reads as that status',
      from: 'doc comment: "The value is cleaned first (ends trimmed, lowercased ...)"',
      when: (c) => c.status !== undefined && c.status !== null,
      check: (r, c) => r === c.status },
    { says: 'a status with extra letters on the end reads as null, not the nearest status',
      from: 'doc comment: "A value that is no status reads as `null`, never as the nearest one."',
      when: (c) => c.status === null,
      check: (r) => r === null },
  ],
  pure: true,
  unsaid: [
    { ask: 'Is "in-review" (hyphen) read as review?', input: [{ text: 'in-review' }] },
    { ask: 'Is "In Review" read as review?', input: [{ text: 'In Review' }] },
    { ask: 'What does the empty string read as?', input: [{ text: '' }] },
    { ask: 'Is a tab or newline around a status trimmed?', input: [{ text: '\tdraft\n' }] },
    { ask: 'Is "-draft-" (separators at the ends) read as draft?', input: [{ text: '-draft-' }] },
  ],
});

contract('writeStatus', writeStatus, {
  file: 'src/index.ts',
  inputs: [gen.any(status, gen.map(dressed, (d) => d.text), gen.of('in-review', 'Draft', 'in review', '', 'DRAFT'), anyText)],
  ensures: [
    { says: 'a status is written as itself',
      from: 'doc comment: "a status is written as itself"',
      when: (v) => isStatus(v),
      check: (r, v) => r === v },
  ],
  rejects: [
    { says: 'anything other than a status throws an error that names the value as given',
      from: 'doc comment: "Throws an error that names the value as given if it is anything other than a status, including an old spelling."',
      when: (v) => !isStatus(v),
      check: (e, v) => e instanceof Error && String(e.message).includes(v) },
  ],
  pure: true,
  unsaid: [
    { ask: 'What is the exact wording of the error?', input: ['in-review'] },
  ],
});

const rowGen = gen.record({
  id: gen.string({ max: 3, chars: 'lower' }),
  status: gen.any(gen.of(...STATUSES), gen.map(dressed, (d) => d.text), notStatus, gen.of('in-review', 'Draft', ''), anyText),
});

const inCodeUnitOrder = (a) => a.every((x, i) => i === 0 || a[i - 1] <= x);
const inLocaleOrder = (a) => a.every((x, i) => i === 0 || a[i - 1].localeCompare(x) <= 0);

contract('readStatuses', readStatuses, {
  file: 'src/index.ts',
  inputs: [gen.array(rowGen, { max: 8 })],
  ensures: [
    { says: 'there is one result row per input row, with the same ids in the same order',
      from: 'doc comment: "Each row with its status, or no status."',
      check: (r, rows) => r.rows.length === rows.length && r.rows.every((x, i) => x.id === rows[i].id) },
    { says: 'each row has the status that readStatus gives its stored value',
      from: 'doc comment: "Reads many rows together" / "Each row with its status, or no status."',
      check: (r, rows) => r.rows.every((x, i) => x.status === readStatus(rows[i].status)) },
    { says: 'unreadable lists each stored value that read as no status, once, exactly as stored',
      from: 'doc comment: "Each distinct original value that read as no status, once, ... exactly as it was stored."',
      check: (r, rows) => {
        const want = [...new Set(rows.filter((x) => readStatus(x.status) === null).map((x) => x.status))];
        return r.unreadable.length === want.length && want.every((w) => r.unreadable.includes(w));
      } },
    { says: 'unreadable is sorted',
      from: 'doc comment: "...once, sorted, exactly as it was stored."',
      check: (r) => inCodeUnitOrder(r.unreadable) || inLocaleOrder(r.unreadable) },
  ],
  pure: true,
  unsaid: [
    { ask: 'Is "unreadable" sorted by code unit or by locale (is "B" before "a")?', input: [[{ id: '1', status: 'a' }, { id: '2', status: 'B' }]] },
    { ask: 'What does an empty list of rows give?', input: [[]] },
  ],
});
