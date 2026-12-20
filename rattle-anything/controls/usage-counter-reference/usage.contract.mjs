import { UsageCounter } from '<trials>/b/usage-counter/reference/src/index.ts';

const MAXS = Number.MAX_SAFE_INTEGER;
const tasks = gen.of('t1', 't2', 'a', 'a:b', '__proto__');
const contribs = gen.of('c1', 'c2', 'c', 'b:c', 'constructor');
const count = gen.any(gen.nat(5), gen.nat(1000), gen.of(0, 1, MAXS, MAXS - 1));

const validReport = gen.map(
  gen.tuple(tasks, contribs, count, count, count),
  ([taskId, contributorId, inputTokens, outputTokens, costMicroDollars]) =>
    ({ taskId, contributorId, inputTokens, outputTokens, costMicroDollars }));

const invalidReport = gen.map(
  gen.tuple(validReport, gen.of('task-empty', 'contrib-empty', 'neg-in', 'neg-out', 'neg-cost',
    'frac-in', 'frac-out', 'frac-cost', 'nan-out', 'str-cost', 'undef-in', 'null-out', 'missing-cost')),
  ([r, d]) => {
    const x = { ...r };
    if (d === 'task-empty') x.taskId = '';
    if (d === 'contrib-empty') x.contributorId = '';
    if (d === 'neg-in') x.inputTokens = -1;
    if (d === 'neg-out') x.outputTokens = -5;
    if (d === 'neg-cost') x.costMicroDollars = -1;
    if (d === 'frac-in') x.inputTokens = 0.5;
    if (d === 'frac-out') x.outputTokens = 1.5;
    if (d === 'frac-cost') x.costMicroDollars = 2.25;
    if (d === 'nan-out') x.outputTokens = NaN;
    if (d === 'str-cost') x.costMicroDollars = '5';
    if (d === 'undef-in') x.inputTokens = undefined;
    if (d === 'null-out') x.outputTokens = null;
    if (d === 'missing-cost') delete x.costMicroDollars;
    return x;
  });

const step = gen.any(
  gen.map(gen.tuple(validReport, gen.bool()), ([r, fail]) => ({ k: 'seq', r, fail })),
  gen.map(gen.tuple(validReport, gen.bool()), ([r, fail]) => ({ k: 'seq', r, fail })),
  gen.map(invalidReport, (r) => ({ k: 'bad', r })),
  gen.map(gen.array(validReport, { min: 2, max: 5 }), (rs) => ({ k: 'par', rs })),
  gen.map(gen.array(gen.map(gen.tuple(tasks, contribs, count, count, count), ([taskId, contributorId, inputTokens, outputTokens, costMicroDollars]) => ({ taskId: 't1', contributorId, inputTokens, outputTokens, costMicroDollars })), { min: 2, max: 5 }), (rs) => ({ k: 'par', rs })),
  gen.map(gen.tuple(validReport, validReport), ([a, b]) => ({ k: 'gated', a: { ...a, taskId: 't1' }, b: { ...b, taskId: 't2' } })),
  () => ({ k: 'restart' }),
);

const scenarioInput = gen.record({
  delays: gen.array(gen.nat(3), { min: 1, max: 6 }),
  steps: gen.array(step, { min: 1, max: 8 }),
});

const ticks = async (n) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const key = (t, c) => JSON.stringify([t, c]);
const fmt = (t) => (t && [t.inputTokens, t.outputTokens, t.costMicroDollars]
  .map((x) => (typeof x === 'bigint' ? x.toString() : `NOT-BIGINT:${String(x)}`)).join('/'));

async function scenario({ delays, steps }) {
  const data = new Map();
  let n = 0;
  const storeErr = new Error('store down');
  const st = { failing: false, gate: null, gateUsed: false };
  const store = {
    async get(k) { await ticks(delays[n++ % delays.length]); return data.has(k) ? structuredClone(data.get(k)) : undefined; },
    async set(k, v) {
      await ticks(delays[n++ % delays.length]);
      if (st.gate && !st.gateUsed) { st.gateUsed = true; await st.gate; }
      if (st.failing) throw storeErr;
      data.set(k, structuredClone(v));
    },
  };
  let counter = new UsageCounter(store);
  const expT = new Map();
  const expC = new Map();
  const add = (m, k, r) => {
    const o = m.get(k) || [0n, 0n, 0n];
    m.set(k, [o[0] + BigInt(r.inputTokens), o[1] + BigInt(r.outputTokens), o[2] + BigInt(r.costMicroDollars)]);
  };
  const expStr = (m, k) => (m.get(k) || [0n, 0n, 0n]).join('/');
  const P = { totals: [], contributors: [], persist: [], saved: [], invalid: [], storeFail: [], independent: [], zero: [], note: [] };
  const seen = new Set();
  const compare = async (label, ctr, bucket, t, c) => {
    const got = fmt(await ctr.taskTotals(t));
    if (got !== expStr(expT, t)) P[bucket].push(`${label}: task ${t} gave ${got}, expected ${expStr(expT, t)}`);
    if (c !== undefined) {
      const g2 = fmt(await ctr.contributorTotals(t, c));
      if (g2 !== expStr(expC, key(t, c))) P[bucket === 'totals' ? 'contributors' : bucket].push(`${label}: ${t}/${c} gave ${g2}, expected ${expStr(expC, key(t, c))}`);
    }
  };
  const fresh = () => new UsageCounter(store);
  const accept = (r) => { add(expT, r.taskId, r); add(expC, key(r.taskId, r.contributorId), r); seen.add(key(r.taskId, r.contributorId)); };

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.k === 'restart') { counter = fresh(); continue; }
    if (s.k === 'bad') {
      let err = null;
      try { await counter.report(s.r); } catch (e) { err = e; }
      P.note.push(err ? `rejected: ${String(err.message)}` : 'resolved');
      if (!err) P.invalid.push(`step ${i}: resolved for ${JSON.stringify(s.r)}`);
      const t = s.r.taskId, c = s.r.contributorId;
      if (typeof t === 'string' && t && typeof c === 'string' && c) {
        await compare(`step ${i} after invalid (same counter)`, counter, 'invalid', t, c);
        await compare(`step ${i} after invalid (fresh counter)`, fresh(), 'invalid', t, c);
      }
      continue;
    }
    if (s.k === 'seq') {
      st.failing = s.fail;
      let err = null;
      try { await counter.report(s.r); } catch (e) { err = e; }
      st.failing = false;
      P.note.push(err ? `rejected: ${String(err.message)}` : 'resolved');
      const t = s.r.taskId, c = s.r.contributorId;
      if (s.fail) {
        if (!err) P.storeFail.push(`step ${i}: resolved although the store's set rejected`);
        else if (err !== storeErr) P.storeFail.push(`step ${i}: rejected with ${String(err && err.message)}, not the store's error`);
        await compare(`step ${i} after store failure (same counter)`, counter, 'storeFail', t, c);
        await compare(`step ${i} after store failure (fresh counter)`, fresh(), 'storeFail', t, c);
      } else {
        if (err) P.totals.push(`step ${i}: valid report rejected with ${String(err && err.message)}`);
        else {
          accept(s.r);
          await compare(`step ${i} right after resolve (fresh counter)`, fresh(), 'saved', t, c);
          await compare(`step ${i} (same counter)`, counter, 'totals', t, c);
        }
      }
      continue;
    }
    if (s.k === 'par') {
      const res = await Promise.allSettled(s.rs.map((r) => counter.report(r)));
      res.forEach((x, j) => { if (x.status === 'fulfilled') accept(s.rs[j]); else P.totals.push(`step ${i}: overlapping valid report ${j} rejected with ${String(x.reason && x.reason.message)}`); });
      if (res.every((x) => x.status === 'fulfilled')) {
        for (const r of s.rs) await compare(`step ${i} after overlap (same counter)`, counter, 'totals', r.taskId, r.contributorId);
        for (const r of s.rs) await compare(`step ${i} after overlap (fresh counter)`, fresh(), 'saved', r.taskId, r.contributorId);
      }
      continue;
    }
    if (s.k === 'gated') {
      let release; st.gate = new Promise((r) => { release = r; }); st.gateUsed = false;
      let aDone = false, bDone = false, aErr = null, bErr = null;
      const pa = counter.report(s.a).then(() => { aDone = true; }, (e) => { aDone = true; aErr = e; });
      await ticks(40);
      const pb = counter.report(s.b).then(() => { bDone = true; }, (e) => { bDone = true; bErr = e; });
      await ticks(60);
      if (st.gateUsed && !aDone && !bDone) P.independent.push(`step ${i}: report on ${s.b.taskId} had not resolved while a save for ${s.a.taskId} was held`);
      release(); st.gate = null;
      await Promise.all([pa, pb]);
      if (aErr || bErr) P.totals.push(`step ${i}: gated valid report rejected: ${String((aErr || bErr).message)}`);
      else {
        accept(s.a); accept(s.b);
        await compare(`step ${i} after gated pair (same counter)`, counter, 'totals', s.a.taskId, s.a.contributorId);
        await compare(`step ${i} after gated pair (same counter)`, counter, 'totals', s.b.taskId, s.b.contributorId);
      }
    }
  }
  // End: everything, from the live counter and from a new counter over the same store.
  const allTasks = new Set([...expT.keys(), 'never-reported']);
  const freshEnd = fresh();
  for (const t of allTasks) {
    await compare('end (same counter)', counter, 'totals', t);
    await compare('end (restarted counter)', freshEnd, 'persist', t);
  }
  for (const k of seen) {
    const [t, c] = JSON.parse(k);
    await compare('end contributor (same counter)', counter, 'contributors', t, c).catch(() => {});
    await compare('end contributor (restarted counter)', freshEnd, 'persist', t, c);
  }
  // A task or contributor with no reports totals 0 for each.
  for (const [t, c] of [['never-reported', 'c1'], ['t1', 'nobody-on-t1']]) {
    const g = fmt(await freshEnd.contributorTotals(t, c));
    if (g !== '0/0/0') P.zero.push(`contributorTotals(${t}, ${c}) gave ${g}`);
  }
  if (fmt(await freshEnd.taskTotals('never-reported')) !== '0/0/0') P.zero.push('taskTotals(never-reported) not 0/0/0');
  for (const t of expT.keys()) P.note.push(`task ${t} now ${fmt(await freshEnd.taskTotals(t))}`);
  return P;
}

const first = (P, k) => P[k].length === 0;
const has = (k) => (sc) => sc.steps.some((s) => k.includes(s.k));
const hasFail = (sc) => sc.steps.some((s) => s.k === 'seq' && s.fail);
const hasMoney = (sc) => sc.steps.some((s) => s.k === 'seq' || s.k === 'par' || s.k === 'gated');

contract('UsageCounter scenario', scenario, {
  file: 'src/index.ts',
  inputs: [scenarioInput],
  throws: 'never',
  pick: (P) => Object.fromEntries(Object.entries(P).filter(([, v]) => v.length).map(([k, v]) => [k, v.slice(0, 2)])),
  ensures: [
    { says: 'a task\'s totals are the exact sum of every report counted on that task',
      from: 'UsageTotals doc: "Exact summed totals of input tokens, output tokens and cost in micro-dollars"; report doc: "Adds `report` to its task\'s total"',
      when: hasMoney, check: (P) => first(P, 'totals') },
    { says: 'a contributor\'s totals on a task are the exact sum of that contributor\'s reports on that task',
      from: 'report doc: "Adds `report` to its task\'s total and to its contributor\'s total on that task"',
      when: hasMoney, check: (P) => first(P, 'contributors') },
    { says: 'reports sent at the same time are all counted, none lost',
      from: 'report doc: "Reports may overlap"',
      when: has(['par']), check: (P) => first(P, 'totals') },
    { says: 'once report resolves, the totals are already saved (a new counter sees them)',
      from: 'report doc: "Resolves only once the totals are saved."',
      when: hasMoney, check: (P) => first(P, 'saved') },
    { says: 'a new counter over the same store sees the totals already counted',
      from: 'UsageCounter doc: "A new counter over the same store sees the totals already counted."',
      when: hasMoney, check: (P) => first(P, 'persist') },
    { says: 'a task or contributor with no reports totals 0 for each',
      from: 'UsageTotals doc: "A task or contributor with no reports totals 0 for each."',
      check: (P) => first(P, 'zero') },
    { says: 'a report on one task does not wait for a report on another task',
      from: 'report doc: "reports on different tasks do not wait for each other"',
      when: has(['gated']), check: (P) => first(P, 'independent') },
  ],
  rejects: [],
  unsaid: [],
});

// Rejections are inside the scenario (the call is caught there), so they are ensures on the scenario result.
contract('UsageCounter rejections', scenario, {
  file: 'src/index.ts',
  inputs: [scenarioInput],
  throws: 'never',
  pick: (P) => Object.fromEntries(Object.entries(P).filter(([, v]) => v.length).map(([k, v]) => [k, v.slice(0, 2)])),
  ensures: [
    { says: 'a report with an empty id, or a negative, fractional or non-number count is rejected and changes no total',
      from: 'report doc: "Rejects with an error, changing no total, if the report has an empty task or contributor id, or a count that is negative, fractional or not a number."',
      when: has(['bad']), check: (P) => first(P, 'invalid') },
    { says: 'when the store\'s set rejects, report rejects with the store\'s error and counts nothing',
      from: 'report doc: "Rejects with the store\'s error, counting nothing, if the store\'s `set` rejects."',
      when: hasFail, check: (P) => first(P, 'storeFail') },
  ],
  unsaid: [
    { ask: 'Is a count above the safe-integer range (1e20) accepted, and are totals still exact?',
      pick: (P) => P.note, input: [{ delays: [0], steps: [{ k: 'seq', r: { taskId: 'u', contributorId: 'c', inputTokens: 1e20, outputTokens: 1, costMicroDollars: 1 }, fail: false }] }] },
    { ask: 'Is an infinite count accepted?',
      pick: (P) => P.note, input: [{ delays: [0], steps: [{ k: 'bad', r: { taskId: 'u', contributorId: 'c', inputTokens: Infinity, outputTokens: 1, costMicroDollars: 1 } }] }] },
    { ask: 'Is a whitespace-only task id accepted?',
      pick: (P) => P.note, input: [{ delays: [0], steps: [{ k: 'seq', r: { taskId: '  ', contributorId: 'c', inputTokens: 1, outputTokens: 1, costMicroDollars: 1 }, fail: false }] }] },
    { ask: 'Is a task id equal to its contributor id fine, and does a store that already holds junk under its keys matter? (task "x", contributor "x")',
      pick: (P) => P.note, input: [{ delays: [0], steps: [{ k: 'seq', r: { taskId: 'x', contributorId: 'x', inputTokens: 2, outputTokens: 3, costMicroDollars: 4 }, fail: false }] }] },
    { ask: 'Is an all-zero report accepted and counted?',
      pick: (P) => P.note, input: [{ delays: [0], steps: [{ k: 'seq', r: { taskId: 'z', contributorId: 'c', inputTokens: 0, outputTokens: 0, costMicroDollars: 0 }, fail: false }] }] },
  ],
});
