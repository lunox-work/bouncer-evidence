import { isDigestDue, buildDigest } from '<trials>/b/weekly-digest/reference/src/index.ts';

const DAY = 86400000;
const GOOD_ZONES = ['UTC', 'Asia/Singapore', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/London'];
const BAD_ZONES = ['Mars/Base', 'Not/AZone', 'Asia/Singapur', 'xyz', ''];

const zoneOk = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz !== ''; } catch { return false; } };
const weekday = (tz, d) => new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(d);

const goodZone = gen.of(...GOOD_ZONES);
const anyZone = gen.any(goodZone, goodZone, gen.of(...BAD_ZONES));
const BASE = Date.UTC(2026, 5, 1);
const nowGen = gen.map(gen.int(0, 60 * DAY), (ms) => new Date(BASE + ms));

// ---- isDigestDue
contract('isDigestDue', isDigestDue, {
  file: 'src/index.ts',
  inputs: [anyZone, nowGen],
  requires: [],
  ensures: [
    { says: 'the digest is due exactly when it is Monday in the organization\'s time zone',
      from: 'doc comment: "true during Monday in the organization\'s time zone"',
      when: (tz) => zoneOk(tz),
      check: (result, tz, now) => result === (weekday(tz, now) === 'Monday') },
  ],
  rejects: [
    { says: 'an unknown time zone throws an error that names the zone',
      from: 'doc comment: "Throws an error naming the time zone when it is unknown."',
      when: (tz) => !zoneOk(tz),
      check: (error, tz) => error instanceof Error && String(error.message).includes(tz) },
  ],
  pure: true,
  unsaid: [
    { ask: 'Is a time zone name in lower case (e.g. "asia/singapore") unknown, or accepted?', input: ['asia/singapore', new Date(BASE)] },
  ],
});

// ---- buildDigest
const IDS = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
const offsetGen = gen.any(
  gen.int(0, 40 * DAY),
  gen.of(0, 14 * DAY - 1, 14 * DAY, 14 * DAY + 1, 13 * DAY, 15 * DAY, DAY - 1, DAY, DAY + 1, 2 * DAY, 3 * DAY),
);

const inputGen = (s) => {
  const timeZone = gen.of(...GOOD_ZONES)(s);
  const now = nowGen(s);
  const n = gen.nat(6)(s);
  const tasks = [];
  for (let i = 0; i < n; i++) {
    const ageMs = offsetGen(s);
    const postedAt = new Date(now.getTime() - ageMs);
    const nSubs = gen.nat(4)(s);
    const submissions = [];
    for (let j = 0; j < nSubs; j++) {
      const back = gen.int(0, ageMs)(s);
      const sub = gen.any(gen.of(0, 14 * DAY - 1, 14 * DAY, 14 * DAY + 1), gen.int(0, 40 * DAY))(s);
      const backBounded = Math.min(sub, ageMs);
      submissions.push({ at: new Date(now.getTime() - (gen.bool()(s) ? back : backBounded)), gate: gen.of(1, 2, 3)(s) });
    }
    tasks.push({ id: IDS[i], title: gen.string({ max: 12, chars: 'alnum' })(s), status: gen.of('open', 'open', 'merged')(s), postedAt, submissions });
  }
  // shuffle task order
  for (let i = tasks.length - 1; i > 0; i--) { const k = gen.int(0, i)(s); [tasks[i], tasks[k]] = [tasks[k], tasks[i]]; }
  return { timeZone, tasks, now };
};

const badZoneInput = gen.map(gen.tuple(gen.of(...BAD_ZONES), inputGen), ([tz, inp]) => ({ ...inp, timeZone: tz }));
const byId = (input) => new Map(input.tasks.map((t) => [t.id, t]));
const stalledExpected = (t, now) => {
  const last = t.submissions.length ? Math.max(...t.submissions.map((x) => x.at.getTime())) : t.postedAt.getTime();
  return now.getTime() - last >= 14 * DAY;
};
const validIn = (input) => zoneOk(input.timeZone);
const openOf = (input) => input.tasks.filter((t) => t.status === 'open');
const entriesOf = (r) => (r === null ? [] : r.tasks);

contract('buildDigest', buildDigest, {
  file: 'src/index.ts',
  inputs: [gen.any(inputGen, inputGen, inputGen, badZoneInput)],
  requires: [],
  ensures: [
    { says: 'there is no digest at all (null) exactly when no task is open',
      from: 'doc comment: "Returns null when no task is open: there is no digest at all, rather than an empty one."',
      when: validIn,
      check: (r, input) => (openOf(input).length === 0) === (r === null) },
    { says: 'exactly the open tasks are listed, each once; merged tasks are not',
      from: 'doc comment: "Builds the weekly digest of open tasks; merged tasks are not listed."',
      when: (input) => validIn(input) && openOf(input).length > 0,
      check: (r, input) => {
        const got = entriesOf(r).map((e) => e.id).sort().join(',');
        const want = openOf(input).map((t) => t.id).sort().join(',');
        return got === want;
      } },
    { says: 'each entry keeps its task\'s id and title',
      from: 'DigestEntry: "An open task as listed in the digest" with id and title',
      when: (input) => validIn(input) && openOf(input).length > 0,
      check: (r, input) => { const m = byId(input); return entriesOf(r).every((e) => m.has(e.id) && m.get(e.id).title === e.title); } },
    { says: 'age is the whole 24-hour periods since the task was posted',
      from: 'DigestEntry.ageDays: "Age in whole 24-hour periods since the task was posted."',
      when: (input) => validIn(input) && openOf(input).length > 0,
      check: (r, input) => { const m = byId(input); return entriesOf(r).every((e) => e.ageDays === Math.floor((input.now.getTime() - m.get(e.id).postedAt.getTime()) / DAY)); } },
    { says: 'submissions is the number of submissions',
      from: 'DigestEntry.submissions: "Number of submissions."',
      when: (input) => validIn(input) && openOf(input).length > 0,
      check: (r, input) => { const m = byId(input); return entriesOf(r).every((e) => e.submissions === m.get(e.id).submissions.length); } },
    { says: 'furthest gate is the highest gate any submission reached, 0 with no submissions',
      from: 'FurthestGate: "The furthest gate reached across a task\'s submissions; 0 when it has none."',
      when: (input) => validIn(input) && openOf(input).length > 0,
      check: (r, input) => { const m = byId(input); return entriesOf(r).every((e) => { const g = m.get(e.id).submissions.map((x) => x.gate); return e.furthestGate === (g.length ? Math.max(...g) : 0); }); } },
    { says: 'a task is stalled when its latest submission (or its posting if none) is 14 days or more before now',
      from: 'DigestEntry.stalled: "True when the latest submission, or the posting if there is none, is 14 days or more before now."',
      when: (input) => validIn(input) && openOf(input).length > 0,
      check: (r, input) => { const m = byId(input); return entriesOf(r).every((e) => e.stalled === stalledExpected(m.get(e.id), input.now)); } },
    { says: 'stalled tasks come before the others',
      from: 'Digest.tasks: "Stalled tasks first, then the others"',
      when: (input) => validIn(input) && openOf(input).length > 1,
      check: (r) => { const t = entriesOf(r); const firstFresh = t.findIndex((e) => !e.stalled); return firstFresh === -1 || t.slice(firstFresh).every((e) => !e.stalled); } },
    { says: 'within each group, older tasks come first',
      from: 'Digest.tasks: "within each group, older tasks first"',
      when: (input) => validIn(input) && openOf(input).length > 1,
      check: (r, input) => { const m = byId(input); const t = entriesOf(r);
        for (let i = 1; i < t.length; i++) {
          if (t[i].stalled !== t[i - 1].stalled) continue;
          if (m.get(t[i - 1].id).postedAt.getTime() > m.get(t[i].id).postedAt.getTime()) return false;
        } return true; } },
    { says: 'tasks posted at the same moment, in the same group, are ordered by id',
      from: 'Digest.tasks: "older tasks first, then by id"',
      when: (input) => validIn(input) && openOf(input).length > 1,
      check: (r, input) => { const m = byId(input); const t = entriesOf(r);
        for (let i = 1; i < t.length; i++) {
          if (t[i].stalled !== t[i - 1].stalled) continue;
          if (m.get(t[i - 1].id).postedAt.getTime() === m.get(t[i].id).postedAt.getTime() && t[i - 1].id > t[i].id) return false;
        } return true; } },
  ],
  rejects: [
    { says: 'an unknown time zone throws an error that names the zone',
      from: 'doc comment: "Throws an error naming the time zone when it is unknown."',
      when: (input) => !zoneOk(input.timeZone),
      check: (error, input) => error instanceof Error && String(error.message).includes(input.timeZone) },
  ],
  pure: true,
  unsaid: [
    { ask: 'Does the subject say "1 open task" (singular) when only one task is open?',
      input: [{ timeZone: 'UTC', now: new Date(BASE + 30 * DAY), tasks: [{ id: 'a1', title: 'x', status: 'open', postedAt: new Date(BASE + 29 * DAY), submissions: [] }] }],
      pick: (r) => r && r.subject },
    { ask: 'What is the age of a task posted after "now" (clock skew)?',
      input: [{ timeZone: 'UTC', now: new Date(BASE + 30 * DAY), tasks: [{ id: 'a1', title: 'x', status: 'open', postedAt: new Date(BASE + 31 * DAY), submissions: [] }] }],
      pick: (r) => r && r.tasks[0].ageDays },
    { ask: 'Is the digest built on a day that is not Monday, or only returned on Monday?',
      input: [{ timeZone: 'UTC', now: new Date(Date.UTC(2026, 5, 3)), tasks: [{ id: 'a1', title: 'x', status: 'open', postedAt: new Date(BASE), submissions: [] }] }],
      pick: (r) => r && r.subject },
    { ask: 'What happens with two tasks that have the same id?',
      input: [{ timeZone: 'UTC', now: new Date(BASE + 30 * DAY), tasks: [
        { id: 'a1', title: 'x', status: 'open', postedAt: new Date(BASE), submissions: [] },
        { id: 'a1', title: 'y', status: 'open', postedAt: new Date(BASE + DAY), submissions: [] }] }],
      pick: (r) => r && r.tasks.map((e) => e.title).join('|') },
    { ask: 'Do ids order by plain character code (10 before 9, B before a) or by natural/locale order?',
      input: [{ timeZone: 'UTC', now: new Date(BASE + 30 * DAY), tasks: ['9', '10', 'B', 'a'].map((id) => ({ id, title: id, status: 'open', postedAt: new Date(BASE + DAY), submissions: [] })) }],
      pick: (r) => r && r.tasks.map((e) => e.id).join(',') },
    { ask: 'Does "age in whole 24-hour periods" count real 24 hours, or calendar days in the zone, across a daylight-saving change?',
      input: [{ timeZone: 'America/New_York', now: new Date(Date.UTC(2026, 2, 9, 12)), tasks: [{ id: 'a1', title: 'x', status: 'open', postedAt: new Date(Date.UTC(2026, 2, 7, 12)), submissions: [] }] }],
      pick: (r) => r && r.tasks[0].ageDays },
  ],
});
