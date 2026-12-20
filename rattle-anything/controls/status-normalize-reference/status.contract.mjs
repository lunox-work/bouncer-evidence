import { readStatus, writeStatus, readStatuses } from '<trials>/b/status-normalize/reference/src/index.ts';

const STATUSES = ['draft', 'review', 'published', 'claimed', 'merged'];
const status = gen.of(...STATUSES);
const ws = gen.of('', ' ', '  ', '\t', ' \n');
const mixCase = (s) => (src) => [...s].map((c) => (gen.bool()(src) ? c.toUpperCase() : c)).join('');
const noisy = (src) => { const s = status(src); return ws(src) + mixCase(s)(src) + ws(src); };
const normOf = (t) => t.trim().toLowerCase();
const junk = gen.string({ min: 0, max: 8, chars: 'lower' });
// strings that are clearly not a status (a status plus extra letters, or other letters)
const notStatus = gen.any(
  gen.map(gen.tuple(status, gen.of('zq', 'xx', 'qz')), ([s, x]) => s + x),
  gen.map(gen.tuple(gen.of('zq', 'xx'), status), ([x, s]) => x + s),
  gen.map(gen.string({ min: 1, max: 6, chars: 'qxzj' }), (s) => s),
);

contract('readStatus', readStatus, {
  file: 'src/index.ts',
  inputs: [gen.any(noisy, notStatus, junk)],
  requires: [],
  throws: 'any',
  ensures: [
    { says: 'the result is one of the five statuses, or null',
      from: 'doc comment: "SandboxStatus ... \\"draft\\", \\"review\\", \\"published\\", \\"claimed\\" and \\"merged\\"" and readStatus returns SandboxStatus | null',
      check: (r) => r === null || STATUSES.includes(r) },
    { says: 'a status with different capitals or spaces around the ends reads as that status',
      from: 'doc comment: "The value is cleaned first (ends trimmed, lowercased ...)"',
      when: (t) => STATUSES.includes(normOf(t)),
      check: (r, t) => r === normOf(t) },
    { says: 'a value that is not a status (a status with extra letters on it) reads as null, never the nearest status',
      from: 'doc comment: "A value that is no status reads as `null`, never as the nearest one."',
      when: (t) => !STATUSES.includes(normOf(t)) && /^[qxzj]*$/.test(normOf(t).replace(/draft|review|published|claimed|merged/, '')) && /(zq|xx|qz)|^[qxzj]+$/.test(normOf(t)),
      check: (r) => r === null },
  ],
  pure: true,
  unsaid: [
    { ask: 'Which old spellings count as known (e.g. "in-review", "in review")?', input: ['in-review'] },
    { ask: 'Is a value with separators at the ends (e.g. "-draft") a status?', input: ['-draft'] },
    { ask: 'Does the empty string read as null?', input: [''] },
    { ask: 'Does a separator run between letters of a status ("dra ft") read as a status?', input: ['dra ft'] },
  ],
});

contract('writeStatus', writeStatus, {
  file: 'src/index.ts',
  inputs: [gen.any(status, noisy, notStatus, junk, gen.of('in-review', 'Draft', 'DRAFT', ' draft'))],
  requires: [],
  throws: 'any',
  ensures: [
    { says: 'a status is written as itself',
      from: 'doc comment: "a status is written as itself"',
      when: (v) => STATUSES.includes(v),
      check: (r, v) => r === v },
  ],
  rejects: [
    { says: 'anything other than a status throws an error that names the value as given (old spellings too)',
      from: 'doc comment: "Throws an error that names the value as given if it is anything other than a status, including an old spelling."',
      when: (v) => !STATUSES.includes(v),
      check: (e, v) => e instanceof Error && e.message.includes(v) },
  ],
  pure: true,
  unsaid: [
    { ask: 'What type of error is thrown (Error, TypeError, RangeError)?', input: ['nope'] },
    { ask: 'What does writing the empty string do?', input: [''] },
  ],
});

const rowGen = gen.map(
  gen.tuple(gen.string({ min: 1, max: 4, chars: 'alnum' }), gen.any(noisy, notStatus, junk)),
  ([id, st]) => ({ id, status: st }),
);
contract('readStatuses', readStatuses, {
  file: 'src/index.ts',
  inputs: [gen.array(rowGen, { min: 0, max: 8 })],
  requires: [],
  throws: 'any',
  mutates: false,
  ensures: [
    { says: 'there is one result row per stored row, with the same id',
      from: 'doc comment: "rows: Each row with its status, or no status."',
      check: (r, rows) => r.rows.length === rows.length && r.rows.every((x, i) => x.id === rows[i].id) },
    { says: 'each row reads as the same status readStatus gives its stored value',
      from: 'doc comment: "Reads many rows together" (a row read back has its status, or null)',
      check: (r, rows) => r.rows.every((x, i) => x.status === readStatus(rows[i].status)) },
    { says: 'unreadable lists each stored value that read as no status, once, exactly as stored',
      from: 'doc comment: "Each distinct original value that read as no status, once, sorted, exactly as it was stored."',
      check: (r, rows) => {
        const want = new Set(rows.filter((_, i) => r.rows[i] && r.rows[i].status === null).map((x) => x.status));
        const got = r.unreadable;
        return got.length === new Set(got).size && got.length === want.size && got.every((g) => want.has(g));
      } },
    { says: 'unreadable is sorted (for plain lowercase values)',
      from: 'doc comment: "...once, sorted, exactly as it was stored."',
      when: (rows) => rows.every((x) => /^[a-z]*$/.test(x.status)),
      check: (r) => r.unreadable.every((v, i, a) => i === 0 || a[i - 1] <= v) },
  ],
  pure: true,
  unsaid: [
    { ask: 'Does the result keep the input row order?', input: [[{ id: 'b', status: 'draft' }, { id: 'a', status: 'merged' }]] },
    { ask: 'How are unreadable values sorted when they have capitals or unicode?', input: [[{ id: '1', status: 'Zed' }, { id: '2', status: 'apple' }, { id: '3', status: 'é' }]] },
    { ask: 'Are duplicate ids kept as separate rows?', input: [[{ id: 'x', status: 'draft' }, { id: 'x', status: 'review' }]] },
  ],
});
