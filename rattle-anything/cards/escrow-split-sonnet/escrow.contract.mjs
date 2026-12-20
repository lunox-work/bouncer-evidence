import { splitBounty, createEscrowHandler } from '<trials>/b/escrow-split/sonnet/src/index.ts';

const MAX = Number.MAX_SAFE_INTEGER;
const bounty = gen.any(gen.int(0, 100000), gen.int(0, MAX), gen.of(0, 1, 9999, 10001, MAX, MAX - 1));
const bps = gen.any(gen.int(0, 10000), gen.of(0, 1, 7500, 9999, 10000));

// ---- splitBounty ----
contract('splitBounty', splitBounty, {
  file: 'src/index.ts',
  inputs: [bounty, bps],
  requires: [
    { says: 'bounty is a whole number of at least 0', check: (b, s) => Number.isSafeInteger(b) && b >= 0 },
    { says: 'share is a whole number from 0 to 10000', check: (b, s) => Number.isInteger(s) && s >= 0 && s <= 10000 },
  ],
  ensures: [
    { says: 'the two releases add up to the bounty',
      from: 'BountySplit doc: "they always add up to the bounty"',
      check: (r, b) => r.hiddenTests + r.uat === b },
    { says: 'the hidden-test release is the share of the bounty, rounded down, exactly',
      from: 'splitBounty doc: "the hidden-test release (the share, rounded down) ... exact for any bounty up to Number.MAX_SAFE_INTEGER"',
      check: (r, b, s) => BigInt(r.hiddenTests) === (BigInt(b) * BigInt(s)) / 10000n },
    { says: 'the UAT release is the rest of the bounty',
      from: 'BountySplit doc: "The UAT release: the rest of the bounty"',
      check: (r, b) => r.uat === b - r.hiddenTests },
    { says: 'both releases are whole numbers, not negative',
      from: 'Release doc: "The amount released, in whole minor units"',
      check: (r) => Number.isSafeInteger(r.hiddenTests) && Number.isSafeInteger(r.uat) && r.hiddenTests >= 0 && r.uat >= 0 },
  ],
  pure: true,
  unsaid: [
    { ask: 'What does splitBounty do for a share above 10000 or below 0?', input: [1000, 10001] },
    { ask: 'What does splitBounty do for a non-whole share (e.g. 33.5 bps)?', input: [1000, 33.5] },
  ],
});

// ---- createEscrowHandler: scenario ----
const kinds = ['hidden-tests-passed', 'hidden-tests-failed', 'uat-approved'];
const step = gen.record({
  kind: gen.of(...kinds),
  id: gen.of('a', 'b', 'c'),
  concurrent: gen.bool(), // deliver the same event twice at the same time
  failStore: gen.of(false, false, false, true), // the store rejects this call's save
});
const scenarioInput = gen.record({
  bounty: gen.any(gen.int(0, 10000), gen.int(0, MAX), gen.of(1, 2, 3, 100)),
  bps: gen.any(gen.of(undefined, undefined), gen.int(0, 10000), gen.of(0, 7500, 10000)),
  steps: gen.array(step, { min: 0, max: 8 }),
});

async function scenario(c) {
  let state; let failNext = false;
  let saves = 0;
  const store = {
    async get() { return state === undefined ? undefined : structuredClone(state); },
    async set(s) { if (failNext) { failNext = false; throw new Error('store down'); } saves++; state = structuredClone(s); },
  };
  const task = c.bps === undefined ? { bounty: c.bounty } : { bounty: c.bounty, hiddenTestShareBps: c.bps };
  const h = createEscrowHandler(task, store);
  const log = [];
  for (const st of c.steps) {
    const ev = { id: st.id, kind: st.kind };
    const before = state === undefined ? undefined : structuredClone(state);
    const entry = { kind: st.kind, before };
    if (st.failStore) {
      failNext = true;
      try { await h.handle(ev); entry.failRes = 'resolved'; } catch (e) { entry.failRes = 'rejected:' + e.message; }
      failNext = false;
      entry.afterFail = state === undefined ? undefined : structuredClone(state);
    } else if (st.concurrent) {
      const rs = await Promise.allSettled([h.handle(ev), h.handle(ev)]);
      entry.settled = rs.map((r) => r.status === 'fulfilled' ? 'ok' : 'err:' + r.reason?.message);
    } else {
      try { await h.handle(ev); entry.res = 'ok'; } catch (e) { entry.res = 'err:' + e.message; }
    }
    log.push(entry);
  }
  return { log, final: state, bounty: c.bounty, bps: c.bps };
}

const total = (s) => (s ? s.releases.reduce((a, r) => a + r.amount, 0) : 0);
const count = (s, k) => (s ? s.releases.filter((r) => r.kind === k).length : 0);
const passedHappened = (c) => c.steps.some((s) => s.kind === 'hidden-tests-passed');
const uatBeforePass = (c) => { // a uat-approved step handled (no store failure) before any pass step
  for (const s of c.steps) { if (s.kind === 'hidden-tests-passed') return false; if (s.kind === 'uat-approved') return true; }
  return false;
};
const share = (c) => BigInt(c.bounty) * BigInt(c.bps ?? 7500) / 10000n;

contract('createEscrowHandler', scenario, {
  file: 'src/index.ts',
  inputs: [scenarioInput],
  pick: (r) => ({ bounty: r.bounty, bps: r.bps, final: r.final }),
  throws: 'any',
  ensures: [
    { says: 'the hidden-test share is released at most once, and the UAT release at most once',
      from: 'ticket: "Release happens once per task" / "Remaining balance is released exactly once"; handle doc: "Money moves once"',
      check: (r) => count(r.final, 'hidden-tests') <= 1 && count(r.final, 'uat') <= 1 },
    { says: 'the amount released never exceeds the bounty',
      from: 'BountySplit doc: "they always add up to the bounty"',
      check: (r) => total(r.final) <= r.bounty },
    { says: 'the hidden-test release is the share of the bounty (default 7500 bps), rounded down',
      from: 'ticket: "Amount is derived from the bounty, never hard-coded", "default 75%"; EscrowTask doc: "by default 7500"; splitBounty doc: "rounded down"',
      check: (r) => { const x = r.final?.releases.find((q) => q.kind === 'hidden-tests'); return !x || BigInt(x.amount) === share(r); } },
    { says: 'a UAT release makes the releases add up to exactly the bounty',
      from: 'ticket: "release the remaining escrow balance"; "Task shows the bounty as fully released"',
      check: (r) => count(r.final, 'uat') === 0 || total(r.final) === r.bounty },
    { says: 'when no run ever passed, nothing is released',
      from: 'ticket: "A failed run releases nothing"; handle doc: UAT before the share rejects',
      when: (c) => !passedHappened(c),
      check: (r) => !r.final || r.final.releases.length === 0 },
    { says: 'UAT approval before the hidden-test share was released is rejected with an error saying the hidden tests have not passed',
      from: 'handle doc: "Rejects with an error saying the hidden tests have not passed when \\"uat-approved\\" is handled before the hidden-test share was released"',
      when: (c) => c.steps.length > 0 && c.steps[0].kind === 'uat-approved' && !c.steps[0].failStore && !c.steps[0].concurrent,
      check: (r) => /hidden/i.test(r.log[0].res) && r.log[0].res.startsWith('err:') && /not pass|haven't pass|have not passed|not passed/i.test(r.log[0].res) },
    { says: 'a store failure records nothing, and the handler rejects',
      from: 'handle doc: "Rejects with the store\'s error when the store rejects; nothing is recorded"',
      check: (r) => r.log.every((e) => e.failRes === undefined || e.failRes === 'resolved' || JSON.stringify(e.afterFail) === JSON.stringify(e.before)) },
    { says: 'after a passed run on a task with a bounty and a share strictly between 0 and 100%, status is "partially released", and after UAT it is "fully released"',
      from: 'EscrowStatus type; ticket: "record a partial release ..."; "Task shows the bounty as fully released"',
      when: (c) => c.bounty >= 10000 && (c.bps ?? 7500) > 0 && (c.bps ?? 7500) < 10000,
      check: (r) => { const f = r.final; if (!f) return true; if (count(f, 'uat') === 1) return f.status === 'fully released'; if (count(f, 'hidden-tests') === 1) return f.status === 'partially released'; return f.status === 'locked'; } },
  ],
  unsaid: [
    { ask: 'What is the status of a task with a bounty of 0: "pro bono", or something else, and does it ever release anything?', input: [{ bounty: 0, bps: undefined, steps: [{ kind: 'hidden-tests-passed', id: 'a', concurrent: false, failStore: false }] }] },
    { ask: 'If hidden tests fail and then a later run passes (different event id), is the share released?', input: [{ bounty: 1000, bps: undefined, steps: [{ kind: 'hidden-tests-failed', id: 'a', concurrent: false, failStore: false }, { kind: 'hidden-tests-passed', id: 'b', concurrent: false, failStore: false }] }] },
    { ask: 'If the hidden-test share is 100% (10000 bps), what happens when UAT is approved: a zero release, or nothing recorded?', input: [{ bounty: 1000, bps: 10000, steps: [{ kind: 'hidden-tests-passed', id: 'a', concurrent: false, failStore: false }, { kind: 'uat-approved', id: 'b', concurrent: false, failStore: false }] }] },
    { ask: 'Does a hidden-tests-failed event after the share was released claw anything back or change status?', input: [{ bounty: 1000, bps: undefined, steps: [{ kind: 'hidden-tests-passed', id: 'a', concurrent: false, failStore: false }, { kind: 'hidden-tests-failed', id: 'b', concurrent: false, failStore: false }] }] },
  ],
});
