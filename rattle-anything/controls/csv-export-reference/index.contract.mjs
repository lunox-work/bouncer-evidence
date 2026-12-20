// index.contract.mjs
import { buildRequisitionsCsv } from '<trials>/b/csv-export/reference/src/index.ts';

const BOM = '\uFEFF';
const HEADER = 'Requisition ID,Title,Status,Openings,Filled,Created';
const STATUSES = ['open', 'on_hold', 'filled', 'cancelled'];
const T = [0, 1000, 86400000, 86400000 + 1, 1700000000000, 1700000000001];

const pad = (n) => String(n).padStart(2, '0');
const id = gen.map(gen.int(0, 40), (n) => `R${pad(n)}`);
const title = gen.any(gen.of(undefined, null, ''), gen.string({ min: 1, max: 8, chars: 'alnum' }));
const when = gen.map(gen.of(...T), (t) => new Date(t));

const validReq = (s) => {
  const openings = gen.nat(50)(s);
  const filled = gen.int(0, openings)(s);
  const r = { id: id(s), status: gen.of(...STATUSES)(s), openings, filled, createdAt: when(s) };
  const t = title(s);
  if (t !== undefined || gen.bool()(s)) r.title = t; // sometimes absent
  return r;
};

const uniqueIds = (reqs) => {
  const seen = new Set();
  return reqs.filter((r) => !seen.has(r.id) && seen.add(r.id));
};
const validList = (s) => uniqueIds(gen.array(validReq, { max: 12 })(s));

const badStatus = gen.any(gen.of('Open', 'OPEN', 'closed', '', ' open', 'on-hold', 'filled '), gen.string({ max: 6 }));
const badCount = gen.of(-1, 1.5, NaN, Infinity, -Infinity, 0.1, 2 ** 53, -0.5);
const badReq = (s) => {
  const base = validReq(s);
  base.id = 'BAD' + gen.string({ min: 1, max: 4, chars: 'alnum' })(s);
  const kind = gen.int(0, 4)(s);
  if (kind === 0) base.status = STATUSES.includes(badStatus(s)) ? 'nope' : badStatus(s);
  else if (kind === 1) base.openings = badCount(s);
  else if (kind === 2) base.filled = badCount(s);
  else if (kind === 3) { base.openings = gen.nat(20)(s); base.filled = base.openings + gen.int(1, 5)(s); }
  else base.createdAt = new Date(NaN);
  return base;
};
const badList = (s) => {
  const list = validList(s);
  const bad = badReq(s);
  list.splice(gen.int(0, list.length)(s), 0, bad);
  return list;
};

const isBad = (r) =>
  !STATUSES.includes(r.status) ||
  !Number.isInteger(r.openings) || r.openings < 0 ||
  !Number.isInteger(r.filled) || r.filled < 0 ||
  r.filled > r.openings ||
  Number.isNaN(r.createdAt.getTime());
const anyBad = (list) => list.some(isBad);

const lines = (csv) => csv.slice(1).split('\r\n');

contract('buildRequisitionsCsv', buildRequisitionsCsv, {
  file: 'src/index.ts',
  inputs: [gen.any(validList, validList, badList)],
  requires: [],
  ensures: [
    { says: 'the text starts with a UTF-8 byte order mark',
      from: 'doc comment: "Builds the requisitions CSV: a UTF-8 byte order mark, the header row ..."',
      when: (l) => !anyBad(l),
      check: (r) => r.charCodeAt(0) === 0xFEFF },
    { says: 'right after the byte order mark comes the header row "Requisition ID,Title,Status,Openings,Filled,Created"',
      from: 'doc comment: "the header row \\"Requisition ID,Title,Status,Openings,Filled,Created\\""',
      when: (l) => !anyBad(l),
      check: (r) => r.startsWith(BOM + HEADER + '\r\n') },
    { says: 'every row ends with \\r\\n, so the text ends with \\r\\n',
      from: 'doc comment: "every row ending with \\"\\\\r\\\\n\\""',
      when: (l) => !anyBad(l),
      check: (r) => r.endsWith('\r\n') && !/(^|[^\r])\n/.test(r.slice(1)) },
    { says: 'there is one row for each requisition, after the header',
      from: 'doc comment: "then one row per requisition"',
      when: (l) => !anyBad(l),
      check: (r, l) => { const ls = lines(r); return ls.length === l.length + 2 && ls[ls.length - 1] === ''; } },
    { says: 'rows come in order of creation time, then id',
      from: 'doc comment: "one row per requisition in order of creation time, then id"',
      when: (l) => !anyBad(l),
      check: (r, l) => {
        const want = [...l].sort((a, b) => (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((x) => x.id);
        const got = lines(r).slice(1, -1).map((row) => row.split(',')[0]);
        return JSON.stringify(want) === JSON.stringify(got);
      } },
    { says: 'a requisition with no title (absent or null) has an empty title field; a plain title is written as is',
      from: 'Requisition.title doc: "a missing title (absent or null) is an empty field"',
      when: (l) => !anyBad(l),
      check: (r, l) => {
        const byId = new Map(l.map((x) => [x.id, x]));
        return lines(r).slice(1, -1).every((row) => {
          const f = row.split(',');
          const q = byId.get(f[0]);
          return f.length === 6 && f[1] === (q.title ?? '');
        });
      } },
  ],
  rejects: [
    { says: 'throws an Error that names the requisition id when a requisition has an unknown status, bad openings or filled, filled above openings, or an invalid creation time',
      from: 'doc comment: "Throws an Error naming the requisition\'s id when a requisition has an unknown status, openings or filled that is not a whole number of at least 0, filled greater than openings, or an invalid creation time."',
      when: (l) => anyBad(l),
      check: (e, l) => e instanceof Error && l.filter(isBad).some((x) => e.message.includes(x.id)) },
  ],
  pure: true,
  unsaid: [
    { ask: 'Are titles with a comma, quote or line break wrapped in quotes?', input: [[{ id: 'R01', title: 'a,"b"\nc', status: 'open', openings: 1, filled: 0, createdAt: new Date(0) }]] },
    { ask: 'Is a title that starts with = + - or @ changed so spreadsheets do not run it as a formula?', input: [[{ id: 'R01', title: '=1+1', status: 'open', openings: 1, filled: 0, createdAt: new Date(0) }]] },
    { ask: 'Are two requisitions with the same id allowed?', input: [[{ id: 'R01', status: 'open', openings: 1, filled: 0, createdAt: new Date(0) }, { id: 'R01', status: 'filled', openings: 1, filled: 1, createdAt: new Date(0) }]] },
    { ask: 'How is the creation time written (format and time zone)?', input: [[{ id: 'R01', status: 'open', openings: 1, filled: 0, createdAt: new Date(1700000000000) }]] },
    { ask: 'Is the status written as the stored value (on_hold) or as a label?', input: [[{ id: 'R01', status: 'on_hold', openings: 1, filled: 0, createdAt: new Date(0) }]] },
    { ask: 'Is an id with a comma or quote quoted?', input: [[{ id: 'a,b', status: 'open', openings: 1, filled: 0, createdAt: new Date(0) }]] },
  ],
});
