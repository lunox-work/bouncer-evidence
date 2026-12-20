// invite.contract.mjs: InviteRegistry scenario contract
import { InviteRegistry } from '<trials>/b/invite-codes/sonnet/src/index.ts';

const DAY = 86400000;
const T0 = Date.UTC(2026, 0, 1);
const TASKS = ['t1', 't2', 't3'];
const PEOPLE = ['ann', 'bo', 'cy'];

function memStore(delays) {
  const m = new Map();
  let i = 0;
  const wait = () => new Promise((r) => setTimeout(r, delays.length ? delays[i++ % delays.length] : 0));
  return {
    async get(k) { await wait(); return m.has(k) ? m.get(k) : undefined; },
    async set(k, v) { await wait(); m.set(k, v); },
  };
}

// a code as a person might type it: exact, lowercase, with spaces, or with a "-"
function variant(code, kind) {
  const mid = Math.max(1, Math.floor(code.length / 2));
  switch (kind) {
    case 'exact': return code;
    case 'lower': return code.toLowerCase();
    case 'space': return code.slice(0, mid) + ' ' + code.slice(mid);
    case 'dash': return code.slice(0, mid) + '-' + code.slice(mid);
    case 'lower-dash': return (code.slice(0, mid) + '-' + code.slice(mid)).toLowerCase();
  }
  return code;
}

async function scenario({ steps, delays, rnd }) {
  let nowMs = T0;
  let rn = 0, fallback = 0;
  const reg = new InviteRegistry({
    store: memStore(delays),
    now: () => new Date(nowMs),
    // a small, repeating source first (to force repeats), then a moving one so it always ends
    randomInt: (bound) => (rn < rnd.length ? rnd[rn++] % bound : (fallback++ * 7 + 3) % bound),
  });
  const codes = []; // model of each created code
  const out = { creates: [], redeems: [], revokes: [], lists: [], access: [], tasksFor: [], threw: null };
  try {
    for (const s of steps) {
      if (s.op === 'create') {
        const c = await reg.create(s.task);
        const model = { code: c.code, task: s.task, createdMs: nowMs, usedBy: null, revoked: false };
        out.creates.push({ result: c, task: s.task, at: nowMs, priorCodes: codes.map((x) => x.code) });
        codes.push(model);
      } else if (s.op === 'advance') {
        nowMs += s.ms;
      } else if (!codes.length) {
        continue;
      } else if (s.op === 'redeem') {
        const m = codes[s.idx % codes.length];
        const typed = variant(m.code, s.kind);
        const had = new Set(codes.filter((x) => x.usedBy === s.who).map((x) => x.task));
        const r = await reg.redeem(typed, s.who);
        const ageMs = nowMs - m.createdMs;
        out.redeems.push({ r, m: { ...m }, typedKind: s.kind, who: s.who, ageMs, alreadyHadTask: had.has(m.task) });
        if (r.ok) m.usedBy = s.who;
      } else if (s.op === 'revoke') {
        const m = codes[s.idx % codes.length];
        let threw = false;
        try { await reg.revoke(m.code); } catch { threw = true; }
        out.revokes.push({ m: { ...m }, threw, ageMs: nowMs - m.createdMs });
        if (!threw) m.revoked = true;
      } else if (s.op === 'list') {
        const l = await reg.list(s.task);
        out.lists.push({ task: s.task, l, codes: codes.map((x) => ({ ...x })), nowMs });
      } else if (s.op === 'access') {
        const g = await reg.hasAccess(s.who, s.task);
        const t = await reg.tasksFor(s.who);
        out.access.push({ g, t, who: s.who, task: s.task, codes: codes.map((x) => ({ ...x })) });
      }
    }
  } catch (e) {
    out.threw = String(e && e.message || e);
    throw e;
  }
  return out;
}

const step = (s) => {
  const op = gen.of('create', 'create', 'redeem', 'redeem', 'redeem', 'revoke', 'list', 'access', 'advance', 'advance')(s);
  const base = { op };
  if (op === 'create') base.task = gen.of(...TASKS)(s);
  if (op === 'redeem') {
    base.idx = gen.nat(5)(s);
    base.who = gen.of(...PEOPLE)(s);
    base.kind = gen.of('exact', 'exact', 'lower', 'space', 'dash', 'lower-dash')(s);
  }
  if (op === 'revoke') base.idx = gen.nat(5)(s);
  if (op === 'list') base.task = gen.of(...TASKS)(s);
  if (op === 'access') { base.who = gen.of(...PEOPLE)(s); base.task = gen.of(...TASKS)(s); }
  if (op === 'advance') base.ms = gen.of(1, 1000, DAY, 13 * DAY, 14 * DAY - 1, 14 * DAY + 1, 20 * DAY)(s);
  return base;
};

const input = gen.record({
  steps: gen.array(step, { min: 1, max: 14 }),
  delays: gen.array(gen.of(0, 0, 1, 3), { min: 0, max: 4 }),
  rnd: gen.array(gen.nat(3), { min: 0, max: 12 }),
});

contract('InviteRegistry (scenario)', scenario, {
  file: 'src/index.ts',
  inputs: [input],
  ensures: [
    { says: 'a new code is unused, for the task asked, made at the clock time',
      from: 'create doc: "Creates a code for a task at the clock\'s current time. The new code is unused"',
      when: (i) => i.steps.some((s) => s.op === 'create'),
      check: (o) => o.creates.every((c) => c.result.state === 'unused' && c.result.taskId === c.task && c.result.createdAt.getTime() === c.at) },
    { says: 'a new code expires exactly 14 days after it was made',
      from: 'create doc: "expires 14 days later"; ticket: "expire after 14 days"',
      when: (i) => i.steps.some((s) => s.op === 'create'),
      check: (o) => o.creates.every((c) => c.result.expiresAt.getTime() === c.at + 14 * DAY) },
    { says: 'a new code never repeats one already in the registry',
      from: 'create doc: "a code that would repeat one already in the registry is drawn again"',
      when: (i) => i.steps.filter((s) => s.op === 'create').length > 1,
      check: (o) => o.creates.every((c) => !c.priorCodes.includes(c.result.code)) },
    { says: 'a code that is unused, unrevoked and under 14 days old redeems, however it is typed (lowercase, spaces, "-")',
      from: 'redeem doc: "The code is read however it is typed: lowercase, with spaces, or with a \\"-\\" in it"',
      when: (i) => i.steps.some((s) => s.op === 'redeem'),
      check: (o) => o.redeems.every((x) => {
        const fresh = x.m.usedBy === null && !x.m.revoked && x.ageMs < 14 * DAY && !x.alreadyHadTask;
        return !fresh || (x.r.ok === true && x.r.taskId === x.m.task);
      }) },
    { says: 'a code that was already used cannot be redeemed again, by anyone',
      from: 'ticket: "Codes are single-use"',
      when: (i) => i.steps.some((s) => s.op === 'redeem'),
      check: (o) => o.redeems.every((x) => x.m.usedBy === null || x.r.ok === false) },
    { says: 'a code more than 14 days old cannot be redeemed',
      from: 'ticket: "expire after 14 days"',
      when: (i) => i.steps.some((s) => s.op === 'redeem'),
      check: (o) => o.redeems.every((x) => x.ageMs <= 14 * DAY || x.r.ok === false) },
    { says: 'a revoked code cannot be redeemed',
      from: 'redeem failure reasons include "revoked"; revoke doc: "Revokes a code."',
      when: (i) => i.steps.some((s) => s.op === 'redeem'),
      check: (o) => o.redeems.every((x) => !x.m.revoked || x.r.ok === false) },
    { says: 'revoking a used code throws; revoking an unused code does not',
      from: 'revoke doc: "Revokes a code. Throws if the code has been used."',
      when: (i) => i.steps.some((s) => s.op === 'revoke'),
      check: (o) => o.revokes.every((x) => x.m.usedBy !== null ? x.threw : (x.m.revoked || x.ageMs >= 14 * DAY || !x.threw)) },
    { says: 'a redeemed code lists as used, by whom',
      from: 'ticket: "Redeemed codes show who used them"; InviteCode: "Who used the code; present only when it was used."',
      when: (i) => i.steps.some((s) => s.op === 'list'),
      check: (o) => o.lists.every((e) => e.l.every((c) => {
        const m = e.codes.find((x) => x.code === c.code);
        return !m || m.usedBy === null || (c.state === 'used' && c.usedBy === m.usedBy && c.usedAt instanceof Date);
      })) },
    { says: 'usedBy is present only on used codes',
      from: 'InviteCode doc: "Who used the code; present only when it was used."',
      when: (i) => i.steps.some((s) => s.op === 'list'),
      check: (o) => o.lists.every((e) => e.l.every((c) => c.state === 'used' || (c.usedBy === undefined && c.usedAt === undefined))) },
    { says: 'list shows exactly the task\'s codes, each once',
      from: 'list doc: "Lists a task\'s codes with their state"',
      when: (i) => i.steps.some((s) => s.op === 'list'),
      check: (o) => o.lists.every((e) => {
        const want = e.codes.filter((x) => x.task === e.task).map((x) => x.code).sort();
        const got = e.l.map((c) => c.code).sort();
        return JSON.stringify(want) === JSON.stringify(got) && e.l.every((c) => c.taskId === e.task);
      }) },
    { says: 'an unused code past 14 days lists as expired; a fresh unused one lists as unused',
      from: 'CodeState / list doc: "with their state at the clock\'s current time"; ticket: "expire after 14 days"',
      when: (i) => i.steps.some((s) => s.op === 'list'),
      check: (o) => o.lists.every((e) => e.l.every((c) => {
        const m = e.codes.find((x) => x.code === c.code);
        if (!m || m.usedBy !== null || m.revoked) return true;
        const age = e.nowMs - m.createdMs;
        if (age < 14 * DAY) return c.state === 'unused';
        if (age > 14 * DAY) return c.state === 'expired';
        return true;
      })) },
    { says: 'access matches redemptions: a contributor has a task exactly when they redeemed a code for it',
      from: 'redeem doc: "granting access to the code\'s task"; hasAccess/tasksFor docs',
      when: (i) => i.steps.some((s) => s.op === 'access'),
      check: (o) => o.access.every((a) => {
        const has = a.codes.some((x) => x.usedBy === a.who && x.task === a.task);
        const tasks = [...new Set(a.codes.filter((x) => x.usedBy === a.who).map((x) => x.task))].sort();
        return a.g === has && JSON.stringify([...a.t].sort()) === JSON.stringify(tasks);
      }) },
  ],
  pure: false,
  unsaid: [
    { ask: 'Redeeming at exactly 14 days after creation: still valid or expired?', input: [{ steps: [{ op: 'create', task: 't1' }, { op: 'advance', ms: 14 * DAY }, { op: 'redeem', idx: 0, who: 'ann', kind: 'exact' }], delays: [], rnd: [] }] },
    { ask: 'Redeeming a code you already redeemed: reason "used" or "already has access"?', input: [{ steps: [{ op: 'create', task: 't1' }, { op: 'redeem', idx: 0, who: 'ann', kind: 'exact' }, { op: 'redeem', idx: 0, who: 'ann', kind: 'exact' }], delays: [], rnd: [] }] },
    { ask: 'A contributor redeeming a second code for a task they already have: refused, and is the code spent?', input: [{ steps: [{ op: 'create', task: 't1' }, { op: 'create', task: 't1' }, { op: 'redeem', idx: 0, who: 'ann', kind: 'exact' }, { op: 'redeem', idx: 1, who: 'ann', kind: 'exact' }, { op: 'list', task: 't1' }], delays: [], rnd: [] }] },
    { ask: 'Revoking a code that is expired or already revoked: allowed?', input: [{ steps: [{ op: 'create', task: 't1' }, { op: 'revoke', idx: 0 }, { op: 'revoke', idx: 0 }], delays: [], rnd: [] }] },
    { ask: 'What does list show for a revoked code older than 14 days: revoked or expired?', input: [{ steps: [{ op: 'create', task: 't1' }, { op: 'revoke', idx: 0 }, { op: 'advance', ms: 20 * DAY }, { op: 'list', task: 't1' }], delays: [], rnd: [] }] },
    { ask: 'Two people redeeming the same code at the same time: does exactly one win?', input: [{ steps: [{ op: 'create', task: 't1' }, { op: 'redeem', idx: 0, who: 'ann', kind: 'exact' }, { op: 'redeem', idx: 0, who: 'bo', kind: 'lower' }], delays: [3], rnd: [] }] },
  ],
  pick: (o) => ({ redeems: o.redeems.map((x) => [x.who, x.typedKind, x.ageMs, x.r]), revokes: o.revokes.map((x) => [x.threw, x.m.usedBy]), lists: o.lists.map((e) => e.l) }),
});
