import { readStatus, writeStatus, readStatuses } from '<trials>/b/status-normalize/haiku/src/index.ts';

const STATUSES = ['draft', 'review', 'published', 'claimed', 'merged'];
const isStatus = (v) => STATUSES.includes(v);
const status = gen.of(...STATUSES);
const spaces = gen.string({ max: 3, chars: ' ' });
const cased = gen.map(gen.tuple(status, gen.array(gen.bool(), { min: 9, max: 9 })),
  ([s, flips]) => [...s].map((c, i) => (flips[i] ? c.toUpperCase() : c)).join(''));
const decorated = gen.map(gen.tuple(spaces, cased, spaces), ([a, s, b]) => a + s + b);
const nonStatus = gen.map(gen.string({ max: 10, chars: 'alnum' }), (s) => 'q' + s);
const anyText = gen.any(decorated, nonStatus, gen.string({ max: 10 }), status);

contract('readStatus', readStatus, {
  file: 'src/index.ts',
  inputs: [anyText],
  ensures: [
    { says: 'the result is one of the five statuses, or null',
      from: 'doc comment: "Reads a stored value as a status ... A value that is no status reads as `null`" (return type SandboxStatus | null)',
      check: (r) => r === null || isStatus(r) },
    { says: 'a status with upper or lower case and spaces around it reads as that status',
      from: 'doc comment: "The value is cleaned first (ends trimmed, lowercased ...)"',
      when: (t) => isStatus(t.trim().toLowerCase()),
      check: (r, t) => r === t.trim().toLowerCase() },
    { says: 'a value that is no status reads as null, never as the nearest one',
      from: 'doc comment: "A value that is no status reads as `null`, never as the nearest one"',
      when: (t) => t.startsWith('q') && /^q[a-zA-Z0-9]*$/.test(t),
      check: (r) => r === null },
  ],
  pure: true,
  unsaid: [
    { ask: 'Which old spellings are known (e.g. "in-review", "in review")?', input: ['in-review'] },
    { ask: 'Is a status with "-" or "_" around it cleaned the same as spaces?', input: ['-draft-'] },
    { ask: 'Does an empty string read as null?', input: [''] },
    { ask: 'Is a tab or newline around a status trimmed?', input: ['\tdraft\n'] },
  ],
});

contract('writeStatus', writeStatus, {
  file: 'src/index.ts',
  inputs: [gen.any(status, decorated, nonStatus, gen.string({ max: 10 }), gen.of('in-review', 'Draft', ''))],
  ensures: [
    { says: 'a status is written as itself',
      from: 'doc comment: "a status is written as itself"',
      when: (v) => isStatus(v), check: (r, v) => r === v },
  ],
  rejects: [
    { says: 'anything other than a status throws an error that names the value as given',
      from: 'doc comment: "Throws an error that names the value as given if it is anything other than a status, including an old spelling"',
      when: (v) => !isStatus(v),
      check: (e, v) => e instanceof Error && (String(e.message).includes(v) || String(e.message).includes(JSON.stringify(v).slice(1, -1))) },
  ],
  pure: true,
  unsaid: [{ ask: 'What error type is thrown for a non-status?', input: ['nope'] }],
});

const storedRow = gen.record({ id: gen.string({ max: 4, chars: 'alnum' }), status: anyText });
const lookup = (r, t) => r.rows;
contract('readStatuses', readStatuses, {
  file: 'src/index.ts',
  inputs: [gen.array(storedRow, { max: 8 })],
  ensures: [
    { says: 'every row comes back with the same id, in the same order',
      from: 'doc comment: "Each row with its status, or no status" (ReadStatusRow keeps its id)',
      check: (r, rows) => r.rows.length === rows.length && r.rows.every((x, i) => x.id === rows[i].id) },
    { says: 'each row has the status readStatus gives for its stored value',
      from: 'doc comment: "Reads many rows together" / "A row read back: its id and its status, or null for no status"',
      check: (r, rows) => r.rows.every((x, i) => x.status === readStatus(rows[i].status)) },
    { says: 'unreadable lists each value that read as no status once, exactly as stored',
      from: 'doc comment: "Each distinct original value that read as no status, once, ... exactly as it was stored"',
      check: (r, rows) => {
        const want = new Set(rows.filter((x) => readStatus(x.status) === null).map((x) => x.status));
        return r.unreadable.length === want.size && new Set(r.unreadable).size === want.size && r.unreadable.every((u) => want.has(u));
      } },
    { says: 'unreadable is sorted',
      from: 'doc comment: "Each distinct original value ... once, sorted"',
      check: (r) => r.unreadable.every((u, i) => i === 0 || r.unreadable[i - 1] <= u) },
  ],
  pure: true,
  pick: (r) => ({ rows: r.rows.length, unreadable: r.unreadable }),
  unsaid: [
    { ask: 'What sort order is used for unreadable (code units or locale)?', input: [[{ id: 'a', status: 'b' }, { id: 'b', status: 'B' }, { id: 'c', status: 'Z' }]] },
    { ask: 'What does an empty list give?', input: [[]] },
  ],
});
