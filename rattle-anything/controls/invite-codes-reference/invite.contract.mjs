// invite.contract.mjs: scenario contract for InviteRegistry
import { InviteRegistry } from '<trials>/b/invite-codes/reference/src/index.ts';

const DAY = 86400000;
const T0 = Date.UTC(2026, 0, 1);
const WHO = ['ann', 'bob', 'cy'];
const TASKS = ['t1', 't2', 't3'];

const op = gen.any(
  gen.map(gen.of(...TASKS), (task) => ({ k: 'create', task })),
  gen.map(gen.of(...TASKS), (task) => ({ k: 'createRace', task })),
  gen.map(gen.of(0, 1, 1000, DAY, 13 * DAY, 14 * DAY - 1, 14 * DAY, 14 * DAY + 1, 20 * DAY), (ms) => ({ k: 'tick', ms })),
  gen.record({ k: gen.of('redeem'), ci: gen.nat(7), who: gen.of(...WHO), v: gen.nat(4), p: gen.nat(12) }),
  gen.record({ k: gen.of('redeem'), ci: gen.nat(7), who: gen.of(...WHO), v: gen.nat(4), p: gen.nat(12) }),
  gen.record({ k: gen.of('redeemText'), text: gen.string({ max: 12, chars: 'alnum' }), who: gen.of(...WHO) }),
  gen.record({ k: gen.of('race'), ci: gen.nat(7), w1: gen.of(...WHO), w2: gen.of(...WHO), v: gen.nat(4), p: gen.nat(12) }),
  gen.record({ k: gen.of('revoke'), ci: gen.nat(7) }),
  gen.record({ k: gen.of('access'), who: gen.of(...WHO), task: gen.of(...TASKS) }),
  gen.record({ k: gen.of('tasksFor'), who: gen.of(...WHO) }),
  gen.record({ k: gen.of('list'), task: gen.of(...TASKS) }),
);

const input = gen.record({
  seed: gen.nat(1000000),
  delays: gen.array(gen.nat(3), { min: 1, max: 6 }),
  ops: gen.array(op, { min: 1, max: 30 }),
});

const strip = (c) => c && { code: c.code, taskId: c.taskId, createdAt: c.createdAt?.getTime?.(), expiresAt: c.expiresAt?.getTime?.(), state: c.state, usedBy: c.usedBy, usedAt: c.usedAt?.getTime?.(), hasUsedBy: 'usedBy' in c, hasUsedAt: 'usedAt' in c };

async function scenario({ seed, delays, ops }) {
  let now = T0;
  let dn = 0;
  const lag = async () => { const n = delays[dn++ % delays.length]; for (let i = 0; i < n; i++) await Promise.resolve(); };
  const mem = new Map();
  const store = {
    async get(k) { await lag(); const v = mem.get(k); return v === undefined ? undefined : structuredClone(v); },
    async set(k, v) { await lag(); mem.set(k, structuredClone(v)); },
  };
  let s = seed || 1;
  const randomInt = (bound) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s >> 8) % Math.min(bound, 3)); };
  const reg = new InviteRegistry({ store, now: () => new Date(now), randomInt });

  const model = []; // {code, task, createdAt, usedBy, usedAt, revoked}
  const access = new Set();
  const log = [];
  const norm = (x) => x.replace(/[\s-]/g, '').toUpperCase();
  const typed = (code, v, p) => {
    const i = 1 + (p % Math.max(1, code.length - 1));
    if (v === 0) return code;
    if (v === 1) return code.toLowerCase();
    if (v === 2) return code.slice(0, i) + ' ' + code.slice(i);
    if (v === 3) return code.slice(0, i) + '-' + code.slice(i);
    return code.toLowerCase().slice(0, i) + '-' + code.toLowerCase().slice(i);
  };
  const facts = (m) => {
    const age = now - m.createdAt;
    return { used: !!m.usedBy, revoked: m.revoked, live: age < 14 * DAY, expired: age > 14 * DAY };
  };
  const attempt = async (m, text, who, v) => {
    const f = facts(m);
    const had = access.has(who + '|' + m.task);
    let res, threw = false;
    try { res = await reg.redeem(text, who); } catch (e) { threw = true; res = String(e); }
    if (!threw && res && res.ok === true) { m.usedBy = m.usedBy || who; m.usedAt = m.usedAt ?? now; access.add(who + '|' + m.task); }
    return { f, had, res, threw, v, task: m.task, who };
  };
  try {
    for (const o of ops) {
      if (o.k === 'tick') { now += o.ms; continue; }
      if (o.k === 'create') {
        let c, threw = false;
        try { c = await reg.create(o.task); } catch (e) { threw = true; c = String(e); }
        if (threw) { log.push({ t: 'create', threw, c }); continue; }
        model.push({ code: c.code, task: o.task, createdAt: now, revoked: false });
        log.push({ t: 'create', task: o.task, now, c: strip(c) });
      } else if (o.k === 'createRace') {
        const rs = await Promise.all([reg.create(o.task), reg.create(o.task)].map((p) => p.then((c) => ({ c }), (e) => ({ e: String(e) }))));
        for (const r of rs) if (r.c) model.push({ code: r.c.code, task: o.task, createdAt: now, revoked: false });
        log.push({ t: 'createRace', threw: rs.some((r) => r.e), codes: rs.map((r) => r.c?.code) });
      } else if (o.k === 'redeem') {
        if (!model.length) continue;
        const m = model[o.ci % model.length];
        const text = typed(m.code, o.v, o.p);
        const r = await attempt(m, text, o.who, o.v);
        log.push({ t: 'redeem', text, ...r });
      } else if (o.k === 'redeemText') {
        const known = model.some((m) => norm(m.code) === norm(o.text));
        if (known || o.text.length === 0 && false) continue;
        let res, threw = false;
        try { res = await reg.redeem(o.text, o.who); } catch (e) { threw = true; res = String(e); }
        log.push({ t: 'redeemUnknown', text: o.text, res, threw });
      } else if (o.k === 'race') {
        if (!model.length) continue;
        const m = model[o.ci % model.length];
        const f = facts(m);
        const text = typed(m.code, o.v, o.p);
        const had = [o.w1, o.w2].map((w) => access.has(w + '|' + m.task));
        const rs = await Promise.all([o.w1, o.w2].map((w) => reg.redeem(text, w).then((r) => ({ r }), (e) => ({ e: String(e) }))));
        const oks = rs.filter((x) => x.r && x.r.ok === true).length;
        const who = rs.map((x, i) => (x.r && x.r.ok === true ? [o.w1, o.w2][i] : null)).filter(Boolean);
        for (const w of who) { m.usedBy = m.usedBy || w; m.usedAt = m.usedAt ?? now; access.add(w + '|' + m.task); }
        log.push({ t: 'race', f, oks, threw: rs.some((x) => x.e), eligible: o.w1 !== o.w2 && !had[0] && !had[1] && !f.used && !f.revoked && f.live });
      } else if (o.k === 'revoke') {
        if (!model.length) continue;
        const m = model[o.ci % model.length];
        const f = facts(m);
        let threw = false;
        try { await reg.revoke(m.code); } catch (e) { threw = true; }
        if (!threw) m.revoked = true;
        log.push({ t: 'revoke', f, threw });
      } else if (o.k === 'access') {
        let got, threw = false;
        try { got = await reg.hasAccess(o.who, o.task); } catch (e) { threw = true; }
        log.push({ t: 'access', got, threw, want: access.has(o.who + '|' + o.task) });
      } else if (o.k === 'tasksFor') {
        let got, threw = false;
        try { got = await reg.tasksFor(o.who); } catch (e) { threw = true; }
        const want = TASKS.filter((t) => access.has(o.who + '|' + t));
        log.push({ t: 'tasksFor', threw, got: got && [...new Set(got)].sort(), want });
      } else if (o.k === 'list') {
        let got, threw = false;
        try { got = await reg.list(o.task); } catch (e) { threw = true; }
        const mine = model.filter((m) => m.task === o.task).map((m) => ({ code: m.code, createdAt: m.createdAt, usedBy: m.usedBy, usedAt: m.usedAt, revoked: m.revoked, ...facts(m) }));
        log.push({ t: 'list', threw, got: got && got.map(strip), mine });
      }
    }
  } catch (e) {
    log.push({ t: 'scenarioError', e: String(e) });
  }
  log.push({ t: 'distinct', codes: model.map((m) => m.code) });
  return { log };
}

const R = (r, t) => r.log.filter((x) => x.t === t);

contract('InviteRegistry (scenario)', scenario, {
  file: 'src/index.ts',
  inputs: [input],
  throws: 'any',
  pure: true,
  pick: (r) => r.log.length + ' events',
  ensures: [
    { says: 'a new code is unused, belongs to the task, and is made at the clock\'s time',
      from: 'create doc: "Creates a code for a task at the clock\'s current time. The new code is unused"',
      check: (r) => R(r, 'create').every((x) => !x.threw && x.c.taskId === x.task && x.c.state === 'unused' && x.c.createdAt === x.now && typeof x.c.code === 'string' && x.c.code.length > 0) },
    { says: 'a new code expires exactly 14 days after it was made',
      from: 'create doc: "expires 14 days later"; ticket: "expire after 14 days"',
      check: (r) => R(r, 'create').every((x) => x.threw || x.c.expiresAt === x.c.createdAt + 14 * 86400000) },
    { says: 'no two codes in one registry are the same, even when the random source repeats itself',
      from: 'create doc: "a code that would repeat one already in the registry is drawn again"',
      check: (r) => R(r, 'distinct').every((x) => new Set(x.codes).size === x.codes.length) },
    { says: 'a code that is unused, not revoked, inside 14 days, for a contributor without access, redeems and grants that task',
      from: 'redeem doc: "granting access to the code\'s task"; ticket: "redeeming one grants access to that task"',
      check: (r) => R(r, 'redeem').every((x) => !(x.f.live && !x.f.used && !x.f.revoked && !x.had) || (!x.threw && x.res.ok === true && x.res.taskId === x.task)) },
    { says: 'the code is accepted lowercase, with a space, or with a "-" in it',
      from: 'redeem doc: "The code is read however it is typed: lowercase, with spaces, or with a \'-\' in it"',
      check: (r) => R(r, 'redeem').every((x) => x.v === 0 || !(x.f.live && !x.f.used && !x.f.revoked && !x.had) || (!x.threw && x.res.ok === true)) },
    { says: 'a code that was already used cannot be redeemed again, by anyone',
      from: 'ticket: "Codes are single-use"',
      check: (r) => R(r, 'redeem').every((x) => !x.f.used || (!x.threw && x.res.ok === false)) },
    { says: 'redeeming a used code before it expires, for someone without access, fails with reason "used"',
      from: 'RedeemFailureReason type includes "used"; ticket: "Codes are single-use"',
      check: (r) => R(r, 'redeem').every((x) => !(x.f.used && x.f.live && !x.had) || (!x.threw && x.res.ok === false && x.res.reason === 'used')) },
    { says: 'two people redeeming the same code at once: at most one gets in, and one does when the code is good',
      from: 'ticket: "Codes are single-use"',
      check: (r) => R(r, 'race').every((x) => !x.threw && x.oks <= 1 && (!x.eligible || x.oks === 1)) },
    { says: 'an unused code older than 14 days fails with reason "expired"',
      from: 'ticket: "expire after 14 days"; RedeemFailureReason type includes "expired"',
      check: (r) => R(r, 'redeem').every((x) => !(x.f.expired && !x.f.used && !x.f.revoked && !x.had) || (!x.threw && x.res.ok === false && x.res.reason === 'expired')) },
    { says: 'a revoked code fails with reason "revoked"',
      from: 'revoke doc: "Revokes a code"; RedeemFailureReason type includes "revoked"',
      check: (r) => R(r, 'redeem').every((x) => !(x.f.revoked && !x.f.used && x.f.live && !x.had) || (!x.threw && x.res.ok === false && x.res.reason === 'revoked')) },
    { says: 'someone who already has access to the code\'s task is refused with "already has access"',
      from: 'RedeemFailureReason type includes "already has access"',
      check: (r) => R(r, 'redeem').every((x) => !(x.had && x.f.live && !x.f.used && !x.f.revoked) || (!x.threw && x.res.ok === false && x.res.reason === 'already has access')) },
    { says: 'a code that was never made fails with reason "unknown" instead of throwing',
      from: 'RedeemFailureReason type includes "unknown"; RedeemResult: "a failure with a reason"',
      check: (r) => R(r, 'redeemUnknown').every((x) => !x.threw && x.res.ok === false && x.res.reason === 'unknown') },
    { says: 'revoking a used code throws',
      from: 'revoke doc: "Throws if the code has been used"',
      check: (r) => R(r, 'revoke').every((x) => !x.f.used || x.threw) },
    { says: 'revoking an unused code inside 14 days does not throw',
      from: 'revoke doc: "Revokes a code. Throws if the code has been used" (the only stated reason to throw)',
      check: (r) => R(r, 'revoke').every((x) => x.f.used || !x.f.live || x.f.revoked || !x.threw) },
    { says: 'hasAccess is true exactly for tasks the contributor redeemed a code for',
      from: 'hasAccess doc: "Whether a contributor has access to a task"; ticket: "redeeming one grants access to that task"',
      check: (r) => R(r, 'access').every((x) => !x.threw && x.got === x.want) },
    { says: 'tasksFor lists exactly the tasks the contributor redeemed a code for',
      from: 'tasksFor doc: "The tasks a contributor has access to"',
      check: (r) => R(r, 'tasksFor').every((x) => !x.threw && JSON.stringify(x.got) === JSON.stringify(x.want)) },
    { says: 'list shows every code made for the task, and only those, once each',
      from: 'list doc: "Lists a task\'s codes with their state"',
      check: (r) => R(r, 'list').every((x) => !x.threw && x.got.length === x.mine.length && x.mine.every((m) => x.got.filter((g) => g.code === m.code).length === 1)) },
    { says: 'a used code is listed as "used" with who used it and when; other codes show no user',
      from: 'ticket: "Redeemed codes show who used them"; InviteCode doc: "Who used the code; present only when it was used"',
      check: (r) => R(r, 'list').every((x) => x.threw || x.mine.every((m) => {
        const g = x.got.find((y) => y.code === m.code);
        if (!g) return false;
        return m.usedBy ? g.state === 'used' && g.usedBy === m.usedBy && g.usedAt === m.usedAt : g.usedBy === undefined && g.usedAt === undefined && g.state !== 'used';
      })) },
    { says: 'a listed code that is unused shows "unused" inside 14 days and "expired" after; a revoked one shows "revoked"',
      from: 'CodeState doc: "A code\'s state as the company sees it"; ticket: "expire after 14 days"; list doc: "with their state at the clock\'s current time"',
      check: (r) => R(r, 'list').every((x) => x.threw || x.mine.every((m) => {
        const g = x.got.find((y) => y.code === m.code);
        if (!g || m.usedBy) return true;
        if (m.revoked && m.live) return g.state === 'revoked';
        if (m.revoked) return true;
        if (m.live) return g.state === 'unused';
        if (m.expired) return g.state === 'expired';
        return true;
      })) },
    { says: 'a listed code carries its task, creation time and expiry 14 days later',
      from: 'InviteCode doc: "its code, when it was made, when it expires, and its state"',
      check: (r) => R(r, 'list').every((x) => x.threw || x.mine.every((m) => {
        const g = x.got.find((y) => y.code === m.code);
        return !g || (g.createdAt === m.createdAt && g.expiresAt === m.createdAt + 14 * 86400000);
      })) },
  ],
  unsaid: [
    { ask: 'Is a code valid at exactly 14 days after it was made?', input: [{ seed: 7, delays: [0], ops: [{ k: 'create', task: 't1' }, { k: 'tick', ms: 14 * DAY }, { k: 'redeem', ci: 0, who: 'ann', v: 0, p: 0 }] }], pick: (r) => R(r, 'redeem').map((x) => x.res) },
    { ask: 'Does a refused redeem ("already has access") use the code up?', input: [{ seed: 7, delays: [0], ops: [{ k: 'create', task: 't1' }, { k: 'create', task: 't1' }, { k: 'redeem', ci: 0, who: 'ann', v: 0, p: 0 }, { k: 'redeem', ci: 1, who: 'ann', v: 0, p: 0 }, { k: 'redeem', ci: 1, who: 'bob', v: 0, p: 0 }] }], pick: (r) => R(r, 'redeem').map((x) => x.res.ok ? 'ok' : x.res.reason) },
    { ask: 'Does an empty or whitespace-only code count as "unknown"?', input: [{ seed: 7, delays: [0], ops: [{ k: 'redeemText', text: '', who: 'ann' }] }], pick: (r) => R(r, 'redeemUnknown').map((x) => x.threw ? x.res : x.res) },
    { ask: 'Can a code be revoked twice, or after it expired?', input: [{ seed: 7, delays: [0], ops: [{ k: 'create', task: 't1' }, { k: 'revoke', ci: 0 }, { k: 'revoke', ci: 0 }, { k: 'tick', ms: 20 * DAY }, { k: 'revoke', ci: 0 }] }], pick: (r) => R(r, 'revoke').map((x) => x.threw ? 'throws' : 'ok') },
    { ask: 'Does revoking read the code however it is typed, as redeem does?', input: [{ seed: 7, delays: [0], ops: [{ k: 'create', task: 't1' }] }], pick: (r) => R(r, 'create').map((x) => x.c.code) },
    { ask: 'Is a used code listed as "used" even after the 14 days pass?', input: [{ seed: 7, delays: [0], ops: [{ k: 'create', task: 't1' }, { k: 'redeem', ci: 0, who: 'ann', v: 0, p: 0 }, { k: 'tick', ms: 20 * DAY }, { k: 'list', task: 't1' }] }], pick: (r) => R(r, 'list').map((x) => x.got.map((g) => g.state)) },
  ],
});
