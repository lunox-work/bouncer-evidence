import { splitBounty, createEscrowHandler } from '<trials>/b/escrow-split/reference/src/index.ts';

const MAXS = Number.MAX_SAFE_INTEGER;
const bounty = gen.any(gen.nat(100000), gen.int(0, MAXS), gen.of(0, 1, 2, 3, 9999, 10001, MAXS, MAXS - 1));
const bps = gen.any(gen.int(0, 10000), gen.of(0, 1, 2500, 5000, 7500, 9999, 10000));

contract('splitBounty', splitBounty, {
  file: 'src/index.ts',
  inputs: [bounty, bps],
  requires: [],
  ensures: [
    { says: 'the two amounts add up to the bounty exactly',
      from: 'BountySplit doc: "they always add up to the bounty"; splitBounty doc: "exact for any bounty up to Number.MAX_SAFE_INTEGER"',
      check: (r, b) => r.hiddenTests + r.uat === b },
    { says: 'the hidden-test amount is the share of the bounty, rounded down',
      from: 'splitBounty doc: "the hidden-test release (the share, rounded down)"',
      check: (r, b, s) => BigInt(r.hiddenTests) === (BigInt(b) * BigInt(s)) / 10000n },
    { says: 'both amounts are whole numbers, never negative',
      from: 'Release doc: "The amount released, in whole minor units"; BountySplit doc: "The UAT release: the rest of the bounty"',
      check: (r) => Number.isSafeInteger(r.hiddenTests) && Number.isSafeInteger(r.uat) && r.hiddenTests >= 0 && r.uat >= 0 },
  ],
  rejects: [],
  pure: true,
  unsaid: [{ ask: 'What happens for a share above 10000 basis points or a negative share?', input: [1000, 10001] },
           { ask: 'What happens for a fractional bounty?', input: [10.5, 7500] }],
});

// scenario: a fresh handler over an in-memory store, driven by steps
const kinds = ['hidden-tests-passed', 'hidden-tests-failed', 'uat-approved'];
const step = gen.record({
  kind: gen.of(...kinds),
  id: gen.of('a', 'b', 'c'),
  twice: gen.bool(),   // deliver the same event twice at the same time
  fail: gen.bool(),    // the store rejects its next set
});
const scenarioIn = gen.record({
  bounty: gen.any(gen.nat(1000), gen.int(0, MAXS), gen.of(1, 3, 100, 10001)),
  share: gen.any(gen.of(undefined, 0, 10000, 7500, 1, 9999), gen.int(0, 10000)),
  steps: gen.array(step, { min: 1, max: 8 }),
});

async function scenario({ bounty, share, steps }) {
  let state; const sets = []; let failNext = false;
  const boom = new Error('store down');
  const store = {
    async get() { return state === undefined ? undefined : structuredClone(state); },
    async set(s) {
      await Promise.resolve();
      if (failNext) { failNext = false; throw boom; }
      state = structuredClone(s); sets.push(structuredClone(s));
    },
  };
  const task = share === undefined ? { bounty } : { bounty, hiddenTestShareBps: share };
  const h = createEscrowHandler(task, store);
  const split = splitBounty(bounty, share === undefined ? 7500 : share);
  const log = [];
  for (const st of steps) {
    const before = state === undefined ? [] : state.releases.map((r) => r.kind);
    const beforeState = JSON.stringify(state);
    failNext = st.fail;
    const calls = [h.handle({ id: st.id, kind: st.kind })];
    if (st.twice) calls.push(h.handle({ id: st.id, kind: st.kind }));
    const res = await Promise.allSettled(calls);
    const storeErr = res.some((r) => r.status === 'rejected' && r.reason === boom);
    failNext = false;
    log.push({ kind: st.kind, before, beforeState, afterState: JSON.stringify(state), res: res.map((r) => r.status === 'fulfilled' ? { ok: r.value } : { err: String(r.reason && r.reason.message), isStore: r.reason === boom }), storeErr });
  }
  return { split, log, final: state, sets, bounty };
}

const allOk = (r) => r.log.flatMap((l) => l.res.map((x) => ({ l, x })));
const none = [];
contract('escrow handler scenario', scenario, {
  file: 'src/index.ts',
  inputs: [scenarioIn],
  throws: 'any',
  pick: (r) => ({ releases: r.final && r.final.releases, status: r.final && r.final.status }),
  ensures: [
    { says: 'money moves once: no kind of release is ever recorded twice, at any point',
      from: 'handle doc: "Money moves once: a repeated event, or the same event delivered twice at the same time, records nothing more."',
      check: (r) => r.sets.every((s) => new Set(s.releases.map((x) => x.kind)).size === s.releases.length) },
    { says: 'the hidden-test release is the hidden-test share of the bounty; the UAT release is the rest',
      from: 'Release/BountySplit docs: "The hidden-test release, rounded down" and "The UAT release: the rest of the bounty"',
      check: (r) => r.sets.every((s) => s.releases.every((x) => x.amount === (x.kind === 'uat' ? r.split.uat : r.split.hiddenTests))) },
    { says: 'a bounty is never released beyond its amount',
      from: 'BountySplit doc: "they always add up to the bounty"',
      check: (r) => r.sets.every((s) => s.releases.reduce((a, x) => a + x.amount, 0) <= r.bounty) },
    { says: 'a task that never saw hidden tests pass has released nothing',
      from: 'ticket: "A failed run releases nothing"',
      when: (c) => !c.steps.some((s) => s.kind === 'hidden-tests-passed'),
      check: (r) => r.sets.length === 0 || r.sets.every((s) => s.releases.length === 0) },
    { says: 'approving UAT before the hidden-test share was released is rejected with an error about hidden tests, and records nothing',
      from: 'handle doc: "Rejects with an error saying the hidden tests have not passed when \\"uat-approved\\" is handled before the hidden-test share was released."',
      check: (r) => r.log.filter((l) => l.kind === 'uat-approved' && !l.before.includes('hidden-tests') && l.res.length === 1 && !l.storeErr)
        .every((l) => l.res[0].err !== undefined && !l.res[0].isStore && /hidden/i.test(l.res[0].err) && l.afterState === l.beforeState) },
    { says: 'when the store rejects, the store error comes back and nothing is recorded',
      from: 'handle doc: "Rejects with the store\'s error when the store rejects; nothing is recorded"',
      check: (r) => r.log.filter((l) => l.storeErr && l.res.length === 1).every((l) => l.res[0].isStore && l.afterState === l.beforeState) },
    { says: 'after UAT is approved on a task whose hidden tests passed, the whole bounty is released and the status is "fully released"',
      from: 'ticket: "Task shows the bounty as fully released"; "Remaining balance is released exactly once"',
      when: (c) => c.bounty > 0 && (c.share === undefined || (c.share > 0 && c.share < 10000)),
      check: (r) => r.log.every((l) => l.kind !== 'uat-approved' || l.res.every((x) => !x.ok) || (l.res.some((x) => x.ok && x.ok.status === 'fully released' && x.ok.releases.reduce((a, y) => a + y.amount, 0) === r.bounty))) },
    { says: 'the result of handling a hidden-tests-passed event shows the hidden-test share released and status "partially released"',
      from: 'ticket: "record a partial release of the configured hidden-test share (default 75%)"; EscrowStatus "partially released"',
      when: (c) => c.bounty > 0 && (c.share === undefined || (c.share > 0 && c.share < 10000)),
      check: (r) => r.log.every((l) => l.kind !== 'hidden-tests-passed' || l.before.includes('uat') || l.res.every((x) => !x.ok) || l.res.some((x) => x.ok && x.ok.releases.some((y) => y.kind === 'hidden-tests'))) },
  ],
  unsaid: [
    { ask: 'What is the status, and is a release recorded, when the bounty is 0 (the "pro bono" status)?', input: [{ bounty: 0, share: undefined, steps: [{ kind: 'hidden-tests-passed', id: 'a', twice: false, fail: false }] }] },
    { ask: 'Is a zero-amount release recorded when the share is 0 or 10000 basis points?', input: [{ bounty: 100, share: 0, steps: [{ kind: 'hidden-tests-passed', id: 'a', twice: false, fail: false }, { kind: 'uat-approved', id: 'b', twice: false, fail: false }] }] },
    { ask: 'Does a "hidden-tests-passed" arriving after a "hidden-tests-failed" (a rerun) release money?', input: [{ bounty: 100, share: undefined, steps: [{ kind: 'hidden-tests-failed', id: 'a', twice: false, fail: false }, { kind: 'hidden-tests-passed', id: 'b', twice: false, fail: false }] }] },
    { ask: 'Does a different event id with the same kind (a second "hidden-tests-passed") release again?', input: [{ bounty: 100, share: undefined, steps: [{ kind: 'hidden-tests-passed', id: 'a', twice: false, fail: false }, { kind: 'hidden-tests-passed', id: 'b', twice: false, fail: false }] }] },
    { ask: 'Does "hidden-tests-failed" after the share was released change anything?', input: [{ bounty: 100, share: undefined, steps: [{ kind: 'hidden-tests-passed', id: 'a', twice: false, fail: false }, { kind: 'hidden-tests-failed', id: 'b', twice: false, fail: false }] }] },
  ],
});
