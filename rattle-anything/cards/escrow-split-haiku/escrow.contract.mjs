import { splitBounty, createEscrowHandler } from '<trials>/b/escrow-split/haiku/src/index.ts';

const MAX = Number.MAX_SAFE_INTEGER;
const refHidden = (bounty, bps) => Number((BigInt(bounty) * BigInt(bps)) / 10000n);
const sum = (rs) => rs.reduce((a, r) => a + r.amount, 0);

// ---- splitBounty
const bounties = gen.any(gen.nat(100), gen.nat(100000), gen.int(MAX - 1000, MAX), gen.of(0, 1, 9999, 10000, 10001, MAX));
const bpsGen = gen.any(gen.int(0, 10000), gen.of(0, 1, 7500, 9999, 10000));

contract('splitBounty', splitBounty, {
  file: 'src/index.ts',
  inputs: [bounties, bpsGen],
  requires: [],
  pure: true,
  ensures: [
    { says: 'the two amounts add up to the bounty',
      from: 'doc comment: "they always add up to the bounty"',
      check: (r, b) => r.hiddenTests + r.uat === b },
    { says: 'the hidden-test amount is the share of the bounty, rounded down',
      from: 'doc comment: "the hidden-test release (the share, rounded down)"',
      check: (r, b, bps) => r.hiddenTests === refHidden(b, bps) },
    { says: 'the UAT amount is the rest of the bounty',
      from: 'doc comment: "the UAT release (the rest)"',
      check: (r, b, bps) => r.uat === b - refHidden(b, bps) },
    { says: 'both amounts are whole numbers, never negative',
      from: 'doc comment: "whole minor units" (bounty) and "exact for any bounty up to Number.MAX_SAFE_INTEGER"',
      check: (r) => Number.isSafeInteger(r.hiddenTests) && Number.isSafeInteger(r.uat) && r.hiddenTests >= 0 && r.uat >= 0 },
  ],
  unsaid: [
    { ask: 'What happens with a bounty of 0?', input: [0, 7500] },
    { ask: 'What happens when the share is above 10000 basis points?', input: [1000, 10001] },
    { ask: 'What happens with a fractional bounty?', input: [10.5, 7500] },
  ],
});

// ---- handler scenario
const taskGen = gen.record({
  bounty: gen.any(gen.nat(20), gen.nat(100000), gen.of(0, 1, 3, MAX)),
  bps: gen.any(gen.of(undefined, 7500, 0, 10000, 1, 5000), gen.int(0, 10000)),
});
const stepGen = gen.record({
  kind: gen.of('hidden-tests-passed', 'hidden-tests-failed', 'uat-approved'),
  id: gen.of('a', 'b', 'c'),
  mode: gen.of('once', 'once', 'twice-at-once', 'store-fails'),
});

async function scenario({ task: t, steps }) {
  let stored;
  let failNext = false;
  let setRejected = false;
  const tick = async () => { await Promise.resolve(); await Promise.resolve(); };
  const store = {
    async get() { await tick(); return stored === undefined ? undefined : structuredClone(stored); },
    async set(s) {
      await tick();
      if (failNext) { setRejected = true; throw new Error('store down'); }
      stored = structuredClone(s);
    },
  };
  const task = { bounty: t.bounty };
  if (t.bps !== undefined) task.hiddenTestShareBps = t.bps;
  const handler = createEscrowHandler(task, store);
  const log = [];
  for (const st of steps) {
    const before = stored === undefined ? undefined : structuredClone(stored);
    failNext = st.mode === 'store-fails';
    setRejected = false;
    const ev = { id: st.id, kind: st.kind };
    const calls = st.mode === 'twice-at-once' ? [handler.handle(ev), handler.handle({ ...ev })] : [handler.handle(ev)];
    const outs = await Promise.allSettled(calls);
    failNext = false;
    const hadHiddenBefore = !!before && before.releases.some((r) => r.kind === 'hidden-tests');
    log.push({
      ...st,
      before,
      after: stored === undefined ? undefined : structuredClone(stored),
      hadHiddenBefore,
      setRejected,
      outs: outs.map((o) => o.status === 'fulfilled'
        ? { ok: true, state: o.value }
        : { ok: false, message: String(o.reason && o.reason.message), isStoreErr: !!o.reason && o.reason.message === 'store down' }),
    });
  }
  return { bounty: t.bounty, bps: t.bps ?? 7500, log, stored };
}

const scenarioInput = gen.record({ task: taskGen, steps: gen.array(stepGen, { min: 0, max: 7 }) });
const everyState = (r) => r.log.flatMap((s) => s.outs.filter((o) => o.ok).map((o) => o.state));

contract('createEscrowHandler', scenario, {
  file: 'src/index.ts',
  inputs: [scenarioInput],
  throws: 'any',
  pick: (r) => ({ bounty: r.bounty, bps: r.bps, stored: r.stored, steps: r.log.map((s) => `${s.kind}:${s.id}:${s.mode} -> ${s.outs.map((o) => (o.ok ? o.state.status : o.message)).join('|')}`) }),
  ensures: [
    { says: 'a failed hidden-test run releases nothing',
      from: 'ticket: "A failed run releases nothing"',
      when: (i) => i.steps.length > 0 && i.steps.every((s) => s.kind === 'hidden-tests-failed'),
      check: (r) => r.stored === undefined || r.stored.releases.length === 0 },
    { says: 'money never moves twice: each kind of release is recorded at most once',
      from: 'doc comment: "Money moves once: a repeated event, or the same event delivered twice at the same time, records nothing more"; ticket: "Release happens once per task"',
      check: (r) => !r.stored || ['hidden-tests', 'uat'].every((k) => r.stored.releases.filter((x) => x.kind === k).length <= 1) },
    { says: 'the total released never exceeds the bounty',
      from: 'ticket: "Amount is derived from the bounty"; doc comment: "they always add up to the bounty"',
      check: (r) => everyState(r).every((s) => sum(s.releases) <= r.bounty) && (!r.stored || sum(r.stored.releases) <= r.bounty) },
    { says: 'the hidden-test release is the share of the bounty, rounded down',
      from: 'ticket: "release of the configured hidden-test share (default 75%)"; doc comment: "hiddenTestShareBps ... by default 7500"; splitBounty doc: "the share, rounded down"',
      check: (r) => !r.stored || r.stored.releases.filter((x) => x.kind === 'hidden-tests').every((x) => x.amount === refHidden(r.bounty, r.bps)) },
    { says: 'the UAT approval releases the rest, so the whole bounty is released',
      from: 'ticket: "release the remaining escrow balance"; doc comment: "the UAT release: the rest of the bounty"',
      when: (i) => i.task.bounty > 0 && i.steps.some((s) => s.kind === 'uat-approved'),
      check: (r) => {
        const ok = r.log.some((s) => s.kind === 'uat-approved' && s.outs.some((o) => o.ok));
        return !ok || (r.stored && sum(r.stored.releases) === r.bounty);
      } },
    { says: 'after UAT approval the task shows the bounty as fully released',
      from: 'ticket: "Task shows the bounty as fully released"',
      when: (i) => i.task.bounty > 0 && i.steps.some((s) => s.kind === 'uat-approved'),
      check: (r) => {
        const ok = r.log.some((s) => s.kind === 'uat-approved' && s.outs.some((o) => o.ok));
        return !ok || (r.stored && r.stored.status === 'fully released');
      } },
    { says: 'the state it resolves to is the state in the store',
      from: 'doc comment: "resolves to the task\'s escrow afterwards"',
      when: (i) => i.task.bounty > 0,
      check: (r) => r.log.every((s) => s.mode === 'twice-at-once' || s.after === undefined || s.outs.every((o) => !o.ok || JSON.stringify(o.state) === JSON.stringify(s.after))) },
    { says: 'approving UAT before the hidden-test share was released rejects, saying the hidden tests have not passed',
      from: 'doc comment: "Rejects with an error saying the hidden tests have not passed when \\"uat-approved\\" is handled before the hidden-test share was released"',
      when: (i) => i.task.bounty > 0 && i.steps.some((s) => s.kind === 'uat-approved'),
      check: (r) => r.log.every((s) => s.kind !== 'uat-approved' || s.hadHiddenBefore || s.outs.every((o) => !o.ok && /hidden/i.test(o.message) && /test/i.test(o.message))) },
    { says: 'when the store rejects, the handler rejects with the store\'s error and nothing is recorded',
      from: 'doc comment: "Rejects with the store\'s error when the store rejects; nothing is recorded"',
      when: (i) => i.steps.some((s) => s.mode === 'store-fails'),
      check: (r) => r.log.every((s) => !s.setRejected || (s.outs.every((o) => !o.ok && o.isStoreErr) && JSON.stringify(s.after) === JSON.stringify(s.before))) },
    { says: 'after a store failure the same event can be handled again and is recorded',
      from: 'doc comment: "the same event can be handled again"',
      when: (i) => i.steps.some((s) => s.mode === 'store-fails'),
      check: (r) => r.log.every((s, k) => {
        if (!s.setRejected || s.kind === 'hidden-tests-failed') return true;
        const nxt = r.log.slice(k + 1).find((n) => n.kind === s.kind && n.id === s.id && n.mode === 'once');
        return !nxt || nxt.outs.every((o) => o.ok) || nxt.kind === 'uat-approved';
      }) },
  ],
  unsaid: [
    { ask: 'Does a failed hidden-test run block a later passing run? (hidden-tests-failed then hidden-tests-passed)', input: [{ task: { bounty: 1000 }, steps: [{ kind: 'hidden-tests-failed', id: 'a', mode: 'once' }, { kind: 'hidden-tests-passed', id: 'b', mode: 'once' }] }] },
    { ask: 'What status does a task with a bounty of 0 show?', input: [{ task: { bounty: 0 }, steps: [{ kind: 'hidden-tests-passed', id: 'a', mode: 'once' }] }] },
    { ask: 'What does a task show after a failed run, before anything is released?', input: [{ task: { bounty: 1000 }, steps: [{ kind: 'hidden-tests-failed', id: 'a', mode: 'once' }] }] },
  ],
});
