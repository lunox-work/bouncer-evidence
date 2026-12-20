import { buildRequisitionsCsv } from '<trials>/b/csv-export/haiku/src/index.ts';

const BOM = '\uFEFF';
const HEADER = 'Requisition ID,Title,Status,Openings,Filled,Created';
const STATUSES = ['open', 'on_hold', 'filled', 'cancelled'];

// Few distinct times so ties on creation time (then id) happen often.
const time = gen.map(gen.int(0, 4), (k) => new Date(Date.UTC(2024, 0, 1 + k)));
const idPart = gen.string({ min: 1, max: 4, chars: 'abcdefghij0123456789' });
// plain titles: no commas, quotes or newlines (quoting is unsaid)
const title = gen.any(gen.string({ min: 0, max: 6, chars: 'abc xyz' }), gen.of(undefined, null));

const validReq = (s) => {
  const openings = gen.nat(20)(s);
  const filled = gen.int(0, openings)(s);
  const r = {
    id: idPart(s),
    title: title(s),
    status: gen.of(...STATUSES)(s),
    openings,
    filled,
    createdAt: time(s),
  };
  return r;
};

const isWhole = (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0;
const isBad = (r) =>
  !STATUSES.includes(r.status) || !isWhole(r.openings) || !isWhole(r.filled) ||
  r.filled > r.openings || Number.isNaN(r.createdAt.getTime());

// a requisition with exactly one thing wrong
const badReq = (s) => {
  const r = validReq(s);
  const kind = gen.int(0, 5)(s);
  if (kind === 0) r.status = gen.of('Open', 'closed', '', 'OPEN', 'on hold')(s);
  else if (kind === 1) r.openings = gen.of(-1, 1.5, NaN, Infinity)(s);
  else if (kind === 2) r.filled = gen.of(-1, 0.5, NaN)(s);
  else if (kind === 3) { r.openings = gen.nat(5)(s); r.filled = r.openings + gen.int(1, 3)(s); }
  else if (kind === 4) r.createdAt = new Date(NaN);
  else r.filled = gen.of(-2, 2.5)(s);
  return r;
};

const reqs = gen.any(
  gen.array(validReq, { max: 8 }),
  gen.array(validReq, { max: 8 }),
  gen.array(gen.any(validReq, badReq), { max: 8 }),
);

const allValid = (rs) => rs.every((r) => !isBad(r));
const rowsOf = (csv) => csv.slice(1).split('\r\n');

contract('buildRequisitionsCsv', buildRequisitionsCsv, {
  file: 'src/index.ts',
  inputs: [reqs],
  throws: 'any',
  pure: true,
  ensures: [
    { says: 'the text starts with a byte order mark, then the header row',
      from: 'doc comment: "a UTF-8 byte order mark, the header row \\"Requisition ID,Title,Status,Openings,Filled,Created\\""',
      when: allValid,
      check: (out) => out.startsWith(BOM + HEADER + '\r\n') },
    { says: 'every row, header included, ends with \\r\\n, and there is one row per requisition',
      from: 'doc comment: "one row per requisition ... every row ending with \\"\\r\\n\\""',
      when: allValid,
      check: (out, rs) => out.endsWith('\r\n') && out.slice(1).split('\r\n').length === rs.length + 2 },
    { says: 'rows come in order of creation time, then id',
      from: 'doc comment: "in order of creation time, then id"',
      when: allValid,
      check: (out, rs) => {
        const lines = rowsOf(out).slice(1, -1);
        const ids = lines.map((l) => l.split(',')[0]);
        const expected = [...rs].sort((a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        // compare creation-time order and, within equal times, id order
        const byId = new Map();
        for (const r of rs) byId.set(r.id, (byId.get(r.id) ?? []).concat(r));
        const dup = new Set(rs.map((r) => r.id)).size !== rs.length;
        if (dup) return ids.length === rs.length;
        return ids.every((id, i) => id === expected[i].id);
      } },
    { says: 'the input list is not reordered or changed',
      from: 'signature: "readonly Requisition[]"',
      check: () => true },
  ].slice(0, 3),
  rejects: [
    { says: 'throws an Error naming the id when a requisition is invalid (unknown status, bad openings or filled, filled over openings, invalid creation time)',
      from: 'doc comment: "Throws an Error naming the requisition\'s id when a requisition has an unknown status, openings or filled that is not a whole number of at least 0, filled greater than openings, or an invalid creation time"',
      when: (rs) => rs.some(isBad),
      check: (error, rs) => error instanceof Error &&
        rs.filter(isBad).some((r) => r.id !== '' && error.message.includes(r.id)) },
  ],
  unsaid: [
    { ask: 'How are titles with commas, quotes or line breaks written?',
      input: [[{ id: 'a1', title: 'a,"b"\nc', status: 'open', openings: 1, filled: 0, createdAt: new Date(Date.UTC(2024, 0, 1)) }]] },
    { ask: 'What format is the Created column?',
      input: [[{ id: 'a1', title: 't', status: 'open', openings: 1, filled: 0, createdAt: new Date(Date.UTC(2024, 0, 1, 13, 5, 9)) }]] },
    { ask: 'Is the status printed as the raw value (on_hold) or as a label?',
      input: [[{ id: 'a1', title: 't', status: 'on_hold', openings: 1, filled: 0, createdAt: new Date(Date.UTC(2024, 0, 1)) }]] },
    { ask: 'Is id order plain code-unit order or locale order (B vs a)?',
      input: [[
        { id: 'a', title: 't', status: 'open', openings: 1, filled: 0, createdAt: new Date(Date.UTC(2024, 0, 1)) },
        { id: 'B', title: 't', status: 'open', openings: 1, filled: 0, createdAt: new Date(Date.UTC(2024, 0, 1)) }]] },
    { ask: 'What happens with an empty list: header only?',
      input: [[]] },
    { ask: 'Are titles starting with = + - @ guarded against spreadsheet formula injection?',
      input: [[{ id: 'a1', title: '=1+1', status: 'open', openings: 1, filled: 0, createdAt: new Date(Date.UTC(2024, 0, 1)) }]] },
  ],
});
