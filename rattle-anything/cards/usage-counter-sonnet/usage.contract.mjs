import { UsageCounter } from '<trials>/b/usage-counter/sonnet/src/index.ts';

const MAXS = Number.MAX_SAFE_INTEGER;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isCount = (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0;
const isValid = (r) =>
  typeof r.taskId === 'string' && r.taskId !== '' &&
  typeof r.contributorId === 'string' && r.contributorId !== '' &&
  isCount(r.inputTokens) && isCount(r.outputTokens) && isCount(r.costMicroDollars);

const TASKS = ['t1', 't2', 'T1'];
const CONTRIBS = ['c1', 'c2', 'c3'];
const count = gen.any(gen.nat(1000), gen.of(0, 1, MAXS, MAXS - 1), gen.nat(1000));
const badCount = gen.of(-1, 1.5, NaN, '5', undefined, null, -0.5, 0.1);
const idGen = (pool) => gen.any(gen.of(...pool), gen.of(...pool), gen.of(...pool), gen.of(''));
const field = (good, bad) => gen.any(good, good, good, bad);
const step = gen.record({
  taskId: idGen(TASKS),
  contributorId: idGen(CONTRIBS),
  inputTokens: field(count, badCount),
  outputTokens: field(count, badCount),
  costMicroDollars: field(count, badCount),
  delay: gen.nat(4),
  failStore: gen.any(gen.bool(), gen.of(false), gen.of(false)),
});

function makeStore(state) {
  const data = new Map();
  return {
    data,
    get: async (key) => { await sleep(state.delay); return data.has(key) ? structuredClone(data.get(key)) : undefined; },
    set: async (key, value) => {
      await sleep(state.delay);
      if (state.fail) throw state.error;
      data.set(key, structuredClone(value));
    },
  };
}

const zero = () => ({ i: 0n, o: 0n, c: 0n });
const add = (t, r) => { t.i += BigInt(r.inputTokens); t.o += BigInt(r.outputTokens); t.c += BigInt(r.costMicroDollars); };
const conv = (t) => ({ i: t.inputTokens, o: t.outputTokens, c: t.costMicroDollars });
const same3 = (a, b) => a.i === b.i && a.o === b.o && a.c === b.c;

async function readAll(counter, steps) {
  const task = {}, contrib = {};
  for (const t of TASKS) {
    task[t] = conv(await counter.taskTotals(t));
    for (const c of CONTRIBS) contrib[t + '|' + c] = conv(await counter.contributorTotals(t, c));
  }
  return { task, contrib };
}

function expectedOf(accepted) {
  const task = {}, contrib = {};
  for (const t of TASKS) { task[t] = zero(); for (const c of CONTRIBS) contrib[t + '|' + c] = zero(); }
  for (const r of accepted) { add(task[r.taskId], r); add(contrib[r.taskId + '|' + r.contributorId], r); }
  return { task, contrib };
}

const diff = (got, exp) => {
  const bad = [];
  for (const k of Object.keys(exp.task)) if (!same3(got.task[k], exp.task[k])) bad.push(`task ${k}`);
  for (const k of Object.keys(exp.contrib)) if (!same3(got.contrib[k], exp.contrib[k])) bad.push(`contributor ${k}`);
  return bad;
};

async function scenario({ steps, concurrent }) {
  const state = { delay: 0, fail: false, error: new Error('store down') };
  const store = makeStore(state);
  const counter = new UsageCounter(store);
  const outcomes = [];
  const accepted = [];
  const run = async (s) => {
    const r = { taskId: s.taskId, contributorId: s.contributorId, inputTokens: s.inputTokens, outputTokens: s.outputTokens, costMicroDollars: s.costMicroDollars };
    try { await counter.report(r); return { ok: true, r }; } catch (e) { return { ok: false, r, e }; }
  };
  if (concurrent) {
    state.delay = Math.max(0, ...steps.map((s) => s.delay));
    const res = await Promise.all(steps.map((s, i) => sleep(s.delay).then(() => run(s))));
    for (const o of res) outcomes.push(o);
  } else {
    for (const s of steps) {
      state.delay = s.delay; state.fail = s.failStore;
      outcomes.push(await run(s));
    }
    state.fail = false; state.delay = 0;
  }
  const failedOnStore = (s) => !concurrent && s.failStore;
  steps.forEach((s, i) => { if (outcomes[i].ok) accepted.push(outcomes[i].r); });
  const exp = expectedOf(accepted);
  let got, restarted, readError;
  try {
    got = await readAll(counter, steps);
    restarted = await readAll(new UsageCounter(store), steps);
  } catch (e) { readError = String(e); }
  return {
    concurrent,
    steps: steps.map((s, i) => ({ valid: isValid(outcomes[i].r), failStore: !concurrent && s.failStore, ok: outcomes[i].ok, storeErr: outcomes[i].e === state.error, isError: outcomes[i].e instanceof Error })),
    mismatch: got ? diff(got, expectedOfAcceptedValid(steps, outcomes, concurrent)) : ['read threw ' + readError],
    mismatchRestart: restarted ? diff(restarted, expectedOfAcceptedValid(steps, outcomes, concurrent)) : ['read threw ' + readError],
    mismatchAccepted: got ? diff(got, exp) : [],
  };
}

// what the promises say should be counted: valid reports whose store did not fail
function expectedOfAcceptedValid(steps, outcomes, concurrent) {
  const acc = [];
  steps.forEach((s, i) => {
    if (isValid(outcomes[i].r) && !(!concurrent && s.failStore)) acc.push(outcomes[i].r);
  });
  return expectedOf(acc);
}

const steps = gen.array(step, { min: 0, max: 12 });
const input = gen.record({ steps, concurrent: gen.bool() });
const sequential = (r) => !r.concurrent;

contract('UsageCounter scenario', scenario, {
  file: 'src/index.ts',
  inputs: [input],
  requires: [],
  pick: (r) => r.mismatch.length || r.mismatchRestart.length ? { mismatch: r.mismatch, afterRestart: r.mismatchRestart } : 'totals matched',
  ensures: [
    { says: 'task totals and contributor totals equal the exact sum of the valid reports (large counts included)',
      from: 'UsageTotals doc: "Exact summed totals of input tokens, output tokens and cost in micro-dollars. A task or contributor with no reports totals 0 for each."; report doc: "Adds `report` to its task\'s total and to its contributor\'s total on that task."',
      check: (r) => r.mismatch.length === 0 },
    { says: 'a new counter over the same store sees the totals already counted',
      from: 'class doc: "A new counter over the same store sees the totals already counted."',
      check: (r) => r.mismatchRestart.length === 0 },
    { says: 'a report with an empty id or a negative, fractional or non-number count is rejected with an error',
      from: 'report doc: "Rejects with an error, changing no total, if the report has an empty task or contributor id, or a count that is negative, fractional or not a number."',
      check: (r) => r.steps.every((s) => s.valid || (!s.ok && s.isError)) },
    { says: 'a valid report resolves when the store works',
      from: 'report doc: "Resolves only once the totals are saved."',
      when: (x) => sequential(x),
      check: (r) => r.steps.every((s) => !s.valid || s.failStore || s.ok) },
    { says: 'when the store\'s set rejects, report rejects with the store\'s own error and counts nothing',
      from: 'report doc: "Rejects with the store\'s error, counting nothing, if the store\'s `set` rejects."',
      when: (x) => sequential(x) && x.steps.some((s) => s.failStore),
      check: (r) => r.steps.every((s) => !(s.failStore && s.valid) || (!s.ok && s.storeErr)) },
  ],
  unsaid: [
    { ask: 'Is an infinite count (Infinity) a valid count, or rejected?', input: [{ steps: [{ taskId: 't1', contributorId: 'c1', inputTokens: Infinity, outputTokens: 0, costMicroDollars: 0, delay: 0, failStore: false }], concurrent: false }] },
  ],
});

// Different tasks do not wait for each other.
async function independence({ slowTask, fastTask, contributor, n }) {
  let release;
  const gate = new Promise((r) => { release = r; });
  const data = new Map();
  const store = {
    get: async (key) => data.has(key) ? structuredClone(data.get(key)) : undefined,
    set: async (key, value) => {
      if (String(key).includes(slowTask)) await gate;
      data.set(key, structuredClone(value));
    },
  };
  const counter = new UsageCounter(store);
  const slow = counter.report({ taskId: slowTask, contributorId: contributor, inputTokens: 1, outputTokens: 1, costMicroDollars: 1 }).catch(() => {});
  let fastDone = false;
  const fast = (async () => {
    for (let i = 0; i < n; i++) await counter.report({ taskId: fastTask, contributorId: contributor, inputTokens: 1, outputTokens: 2, costMicroDollars: 3 });
    fastDone = true;
  })();
  await Promise.race([fast, sleep(100)]);
  const finishedWhileBlocked = fastDone;
  release();
  await Promise.all([slow, fast]);
  return { finishedWhileBlocked };
}

contract('UsageCounter independence', independence, {
  file: 'src/index.ts',
  inputs: [gen.record({
    slowTask: gen.of('slowtask'),
    fastTask: gen.of('fasttask', 'other'),
    contributor: gen.of('c1', 'c2'),
    n: gen.int(1, 3),
  })],
  requires: [],
  pick: (r) => r,
  ensures: [
    { says: 'reports on one task finish while another task\'s save is still stuck',
      from: 'report doc: "reports on different tasks do not wait for each other."',
      check: (r) => r.finishedWhileBlocked === true },
  ],
  unsaid: [],
});

// Overlapping reports on the same task and contributor lose nothing.
async function overlap({ n, delays }) {
  const data = new Map();
  let i = 0;
  const store = {
    get: async (key) => { await sleep(delays[(i++) % delays.length]); return data.has(key) ? structuredClone(data.get(key)) : undefined; },
    set: async (key, value) => { await sleep(delays[(i++) % delays.length]); data.set(key, structuredClone(value)); },
  };
  const counter = new UsageCounter(store);
  await Promise.all(Array.from({ length: n }, () => counter.report({ taskId: 't', contributorId: 'c', inputTokens: 1, outputTokens: 10, costMicroDollars: 100 })));
  const t = await counter.taskTotals('t');
  const c = await counter.contributorTotals('t', 'c');
  const fresh = await new UsageCounter(store).taskTotals('t');
  return { n, task: conv(t), contrib: conv(c), fresh: conv(fresh) };
}
const okTotals = (n, x) => x.i === BigInt(n) && x.o === BigInt(n) * 10n && x.c === BigInt(n) * 100n;
contract('UsageCounter overlapping reports', overlap, {
  file: 'src/index.ts',
  inputs: [gen.record({ n: gen.int(2, 8), delays: gen.array(gen.nat(5), { min: 1, max: 6 }) })],
  requires: [],
  pick: (r) => ({ n: r.n, task: String(r.task.i), contrib: String(r.contrib.i), fresh: String(r.fresh.i) }),
  ensures: [
    { says: 'overlapping reports on the same task and contributor are all counted, none lost',
      from: 'report doc: "Reports may overlap"; "Adds `report` to its task\'s total and to its contributor\'s total on that task."',
      check: (r) => okTotals(r.n, r.task) && okTotals(r.n, r.contrib) },
    { says: 'what a new counter over the same store sees matches too',
      from: 'class doc: "A new counter over the same store sees the totals already counted."',
      check: (r) => okTotals(r.n, r.fresh) },
  ],
  unsaid: [],
});
