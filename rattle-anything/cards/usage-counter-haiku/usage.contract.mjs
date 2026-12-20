import { UsageCounter } from '<trials>/b/usage-counter/haiku/src/index.ts';

const STORE_ERR = new Error('store down');
const sleep = (ms) => new Promise((r) => (ms ? setTimeout(r, ms) : setImmediate(r)));
const Z = () => ({ i: 0n, o: 0n, c: 0n });
const show = (t) => `${t.inputTokens}/${t.outputTokens}/${t.costMicroDollars}`;
const showZ = (t) => `${t.i}/${t.o}/${t.c}`;

function makeStore(delays) {
  const data = new Map();
  const st = { failNext: false, n: 0 };
  const d = () => delays[st.n++ % delays.length];
  return {
    data, st,
    store: {
      async get(k) { await sleep(d()); return data.has(k) ? structuredClone(data.get(k)) : undefined; },
      async set(k, v) {
        await sleep(d());
        if (st.failNext) throw STORE_ERR;
        data.set(k, structuredClone(v));
      },
    },
  };
}

const TASKS = ['t1', 't2', 't3'];
const CONTRIBS = ['a', 'b'];
const BAD = [null, null, null, 'emptyTask', 'emptyContrib', 'neg', 'frac', 'nan', 'str'];

const count = gen.any(gen.nat(1000), gen.nat(1000), gen.int(0, Number.MAX_SAFE_INTEGER));
const step = gen.map(
  gen.tuple(gen.of(...TASKS), gen.of(...CONTRIBS), count, count, count, gen.of(...BAD), gen.bool(), gen.nat(3)),
  ([taskId, contributorId, inputTokens, outputTokens, costMicroDollars, bad, fail, field]) => ({
    report: { taskId, contributorId, inputTokens, outputTokens, costMicroDollars }, bad, fail, field,
  }),
);
const scenarioGen = gen.record({
  mode: gen.of('seq', 'conc'),
  delays: gen.array(gen.of(0, 0, 0, 1, 2), { min: 1, max: 5 }),
  steps: gen.array(step, { min: 0, max: 8 }),
});

function corrupt(s) {
  const r = { ...s.report };
  const f = ['inputTokens', 'outputTokens', 'costMicroDollars'][s.field % 3];
  if (s.bad === 'emptyTask') r.taskId = '';
  else if (s.bad === 'emptyContrib') r.contributorId = '';
  else if (s.bad === 'neg') r[f] = -1 - (r[f] % 5);
  else if (s.bad === 'frac') r[f] = r[f] % 1000 + 0.5;
  else if (s.bad === 'nan') r[f] = NaN;
  else if (s.bad === 'inf') r[f] = Infinity;
  else if (s.bad === 'str') r[f] = '12';
  return r;
}

async function scenario(sc) {
  const { store, st, data } = makeStore(sc.delays);
  const counter = new UsageCounter(store);
  const exp = { tasks: new Map(), contribs: new Map() };
  const add = (m, k, r) => {
    const t = m.get(k) || Z();
    t.i += BigInt(r.inputTokens); t.o += BigInt(r.outputTokens); t.c += BigInt(r.costMicroDollars);
    m.set(k, t);
  };
  const snap = (m, k) => (m.get(k) ? showZ(m.get(k)) : '0/0/0');
  const outcomes = [];
  const savedEachStep = [];
  const failedSteps = [];

  const run = async (s, r) => {
    try { await counter.report(r); return { ok: true }; }
    catch (e) { return { ok: false, store: e === STORE_ERR }; }
  };

  if (sc.mode === 'seq') {
    for (const s of sc.steps) {
      const r = corrupt(s);
      st.failNext = s.fail;
      const out = await run(s, r);
      st.failNext = false;
      outcomes.push({ ...out, bad: !!s.bad, fail: s.fail });
      if (out.ok) { add(exp.tasks, r.taskId, r); add(exp.contribs, r.taskId + '|' + r.contributorId, r); }
      // a fresh counter over the same store, right after the call settled
      if (r.taskId !== '') {
        const fresh = new UsageCounter(store);
        const got = showT(await fresh.taskTotals(r.taskId));
        savedEachStep.push({ got, want: snap(exp.tasks, r.taskId) });
      }
    }
  } else {
    const rs = sc.steps.map((s) => ({ s, r: corrupt(s) }));
    const outs = await Promise.all(rs.map(({ s, r }) => run(s, r)));
    outs.forEach((out, i) => {
      outcomes.push({ ...out, bad: !!rs[i].s.bad, fail: false });
      const r = rs[i].r;
      if (out.ok) { add(exp.tasks, r.taskId, r); add(exp.contribs, r.taskId + '|' + r.contributorId, r); }
    });
  }

  const readAll = async (c) => {
    const tasks = {}; const contribs = {};
    for (const t of TASKS) {
      tasks[t] = showT(await c.taskTotals(t));
      for (const k of CONTRIBS) contribs[t + '|' + k] = showT(await c.contributorTotals(t, k));
    }
    return { tasks, contribs, odd: showT(await c.taskTotals('__proto__')) + ' | ' + showT(await c.contributorTotals('__proto__', 'constructor')), none: showT(await c.taskTotals('nobody')), noneC: showT(await c.contributorTotals('t1', 'nobody')) };
  };
  const live = await readAll(counter);
  const reopened = await readAll(new UsageCounter(store));
  const want = { tasks: {}, contribs: {} };
  for (const t of TASKS) {
    want.tasks[t] = snap(exp.tasks, t);
    for (const k of CONTRIBS) want.contribs[t + '|' + k] = snap(exp.contribs, t + '|' + k);
  }
  return { outcomes, savedEachStep, live, reopened, want };
}
function showT(t) { return show(t); }

const flat = (x) => JSON.stringify([x.tasks, x.contribs]);
const anyBad = (sc) => sc.steps.some((s) => s.bad);

contract('UsageCounter (scenario of reports)', scenario, {
  file: 'src/index.ts',
  inputs: [scenarioGen],
  pick: (res) => JSON.stringify({ ok: res.outcomes.map((o) => o.ok), t1: res.live.tasks.t1, odd: res.live.odd }),
  throws: 'any',
  ensures: [
    { says: 'a task total and each contributor total is the exact sum of the reports counted for it, even when counts are huge',
      from: 'UsageTotals doc: "Exact summed totals of input tokens, output tokens and cost in micro-dollars"; report doc: "Adds `report` to its task\'s total and to its contributor\'s total on that task"',
      check: (res) => flat(res.live) === flat(res.want) },
    { says: 'a task or contributor with no reports totals 0 for each',
      from: 'UsageTotals doc: "A task or contributor with no reports totals 0 for each"',
      check: (res) => res.live.none === '0/0/0' && res.live.noneC === '0/0/0' },
    { says: 'a new counter over the same store sees the totals already counted',
      from: 'UsageCounter doc: "A new counter over the same store sees the totals already counted"',
      check: (res) => flat(res.reopened) === flat(res.want) },
    { says: 'once report resolves, the totals are saved: a fresh counter over the store sees them at once',
      from: 'report doc: "Resolves only once the totals are saved."',
      when: (sc) => sc.mode === 'seq',
      check: (res) => res.savedEachStep.every((x) => x.got === x.want) },
    { says: 'a report with an empty id, or a negative, fractional or non-number count, is rejected',
      from: 'report doc: "Rejects with an error, changing no total, if the report has an empty task or contributor id, or a count that is negative, fractional or not a number."',
      when: (sc) => anyBad(sc),
      check: (res, sc) => res.outcomes.every((o) => !o.bad || o.ok === false) },
    { says: 'when the store\'s set rejects, report rejects with the store\'s own error and counts nothing',
      from: 'report doc: "Rejects with the store\'s error, counting nothing, if the store\'s `set` rejects."',
      when: (sc) => sc.mode === 'seq' && sc.steps.some((s) => s.fail && !s.bad),
      check: (res) => res.outcomes.every((o) => !(o.fail && !o.bad) || (o.ok === false && o.store === true)) },
    { says: 'overlapping reports are all counted',
      from: 'report doc: "Reports may overlap"',
      when: (sc) => sc.mode === 'conc' && sc.steps.length > 1,
      check: (res) => flat(res.live) === flat(res.want) },
  ],
  unsaid: [
    { ask: 'Is a count above 2^53 (as a plain number such as 1e21) accepted?',
      input: [{ mode: 'seq', delays: [0], steps: [{ report: { taskId: 't1', contributorId: 'a', inputTokens: 1e21, outputTokens: 1, costMicroDollars: 1 }, bad: null, fail: false, field: 0 }] }] },
    { ask: 'Is Infinity accepted as a count?',
      input: [{ mode: 'seq', delays: [0], steps: [{ report: { taskId: 't1', contributorId: 'a', inputTokens: 1, outputTokens: 1, costMicroDollars: 1 }, bad: 'inf', fail: false, field: 0 }] }] },
    { ask: 'After one report’s save fails, is the next report on the same task counted normally?',
      input: [{ mode: 'seq', delays: [0], steps: [{ report: { taskId: 't1', contributorId: 'a', inputTokens: 5, outputTokens: 5, costMicroDollars: 5 }, bad: null, fail: true, field: 0 }, { report: { taskId: 't1', contributorId: 'b', inputTokens: 7, outputTokens: 7, costMicroDollars: 7 }, bad: null, fail: false, field: 0 }] }] },
    { ask: 'Is a contributor named "__proto__" or "constructor" counted like any other?',
      input: [{ mode: 'seq', delays: [0], steps: [{ report: { taskId: '__proto__', contributorId: 'constructor', inputTokens: 3, outputTokens: 3, costMicroDollars: 3 }, bad: null, fail: false, field: 0 }] }] },
  ],
});
