import { InviteRegistry } from '<trials>/b/invite-codes/haiku/src/index.ts';

const DAY = 86400000;
const T0 = Date.UTC(2026, 0, 1);
const D14 = 14 * DAY;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Build a registry over an in-memory store whose calls resolve after generated delays.
function build(delays, dupDraws = 0) {
  const data = new Map();
  let call = 0;
  const wait = () => sleep(delays.length ? delays[call++ % delays.length] : 0);
  const store = {
    async get(k) { await wait(); return data.get(k); },
    async set(k, v) { await wait(); data.set(k, v); },
  };
  const clock = { t: T0 };
  let draws = 0;
  const reg = new InviteRegistry({
    store,
    now: () => new Date(clock.t),
    randomInt: (bound) => (draws++ < dupDraws ? 0 : (draws * 7919) % bound),
  });
  return { reg, clock };
}

const typed = (code, variant) => {
  if (variant === 'lower') return String(code).toLowerCase();
  if (variant === 'spaced') return ' ' + String(code).split('').join(' ') + ' ';
  if (variant === 'dashed') { const s = String(code); const h = Math.floor(s.length / 2); return s.slice(0, h) + '-' + s.slice(h); }
  return code;
};

const ids = gen.string({ min: 1, max: 6, chars: 'alnum' });
const delays = gen.array(gen.nat(3), { min: 0, max: 4 });
const advance = gen.any(
  gen.of(0, D14 - 1, D14 - 1000, D14 + 1, D14 + 1000, 15 * DAY),
  gen.int(0, 20 * DAY),
);
const variants = gen.of('exact', 'lower', 'spaced', 'dashed');
const task = gen.of('t1', 'task-2', 'T3');

// Scenario 1: create, wait, list, redeem (typed some way), redeem again, list again.
async function lifecycle({ taskId, adv, variant, who1, who2, delays }) {
  const { reg, clock } = build(delays);
  const c = await reg.create(taskId);
  clock.t = T0 + adv;
  const before = (await reg.list(taskId)).find((x) => x.code === c.code);
  const r1 = await reg.redeem(typed(c.code, variant), who1);
  const r2 = await reg.redeem(c.code, who2);
  const after = (await reg.list(taskId)).find((x) => x.code === c.code);
  const has1 = await reg.hasAccess(who1, taskId);
  const tasks1 = await reg.tasksFor(who1);
  return {
    created: { state: c.state, createdAt: +c.createdAt, expiresAt: +c.expiresAt, taskId: c.taskId },
    beforeState: before && before.state, r1, r2,
    afterState: after && after.state, afterUsedBy: after && after.usedBy,
    has1, tasks1,
  };
}
const lifeIn = gen.record({ taskId: task, adv: advance, variant: variants, who1: ids, who2: ids, delays });
const live = (r, i) => i.adv < D14;
contract('InviteRegistry lifecycle', lifecycle, {
  file: 'src/index.ts',
  inputs: [lifeIn],
  ensures: [
    { says: 'a new code is unused, made at the clock time, and expires 14 days later',
      from: 'create doc: "The new code is unused and expires 14 days later"',
      check: (r, i) => r.created.state === 'unused' && r.created.createdAt === T0 && r.created.expiresAt === T0 + D14 && r.created.taskId === i.taskId },
    { says: 'before 14 days pass the code is listed unused; after, expired',
      from: 'list doc: "Lists a task\'s codes with their state at the clock\'s current time"',
      when: (i) => i.adv !== D14,
      check: (r, i) => r.beforeState === (i.adv < D14 ? 'unused' : 'expired') },
    { says: 'a fresh code redeemed within 14 days works, however it is typed (lowercase, spaces, "-")',
      from: 'redeem doc: "The code is read however it is typed: lowercase, with spaces, or with a \\"-\\" in it"',
      when: (i) => i.adv < D14,
      check: (r) => r.r1.ok === true },
    { says: 'a code redeemed after 14 days fails as expired',
      from: 'ticket: "Codes are single-use and expire after 14 days"',
      when: (i) => i.adv > D14,
      check: (r) => r.r1.ok === false && r.r1.reason === 'expired' },
    { says: 'a code can be redeemed only once: the second redemption never succeeds',
      from: 'ticket: "Codes are single-use"',
      check: (r) => !(r.r1.ok && r.r2.ok) },
    { says: 'a redeemed code is listed as used, showing who used it',
      from: 'ticket: "Redeemed codes show who used them"',
      when: (i) => i.adv < D14,
      check: (r, i) => r.afterState === 'used' && r.afterUsedBy === i.who1 },
    { says: 'a successful redemption grants access to the code\'s task',
      from: 'redeem doc: "granting access to the code\'s task"; ticket: "redeeming one grants access to that task"',
      when: (i) => i.adv < D14,
      check: (r, i) => r.r1.ok && r.r1.taskId === i.taskId && r.has1 === true && r.tasks1.includes(i.taskId) },
  ],
  throws: 'any',
  pick: (r) => ({ r1: r.r1, r2: r.r2, before: r.beforeState, after: r.afterState, usedBy: r.afterUsedBy }),
  unsaid: [
    { ask: 'Exactly 14 days after creation, is the code still good?', input: [{ taskId: 't1', adv: D14, variant: 'exact', who1: 'a', who2: 'b', delays: [] }] },
    { ask: 'When the same person redeems twice, is the answer "used" or "already has access"?', input: [{ taskId: 't1', adv: 0, variant: 'exact', who1: 'a', who2: 'a', delays: [] }] },
  ],
});

// Scenario 2: several people redeem the same code at the same moment, with a slow store.
async function race({ taskId, delays, people }) {
  const { reg } = build(delays);
  const c = await reg.create(taskId);
  const results = await Promise.all(people.map((p) => reg.redeem(c.code, p)));
  const l = (await reg.list(taskId)).find((x) => x.code === c.code);
  const access = [];
  for (const p of people) access.push(await reg.hasAccess(p, taskId));
  return { results, usedBy: l && l.usedBy, state: l && l.state, access, people };
}
contract('InviteRegistry same-moment redemptions', race, {
  file: 'src/index.ts',
  inputs: [gen.record({ taskId: task, delays: gen.array(gen.nat(3), { min: 1, max: 6 }),
    people: gen.map(gen.array(ids, { min: 2, max: 4 }), (a) => a.map((x, i) => x + i)) })],
  ensures: [
    { says: 'when several people redeem one code at once, at most one succeeds',
      from: 'ticket: "Codes are single-use"; Store doc: "calls may take any time to resolve"',
      check: (r) => r.results.filter((x) => x.ok).length <= 1 },
    { says: 'only the person whose redemption succeeded has access, and the list names them',
      from: 'ticket: "Redeemed codes show who used them"',
      check: (r) => r.results.every((x, i) => (x.ok ? r.access[i] === true && r.usedBy === r.people[i] : true)) },
  ],
  throws: 'any',
  pick: (r) => ({ results: r.results, usedBy: r.usedBy, access: r.access }),
  unsaid: [],
});

// Scenario 3: revoking.
async function revoking({ taskId, redeemFirst, who, variant, delays }) {
  const { reg } = build(delays);
  const c = await reg.create(taskId);
  if (redeemFirst) await reg.redeem(c.code, who);
  let threw = false;
  try { await reg.revoke(c.code); } catch { threw = true; }
  const r = await reg.redeem(typed(c.code, variant), who + 'x');
  const l = (await reg.list(taskId)).find((x) => x.code === c.code);
  return { threw, r, state: l && l.state, usedBy: l && l.usedBy };
}
contract('InviteRegistry revoke', revoking, {
  file: 'src/index.ts',
  inputs: [gen.record({ taskId: task, redeemFirst: gen.bool(), who: ids, variant: variants, delays })],
  ensures: [
    { says: 'revoking a used code throws',
      from: 'revoke doc: "Throws if the code has been used"',
      when: (i) => i.redeemFirst,
      check: (r) => r.threw === true },
    { says: 'a used code is still listed as used after a failed revoke',
      from: 'revoke doc: "Throws if the code has been used"; ticket: "Redeemed codes show who used them"',
      when: (i) => i.redeemFirst,
      check: (r, i) => r.state === 'used' && r.usedBy === i.who },
    { says: 'revoking an unused code does not throw, and the code is then listed revoked',
      from: 'revoke doc: "Revokes a code. Throws if the code has been used."; CodeState has "revoked"',
      when: (i) => !i.redeemFirst,
      check: (r) => r.threw === false && r.state === 'revoked' },
    { says: 'a revoked code cannot be redeemed, and fails as revoked',
      from: 'RedeemFailureReason includes "revoked"; revoke doc: "Revokes a code"',
      when: (i) => !i.redeemFirst,
      check: (r) => r.r.ok === false && r.r.reason === 'revoked' },
  ],
  throws: 'any',
  pick: (r) => r,
  unsaid: [],
});

// Scenario 4: codes drawn again when they would repeat.
async function manyCodes({ taskIds, dupDraws, delays }) {
  const { reg } = build(delays, dupDraws);
  const made = [];
  for (const t of taskIds) made.push(await reg.create(t));
  return { codes: made.map((m) => m.code), n: made.length };
}
contract('InviteRegistry unique codes', manyCodes, {
  file: 'src/index.ts',
  inputs: [gen.record({ taskIds: gen.array(task, { min: 2, max: 5 }), dupDraws: gen.nat(40), delays })],
  ensures: [
    { says: 'no two codes created in one registry are the same',
      from: 'create doc: "a code that would repeat one already in the registry is drawn again"',
      check: (r) => new Set(r.codes).size === r.n },
  ],
  throws: 'any',
  pick: (r) => r.codes,
  unsaid: [
    { ask: 'Is a code unique across tasks too, or only within a task?', input: [{ taskIds: ['t1', 'task-2'], dupDraws: 40, delays: [] }] },
  ],
});

// Scenario 5: a code nobody made.
async function unknownCode({ text, who }) {
  const { reg } = build([]);
  return await reg.redeem(text, who);
}
contract('InviteRegistry unknown code', unknownCode, {
  file: 'src/index.ts',
  inputs: [gen.record({ text: gen.string({ max: 6, chars: 'any' }), who: ids })],
  ensures: [],
  throws: 'any',
  unsaid: [
    { ask: 'What does redeeming a code that was never made (or an empty one) answer?', input: [{ text: '', who: 'a' }] },
  ],
});
