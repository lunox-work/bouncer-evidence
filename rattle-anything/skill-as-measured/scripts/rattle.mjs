#!/usr/bin/env node
// rattle.mjs: shakes a function against its contract with generated inputs.
// One file, no dependencies. Not a proof: it tries inputs, not all inputs.
//
//   node rattle.mjs <file.contract.mjs>... [--runs 10000] [--seed N] [--ms 15000] [--json out.json]
//
// A contract file calls the globals `contract(name, fn, {...})` and `gen.*`.
// Exit 0: nothing broke. 1: something broke. 2: the contract could not be run.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect, isDeepStrictEqual } from 'node:util';

// ---------- choices: every generator draws integers from one recorded stream,
// so any failing input can be shrunk by shrinking the stream (after minithesis).
class Overrun extends Error {}
class Skip extends Error {}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Source {
  constructor(random, prefix = []) {
    this.random = random;
    this.prefix = prefix;
    this.choices = [];
  }
  // An integer in [0, n]. 0 is always the simplest choice.
  draw(n) {
    n = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    const i = this.choices.length;
    if (i >= 8192) throw new Overrun();
    let v;
    if (i < this.prefix.length) v = Math.min(this.prefix[i], n);
    else if (!this.random) v = 0;
    else v = pick(this.random, n);
    this.choices.push(v);
    return v;
  }
}

// Biased towards the ends and small values, where bugs live.
function pick(random, n) {
  if (n === 0) return 0;
  const r = random();
  if (r < 0.12) return 0;
  if (r < 0.2) return n;
  if (r < 0.4) return Math.floor(random() * (Math.min(n, 8) + 1));
  return Math.min(n, Math.floor((random() + random() / 4294967296) * (n + 1)));
}

// ---------- generators: a generator is a function (source) => value
const ALPHABETS = {
  digits: [...'0123456789'],
  lower: [...'abcdefghijklmnopqrstuvwxyz'],
  alnum: [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'],
  ascii: [
    ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    ...' -_.,:;/\\|\'"`!?@#$%^&*()[]{}<>+=~',
  ],
};
ALPHABETS.any = [
  ...ALPHABETS.ascii,
  '\n', '\t', '\r', '\0', 'é', 'ß', 'İ', 'ñ', '漢', 'ع', '😀', '👨‍👩‍👧', '\u200b', '\u0301', 'ﬀ', '\u00a0',
];

const asGen = (g) => (typeof g === 'function' ? g : () => g);

function intFrom(k, lo, hi) {
  if (lo > 0) return lo + k;
  if (hi < 0) return hi - k;
  const m = Math.min(hi, -lo);
  if (k <= 2 * m) return k % 2 ? (k + 1) / 2 : -(k / 2) + 0;
  return hi > -lo ? k - m : -(k - m);
}

export const gen = {
  /** Whole number in [lo, hi], ends and 0 tried often. */
  int(lo = -1000, hi = 1000) {
    if (!(Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && lo <= hi)) throw new TypeError(`gen.int(${lo}, ${hi}): need safe integers, lo <= hi`);
    const edges = [...new Set([lo, hi, lo + 1, hi - 1].filter((v) => v >= lo && v <= hi))];
    return (s) => (s.draw(9) === 9 ? edges[s.draw(edges.length - 1)] : intFrom(s.draw(hi - lo), lo, hi));
  },
  nat: (max = 1000) => gen.int(0, max),
  /** A number. Includes NaN, Infinity and -0 unless { finite: true }. */
  float({ min = -1e9, max = 1e9, finite = false } = {}) {
    const lo = Math.ceil(Math.max(min, -1e9));
    const hi = Math.floor(Math.min(max, 1e9));
    const whole = lo <= hi ? gen.int(lo, hi) : () => min;
    const fractions = [0, 0.5, 0.25, 0.1, 0.01, 0.001, 0.99, 1 / 3];
    const odd = [-0, 0.1 + 0.2, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, Number.EPSILON, 1e21, min, max];
    if (!finite) odd.push(NaN, Infinity, -Infinity);
    const inside = (v) => (Number.isNaN(v) || !Number.isFinite(v) ? !finite : v >= min && v <= max);
    return (s) => {
      const kind = s.draw(9);
      let v;
      if (kind <= 5) v = whole(s) + fractions[kind === 0 ? 0 : s.draw(fractions.length - 1)];
      else if (kind <= 7) v = min + (s.draw(4294967295) / 4294967295) * (max - min);
      else v = odd[s.draw(odd.length - 1)];
      return inside(v) ? v : Math.min(max, Math.max(min, Number.isFinite(v) ? v : 0));
    };
  },
  bool: () => (s) => s.draw(1) === 1,
  /** A string. chars: 'any' (default, with unicode and control characters), 'ascii', 'alnum', 'lower', 'digits', or your own string or array of pieces. */
  string({ min = 0, max = 24, chars = 'any' } = {}) {
    const alphabet = Array.isArray(chars) ? chars : ALPHABETS[chars] || [...chars];
    if (!alphabet.length) throw new TypeError('gen.string: empty chars');
    return (s) => {
      let out = '';
      let n = 0;
      while (n < max && (n < min || s.draw(6) > 0)) {
        out += alphabet[s.draw(alphabet.length - 1)];
        n++;
      }
      return out;
    };
  },
  /** One of these exact values. Put the plainest first. */
  of: (...values) => (s) => values[s.draw(values.length - 1)],
  /** One of these generators. Put the plainest first. */
  any: (...gens) => (s) => asGen(gens[s.draw(gens.length - 1)])(s),
  array(g, { min = 0, max = 12 } = {}) {
    g = asGen(g);
    return (s) => {
      const out = [];
      while (out.length < max && (out.length < min || s.draw(6) > 0)) out.push(g(s));
      return out;
    };
  },
  tuple: (...gens) => (s) => gens.map((g) => asGen(g)(s)),
  record: (shape) => (s) => Object.fromEntries(Object.entries(shape).map(([k, g]) => [k, asGen(g)(s)])),
  optional: (g) => (s) => (s.draw(4) === 4 ? undefined : asGen(g)(s)),
  nullable: (g) => (s) => (s.draw(4) === 4 ? null : asGen(g)(s)),
  const: (v) => () => v,
  map: (g, f) => (s) => f(asGen(g)(s)),
  /** Keep only values where keep(value) is true. Prefer building valid values with map. */
  filter: (g, keep) => (s) => {
    for (let i = 0; i < 25; i++) {
      const v = asGen(g)(s);
      if (keep(v)) return v;
    }
    throw new Skip();
  },
  /** A Date between two ISO dates, sometimes an Invalid Date unless { valid: true }. */
  date({ min = '1970-01-01', max = '2100-01-01', valid = false } = {}) {
    const ms = gen.int(Date.parse(min), Date.parse(max));
    return (s) => (!valid && s.draw(19) === 19 ? new Date(NaN) : new Date(ms(s)));
  },
  /** Any JSON value, nested up to depth. */
  json(depth = 2) {
    const leaf = gen.any(null, gen.bool(), gen.int(), gen.string({ max: 8 }), gen.float());
    if (depth <= 0) return leaf;
    return (s) => {
      const kind = s.draw(5);
      if (kind <= 3) return leaf(s);
      if (kind === 4) return gen.array(gen.json(depth - 1), { max: 4 })(s);
      const keys = gen.array(gen.string({ max: 6, chars: 'alnum' }), { max: 4 })(s);
      return Object.fromEntries(keys.map((k) => [k, gen.json(depth - 1)(s)]));
    };
  },
};

/** Deep equality, for checks. */
export const same = (a, b) => isDeepStrictEqual(a, b);

// ---------- contracts
const contracts = [];

/**
 * contract(name, fn, {
 *   inputs:   [gen, ...]            one generator per argument
 *   requires: [{ says, check(...args) }]            inputs that fail are not tried
 *   ensures:  [{ says, from, when?(...args), check(result, ...args) }]   when: the inputs this promise is about
 *   rejects:  [{ says, from, when(...args), check?(error, ...args) }]   inputs that must throw
 *   throws:   'never' (default) | 'any'    'never': a throw that no `rejects` clause covers breaks the contract
 *   pure:     false | true          same input gives the same output, arguments are left as given
 *   mutates:  false | true          checks get the arguments as the call left them, then `old` (as given) last
 *   unsaid:   [{ ask, input: [...args], pick?(result, ...args) }]    questions nobody answered; records what the code
 *             does today. `pick` returns the part of the result that answers the question, to keep the card short.
 *   pick:     (result, ...args) => the part of the result worth showing on the card
 *   file:     'src/x.ts'            shown on the card
 * })
 */
export function contract(name, fn, spec = {}) {
  if (typeof fn !== 'function') throw new TypeError(`contract("${name}"): the second argument must be the function under test, got ${typeof fn}`);
  if (!Array.isArray(spec.inputs)) throw new TypeError(`contract("${name}"): inputs must be an array with one generator per argument`);
  contracts.push({ name, fn, ...spec });
}

const clone = (v) => {
  try {
    return structuredClone(v);
  } catch {
    return v;
  }
};

export function show(v, top = true, cap = 1200) {
  if (typeof v === 'string') {
    const text = JSON.stringify(v).replace(/[\u007f-\u009f\u00a0\u00ad\u0300-\u036f\u200b-\u200f\u2028\u2029\ufeff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    return text.length > cap ? `${text.slice(0, cap)}… (${v.length} chars)` : text;
  }
  if (Object.is(v, -0)) return '-0';
  if (v instanceof Error) return `${v.name}: ${v.message}`.slice(0, 240);
  if (Array.isArray(v) && top && v.every((x) => typeof x === 'string')) return `[${v.map((x) => show(x, false)).join(', ')}]`;
  const text = inspect(v, { depth: 6, breakLength: Infinity, maxArrayLength: 60, maxStringLength: cap });
  return text.length > cap ? `${text.slice(0, cap)}…` : text;
}

const isThenable = (v) => v != null && typeof v.then === 'function';

function clausesOf(c) {
  const out = [];
  (c.ensures || []).forEach((e, i) => out.push({ id: `ensures-${i + 1}`, kind: 'ensures', says: e.says, from: e.from, def: e }));
  (c.rejects || []).forEach((e, i) => out.push({ id: `rejects-${i + 1}`, kind: 'rejects', says: e.says, from: e.from, def: e }));
  if (c.throws !== 'any') out.push({ id: 'throws', kind: 'throws', says: 'does not throw on an input the contract allows' });
  if (c.pure) {
    out.push({ id: 'pure-same', kind: 'pure', says: 'same input gives the same output' });
    out.push({ id: 'pure-args', kind: 'pure', says: 'leaves its arguments as given' });
  }
  return out;
}

// Runs the function once. Returns { skip } or { failed: Map(id -> note), outcome }.
// Stays synchronous unless the function is async, so 10,000 runs stay fast.
function evaluate(c, clauses, args) {
  const given = clone(args);
  for (const r of c.requires || []) {
    let ok;
    try {
      ok = r.check(...given);
    } catch {
      ok = false;
    }
    if (!ok) return { skip: true };
  }
  const finish = (threw, error, result) => {
    const failed = new Map();
    const reached = new Set(); // clauses this input really put to the test
    const seen = c.mutates ? [...args, given] : given;
    const outcome = threw ? { threw: error } : { result };
    for (const cl of clauses) {
      try {
        if (cl.kind === 'rejects') {
          if (!cl.def.when(...given)) continue;
          reached.add(cl.id);
          if (!threw) failed.set(cl.id, 'returned instead of throwing');
          else if (cl.def.check && !cl.def.check(error, ...given)) failed.set(cl.id, 'threw, but not the promised error');
        } else if (cl.kind === 'ensures') {
          if (threw || (cl.def.when && !cl.def.when(...given))) continue;
          reached.add(cl.id);
          if (!cl.def.check(result, ...seen)) failed.set(cl.id, '');
        } else if (cl.id === 'throws') {
          const covered = (c.rejects || []).some((r) => {
            try {
              return r.when(...given);
            } catch {
              return false;
            }
          });
          reached.add(cl.id);
          if (threw && !covered) failed.set(cl.id, '');
        } else if (!threw) {
          reached.add(cl.id);
          if (cl.id === 'pure-args' && !isDeepStrictEqual(args, given)) failed.set(cl.id, `arguments after the call: ${show(args)}`);
        }
      } catch (e) {
        failed.set(cl.id, `the check itself threw ${show(e)}`);
      }
    }
    return { failed, outcome, given, reached };
  };
  const again = (first) => {
    if (!c.pure || first.outcome.threw) return first;
    const compare = (second) => {
      if (!isDeepStrictEqual(first.outcome.result, second)) first.failed.set('pure-same', `second call returned ${show(second)}`);
      return first;
    };
    let second;
    try {
      second = c.fn(...clone(given));
    } catch (e) {
      first.failed.set('pure-same', `second call threw ${show(e)}`);
      return first;
    }
    return isThenable(second) ? second.then(compare, (e) => (first.failed.set('pure-same', `second call threw ${show(e)}`), first)) : compare(second);
  };
  let result;
  try {
    result = c.fn(...args);
  } catch (e) {
    return finish(true, e);
  }
  if (isThenable(result)) return result.then((v) => again(finish(false, null, v)), (e) => finish(true, e));
  return again(finish(false, null, result));
}

function generate(c, source) {
  try {
    return c.inputs.map((g) => asGen(g)(source));
  } catch (e) {
    if (e instanceof Skip || e instanceof Overrun) return null;
    throw e;
  }
}

const smaller = (a, b) => {
  if (a.length !== b.length) return a.length < b.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
};

// Shrinks the choices that broke clause `id` to the simplest that still break it.
async function shrink(c, clauses, id, start) {
  let best = start;
  let budget = 1500;
  const still = async (candidate) => {
    if (budget-- <= 0 || !smaller(candidate, best.choices)) return false;
    const source = new Source(null, candidate);
    const args = generate(c, source);
    if (!args) return false;
    let r = evaluate(c, clauses, args);
    if (isThenable(r)) r = await r;
    if (r.skip || !r.failed.has(id) || !smaller(source.choices, best.choices)) return false;
    best = { choices: source.choices, ...r };
    return true;
  };
  let improved = true;
  while (improved && budget > 0) {
    improved = false;
    for (let k = 8; k >= 1; k = k >> 1) {
      for (let i = best.choices.length - k; i >= 0; i--) {
        if (i + k > best.choices.length) continue;
        const cut = [...best.choices.slice(0, i), ...best.choices.slice(i + k)];
        if (await still(cut)) improved = true;
        else if (i > 0 && cut[i - 1] > 0) {
          cut[i - 1]--;
          if (await still(cut)) improved = true;
        }
      }
    }
    for (let i = best.choices.length - 1; i >= 0; i--) {
      if (i >= best.choices.length || best.choices[i] === 0) continue;
      const set = (v) => best.choices.map((x, j) => (j === i ? v : x));
      if (await still(set(0))) {
        improved = true;
        continue;
      }
      let lo = 0;
      let hi = best.choices[i];
      while (lo + 1 < hi && budget > 0) {
        const mid = lo + Math.floor((hi - lo) / 2);
        if (i < best.choices.length && (await still(set(mid)))) {
          hi = mid;
          improved = true;
        } else lo = mid;
      }
    }
  }
  return best;
}

async function shake(c, { runs, seed, ms }) {
  const clauses = clausesOf(c);
  const random = mulberry32(seed);
  const broke = new Map();
  const reach = new Map();
  const started = Date.now();
  let cut = false;
  let tried = 0;
  let skipped = 0;
  let attempts = 0;
  while (clauses.length && tried < runs && attempts < runs * 20 && broke.size < clauses.length) {
    if ((attempts & 63) === 0 && Date.now() - started > ms) {
      cut = true;
      break;
    }
    attempts++;
    const source = new Source(random);
    const args = generate(c, source);
    if (!args) {
      skipped++;
      continue;
    }
    let r = evaluate(c, clauses, args);
    if (isThenable(r)) r = await r;
    if (r.skip) {
      skipped++;
      continue;
    }
    tried++;
    for (const id of r.reached) reach.set(id, (reach.get(id) || 0) + 1);
    for (const id of r.failed.keys()) {
      if (broke.has(id)) continue;
      const least = await shrink(c, clauses, id, { choices: source.choices, ...r });
      broke.set(id, { after: tried, given: least.given, outcome: least.outcome, note: least.failed.get(id) });
    }
  }
  const unsaid = [];
  for (const u of c.unsaid || []) {
    const entry = { ask: u.ask, instead: u.instead };
    if (Array.isArray(u.input)) {
      entry.call = `${c.name}(${u.input.map((a) => show(a, true, 160)).join(', ')})`;
      try {
        let v = c.fn(...clone(u.input));
        if (isThenable(v)) v = await v;
        const pick = u.pick || c.pick;
        if (pick) v = pick(v, ...u.input);
        entry.today = `${pick ? 'gives' : 'returns'} ${show(v, true, 200)}`;
      } catch (e) {
        entry.today = `throws ${show(e)}`;
      }
    }
    unsaid.push(entry);
  }
  return {
    name: c.name,
    file: c.file,
    requires: (c.requires || []).map((r) => r.says),
    clauses: clauses.map((cl) => {
      const b = broke.get(cl.id);
      if (!b) return { id: cl.id, kind: cl.kind, says: cl.says, from: cl.from, status: reach.get(cl.id) ? 'held' : 'untried', inputs: reach.get(cl.id) || 0 };
      const call = `${c.name}(${b.given.map((a) => show(a)).join(', ')})`;
      let got;
      if ('threw' in b.outcome) got = `threw ${show(b.outcome.threw)}`;
      else {
        let picked = b.outcome.result;
        try {
          if (c.pick) picked = c.pick(picked, ...b.given);
        } catch {}
        got = `${c.pick ? 'gave' : 'returned'} ${show(picked)}`;
      }
      return { id: cl.id, kind: cl.kind, says: cl.says, from: cl.from, status: 'broke', after: b.after, counterexample: `${call} ${got}`, args: b.given.map((a) => show(a)), note: b.note || undefined };
    }),
    unsaid,
    inputs: tried,
    skipped,
    seconds: (Date.now() - started) / 1000,
    cut,
    questionsOnly: clauses.length === 0,
    seed,
  };
}

// ---------- the card
const n = (x) => x.toLocaleString('en-US');
// Labels stay on one line, whatever a contract put in them.
const line = (text) => String(text ?? '').replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t');

export function card(report, color = false) {
  const paint = (code, text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const lines = [`rattle-anything · ${report.name}${report.file ? ` · ${report.file}` : ''}`];
  for (const r of report.requires) lines.push(`  requires  ${line(r)}`);
  for (const cl of report.clauses) {
    if (cl.status === 'held') lines.push(`  ${paint(32, '✓ held  ')}  ${line(cl.says)}   (${n(cl.inputs)} inputs)`);
    else if (cl.status === 'untried') lines.push(`  ${paint(33, '– untried')} ${line(cl.says)}   (no generated input put this to the test)`);
    else {
      lines.push(`  ${paint(31, '✗ broke ')}  ${line(cl.says)}   (input ${n(cl.after)})`);
      lines.push(`            ${cl.counterexample}`);
      if (cl.note) lines.push(`            ${cl.note}`);
      if (cl.from) lines.push(`            said: ${line(cl.from)}`);
    }
  }
  for (const u of report.unsaid) {
    lines.push(`  ${paint(33, '? unsaid')}  ${line(u.ask)}`);
    if (u.today) lines.push(`            today: ${u.call} ${u.today}`);
  }
  const count = (s) => report.clauses.filter((c) => c.status === s).length;
  const untried = count('untried') ? `${count('untried')} untried · ` : '';
  lines.push(`  ${count('broke')} broke · ${count('held')} held · ${untried}${report.unsaid.length} unsaid · ${n(report.inputs)} inputs · ${report.seconds.toFixed(1)} s · seed ${report.seed}`);
  if (report.cut) lines.push(`  stopped at the time limit after ${n(report.inputs)} inputs: --ms 60000 gives it a minute.`);
  if (count('untried')) lines.push('  untried is not held: make the generators build inputs that reach those clauses.');
  if (report.questionsOnly) lines.push('  no clauses here, only questions.');
  else if (report.inputs === 0) lines.push('  nothing was tried: every generated input failed `requires` or a filter. Fix the generators.');
  else if (report.skipped > report.inputs * 9) lines.push(`  ${n(report.skipped)} generated inputs failed \`requires\`: build valid inputs with gen.map instead of filtering.`);
  return lines.join('\n');
}

export async function run(options = {}) {
  const { runs = 10000, ms = 15000, only } = options;
  const seed = options.seed ?? (Date.now() ^ (process.pid << 8)) >>> 0;
  const reports = [];
  for (const c of contracts) {
    if (only && c.name !== only) continue;
    reports.push(await shake(c, { runs: c.runs || runs, seed, ms }));
  }
  return reports;
}

// ---------- command line
async function main(argv) {
  const files = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--runs') opt.runs = Number(argv[++i]);
    else if (a === '--seed') opt.seed = Number(argv[++i]);
    else if (a === '--ms') opt.ms = Number(argv[++i]);
    else if (a === '--only') opt.only = argv[++i];
    else if (a === '--json') opt.json = argv[++i];
    else if (a === '-h' || a === '--help') return usage(0);
    else files.push(a);
  }
  if (!files.length) return usage(2);
  globalThis.contract = contract;
  globalThis.gen = gen;
  globalThis.same = same;
  for (const f of files) {
    try {
      await import(pathToFileURL(resolve(f)).href);
    } catch (e) {
      const typescript = /ERR_UNKNOWN_FILE_EXTENSION|ERR_MODULE_NOT_FOUND|ERR_UNSUPPORTED_DIR_IMPORT|TYPESCRIPT|TYPE_STRIPPING/.test(String(e.code)) || e instanceof SyntaxError;
      if (typescript && !process.env.RATTLE_TSX) {
        // Older Node, or TypeScript that Node can't run as is: once more through tsx.
        console.error(`rattle: ${e.message.split('\n')[0]}\nrattle: trying again through tsx (npx fetches it once)`);
        const r = spawnSync('npx', ['-y', 'tsx', fileURLToPath(import.meta.url), ...argv], { stdio: 'inherit', env: { ...process.env, RATTLE_TSX: '1' }, shell: process.platform === 'win32' });
        process.exit(r.status ?? 2);
      }
      console.error(`rattle: could not load ${f}\n${e.stack || e}`);
      process.exit(2);
    }
  }
  if (!contracts.length) {
    console.error('rattle: no contract(...) call ran in those files');
    process.exit(2);
  }
  const reports = await run(opt);
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  console.log(reports.map((r) => card(r, color)).join('\n\n'));
  if (reports.length > 1) {
    const all = reports.flatMap((r) => r.clauses);
    const count = (st) => all.filter((c) => c.status === st).length;
    console.log(`\nAll ${reports.length}: ${count('broke')} broke · ${count('held')} held · ${count('untried') ? `${count('untried')} untried · ` : ''}${reports.reduce((t, r) => t + r.unsaid.length, 0)} unsaid`);
  }
  console.log(`\nNot a proof: ${n(Math.max(...reports.map((r) => r.inputs)))} inputs tried, not all inputs.`);
  if (opt.json) writeFileSync(opt.json, JSON.stringify(reports, null, 2) + '\n');
  if (reports.some((r) => r.inputs === 0 && !r.questionsOnly)) process.exit(2);
  process.exit(reports.some((r) => r.clauses.some((c) => c.status === 'broke')) ? 1 : 0);
}

function usage(code) {
  console.error('usage: node rattle.mjs <file.contract.mjs>... [--runs 10000] [--seed N] [--ms 15000] [--only name] [--json out.json]');
  process.exit(code);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
