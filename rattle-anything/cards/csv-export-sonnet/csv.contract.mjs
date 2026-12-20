import { buildRequisitionsCsv } from '<trials>/b/csv-export/sonnet/src/index.ts';

const BOM = '\uFEFF';
const HEADER = 'Requisition ID,Title,Status,Openings,Filled,Created';
const STATUSES = ['open', 'on_hold', 'filled', 'cancelled'];
const LETTERS = 'abcdefghij'.split('');
const T0 = Date.UTC(2024, 0, 1);

// plain titles only: quoting of odd characters is unsaid
const plainTitle = gen.string({ max: 12, chars: 'alnum' });
const title = gen.any(plainTitle, gen.of(undefined, null, ''));

// a valid requisition, id is one letter (so ties on time must sort by id)
const validReq = (id) => (s) => {
  const openings = gen.nat(20)(s);
  const filled = gen.int(0, openings)(s);
  const t = gen.nat(4)(s); // few distinct times so ties happen
  const r = { id, status: gen.of(...STATUSES)(s), openings, filled, createdAt: new Date(T0 + t * 86400000) };
  const ti = title(s);
  if (ti !== undefined || gen.bool()(s)) r.title = ti; // sometimes absent
  return r;
};

// valid list with unique single-letter ids, in a shuffled order
const validList = (s) => {
  const n = gen.nat(8)(s);
  const pool = [...LETTERS];
  const ids = [];
  for (let i = 0; i < n; i++) ids.push(pool.splice(gen.nat(pool.length - 1)(s), 1)[0]);
  return ids.map((id) => validReq(id)(s));
};

// a valid list plus one defective requisition with a distinctive id
const defects = [
  (r, s) => ({ ...r, status: gen.of('Open', 'OPEN', 'closed', '', 'on-hold', ' open', 'filled ')(s) }),
  (r, s) => ({ ...r, openings: gen.of(-1, 1.5, NaN, Infinity, -0.5, 0.1)(s) }),
  (r, s) => ({ ...r, filled: gen.of(-1, 1.5, NaN, Infinity, -3)(s) }),
  (r, s) => ({ ...r, filled: r.openings + 1 + gen.nat(3)(s) }),
  (r, s) => ({ ...r, createdAt: new Date(NaN) }),
];
const badList = (s) => {
  const list = validList(s);
  const bad = defects[gen.nat(defects.length - 1)(s)]({
    id: 'req-' + gen.string({ min: 1, max: 6, chars: 'alnum' })(s) + '-bad',
    status: 'open', openings: 2, filled: 1, createdAt: new Date(T0), title: 'x',
  }, s);
  list.splice(gen.nat(list.length)(s), 0, bad);
  return list;
};
const isBad = (list) => list.some((r) => String(r.id).endsWith('-bad'));

const body = (out) => out.slice(BOM.length).split('\r\n');
const goodOut = (list) => !isBad(list);
const expectedIds = (list) =>
  [...list].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((r) => r.id);

contract('buildRequisitionsCsv', buildRequisitionsCsv, {
  file: 'src/index.ts',
  inputs: [gen.any(validList, validList, badList)],
  pure: true,
  throws: 'any',
  ensures: [
    { says: 'the text starts with a UTF-8 byte order mark',
      from: 'doc comment: "Builds the requisitions CSV: a UTF-8 byte order mark, the header row"',
      when: goodOut, check: (out) => typeof out === 'string' && out.startsWith(BOM) },
    { says: 'the first row is the header "Requisition ID,Title,Status,Openings,Filled,Created"',
      from: 'doc comment: "the header row \\"Requisition ID,Title,Status,Openings,Filled,Created\\""',
      when: goodOut, check: (out) => body(out)[0] === HEADER },
    { says: 'there is one row per requisition after the header, and nothing else',
      from: 'doc comment: "then one row per requisition"',
      when: goodOut, check: (out, list) => body(out).length === list.length + 2 && body(out).at(-1) === '' },
    { says: 'every row ends with \\r\\n (including the last, and the header)',
      from: 'doc comment: "every row ending with \\"\\r\\n\\""',
      when: goodOut, check: (out) => out.endsWith('\r\n') && !out.replace(/\r\n/g, '').includes('\n') && !out.replace(/\r\n/g, '').includes('\r') },
    { says: 'rows are in order of creation time, then id',
      from: 'doc comment: "one row per requisition in order of creation time, then id"',
      when: goodOut, check: (out, list) => {
        const ids = body(out).slice(1, -1).map((row) => row.split(',')[0]);
        const want = expectedIds(list);
        return ids.length === want.length && ids.every((x, i) => x === want[i]);
      } },
    { says: 'a missing title (absent or null) is an empty title field',
      from: 'Requisition.title doc: "a missing title (absent or null) is an empty field"',
      when: (list) => goodOut(list) && list.some((r) => r.title == null),
      check: (out, list) => {
        const rows = body(out).slice(1, -1).map((row) => row.split(','));
        const want = expectedIds(list);
        return list.every((r) => {
          if (r.title != null) return true;
          const row = rows[want.indexOf(r.id)];
          return row && row.length === 6 && row[1] === '';
        });
      } },
  ],
  rejects: [
    { says: 'throws an Error naming the requisition\'s id for an unknown status, bad openings/filled, filled over openings, or invalid creation time',
      from: 'doc comment: "Throws an Error naming the requisition\'s id when a requisition has an unknown status, openings or filled that is not a whole number of at least 0, filled greater than openings, or an invalid creation time."',
      when: isBad,
      check: (error, list) => error instanceof Error && error.message.includes(list.find((r) => String(r.id).endsWith('-bad')).id) },
  ],
  unsaid: [
    { ask: 'How is a title with a comma, quote or line break written?', input: [[{ id: 'a', title: 'Dev, "Senior"\nLead', status: 'open', openings: 1, filled: 0, createdAt: new Date(T0) }]] },
    { ask: 'Is the Status column the raw value ("on_hold") or a label? And which date format is Created?', input: [[{ id: 'a', title: 't', status: 'on_hold', openings: 1, filled: 0, createdAt: new Date(T0) }]] },
    { ask: 'With no requisitions, is it just the byte order mark and header?', input: [[]] },
    { ask: 'Are two requisitions with the same id accepted?', input: [[{ id: 'a', title: 't', status: 'open', openings: 1, filled: 0, createdAt: new Date(T0) }, { id: 'a', title: 'u', status: 'open', openings: 1, filled: 0, createdAt: new Date(T0) }]] },
    { ask: 'Is "then id" numeric-aware (r2 before r10) or plain text order?', input: [[{ id: 'r10', title: 't', status: 'open', openings: 1, filled: 0, createdAt: new Date(T0) }, { id: 'r2', title: 't', status: 'open', openings: 1, filled: 0, createdAt: new Date(T0) }]] },
    { ask: 'Is a title starting with = + - or @ (spreadsheet formula) written as is?', input: [[{ id: 'a', title: '=SUM(A1)', status: 'open', openings: 1, filled: 0, createdAt: new Date(T0) }]] },
  ],
});
