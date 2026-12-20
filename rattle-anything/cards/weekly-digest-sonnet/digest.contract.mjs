import { buildDigest, isDigestDue } from '<trials>/b/weekly-digest/sonnet/src/index.ts';

const DAY = 86400000;
const ZONES = ['UTC', 'Asia/Singapore', 'America/New_York', 'Pacific/Auckland', 'Europe/London'];
const BAD_ZONES = ['Mars/Olympus', 'Nowhere', 'Asia/Singapur'];
const NOW0 = Date.UTC(2026, 5, 15, 12, 0, 0);

const zone = gen.of(...ZONES);
const anyZone = gen.any(zone, zone, gen.of(...BAD_ZONES));

// ---- isDigestDue ----
const weekdayIn = (tz, d) => new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(d);
const instant = gen.map(
  gen.tuple(gen.int(0, 60), gen.of(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 23.999), gen.of(0, 1, 59999)),
  ([d, h, ms]) => new Date(Date.UTC(2026, 0, 1) + d * DAY + Math.floor(h * 3600000) + ms - 1 * (ms === 59999 ? 1 : 0)),
);
const instantMon = gen.map(
  gen.tuple(gen.int(0, 30), gen.of(-1, 0, 1, 2, 3)),
  ([w, k]) => new Date(Date.UTC(2026, 0, 5) + w * 7 * DAY + k * 3600000 * 5 - (k === 3 ? 1 : 0)),
);

contract('isDigestDue', isDigestDue, {
  file: 'src/index.ts',
  inputs: [anyZone, gen.any(instant, instantMon, instantMon)],
  throws: 'any',
  pure: true,
  ensures: [
    { says: 'it is due exactly when it is Monday in that time zone',
      from: 'doc comment: "true during Monday in the organization\'s time zone"',
      when: (tz) => !BAD_ZONES.includes(tz),
      check: (r, tz, now) => r === (weekdayIn(tz, now) === 'Monday') },
  ],
  rejects: [
    { says: 'an unknown time zone throws an error naming the zone',
      from: 'doc comment: "Throws an error naming the time zone when it is unknown."',
      when: (tz) => BAD_ZONES.includes(tz),
      check: (e, tz) => e instanceof Error && String(e.message).includes(tz) },
  ],
  unsaid: [
    { ask: 'What if the date is invalid (NaN)?', input: ['UTC', new Date(NaN)] },
    { ask: 'Is a time zone name in different letter case accepted?', input: ['utc', new Date(NOW0)] },
  ],
});

// ---- buildDigest ----
const gate = gen.of(1, 2, 3);
const task = (now, i) => (s) => {
  const posted = now - gen.any(gen.nat(40 * DAY), gen.of(0, 14 * DAY, 14 * DAY - 1, 14 * DAY + 1, DAY, DAY - 1, 2 * DAY, 3 * DAY))(s);
  const n = gen.of(0, 0, 1, 2, 3, 5)(s);
  const subs = [];
  for (let j = 0; j < n; j++) {
    const span = now - posted;
    const back = gen.any(gen.nat(span), gen.of(0, 14 * DAY, 14 * DAY - 1, 14 * DAY + 1))(s);
    const at = Math.min(Math.max(now - back, posted), now);
    subs.push({ at: new Date(at), gate: gate(s) });
  }
  return {
    id: 'T' + String(i).padStart(2, '0'),
    title: 'Task ' + i,
    status: gen.of('open', 'open', 'merged')(s),
    postedAt: new Date(posted),
    submissions: subs,
  };
};
const digestInput = (s) => {
  const now = NOW0 + gen.nat(1000 * DAY)(s);
  const k = gen.of(0, 1, 2, 3, 4, 6, 9)(s);
  const tasks = [];
  for (let i = 0; i < k; i++) tasks.push(task(now, i)(s));
  // shuffle so input order does not match id order
  for (let i = tasks.length - 1; i > 0; i--) { const j = gen.int(0, i)(s); [tasks[i], tasks[j]] = [tasks[j], tasks[i]]; }
  return { timeZone: anyZone(s), tasks, now: new Date(now) };
};

const ok = (inp) => !BAD_ZONES.includes(inp.timeZone);
const open = (inp) => inp.tasks.filter((t) => t.status === 'open');
const lastAt = (t) => t.submissions.length ? Math.max(...t.submissions.map((x) => x.at.getTime())) : t.postedAt.getTime();
const byId = (inp, id) => inp.tasks.find((t) => t.id === id);

contract('buildDigest', buildDigest, {
  file: 'src/index.ts',
  inputs: [digestInput],
  throws: 'any',
  pure: true,
  ensures: [
    { says: 'there is no digest (null) when no task is open',
      from: 'doc comment: "Returns null when no task is open: there is no digest at all, rather than an empty one."',
      when: (inp) => ok(inp) && open(inp).length === 0,
      check: (r) => r === null },
    { says: 'there is a digest when at least one task is open',
      from: 'doc comment: "Builds the weekly digest of open tasks" / "Returns null when no task is open"',
      when: (inp) => ok(inp) && open(inp).length > 0,
      check: (r) => r !== null && typeof r === 'object' },
    { says: 'lists every open task once and no merged task',
      from: 'doc comment: "Builds the weekly digest of open tasks; merged tasks are not listed."',
      when: (inp) => ok(inp) && open(inp).length > 0,
      check: (r, inp) => r && [...r.tasks.map((e) => e.id)].sort().join() === open(inp).map((t) => t.id).sort().join() },
    { says: 'age is whole 24-hour periods since posting',
      from: 'DigestEntry.ageDays doc: "Age in whole 24-hour periods since the task was posted."',
      when: (inp) => ok(inp) && open(inp).length > 0,
      check: (r, inp) => r.tasks.every((e) => e.ageDays === Math.floor((inp.now.getTime() - byId(inp, e.id).postedAt.getTime()) / DAY)) },
    { says: 'submissions is the number of submissions',
      from: 'DigestEntry.submissions doc: "Number of submissions."',
      when: (inp) => ok(inp) && open(inp).length > 0,
      check: (r, inp) => r.tasks.every((e) => e.submissions === byId(inp, e.id).submissions.length) },
    { says: 'furthest gate is the highest gate reached, 0 with no submissions',
      from: 'FurthestGate doc: "The furthest gate reached across a task\'s submissions; 0 when it has none."',
      when: (inp) => ok(inp) && open(inp).length > 0,
      check: (r, inp) => r.tasks.every((e) => e.furthestGate === Math.max(0, ...byId(inp, e.id).submissions.map((x) => x.gate))) },
    { says: 'stalled when the latest submission (or the posting) is 14 days or more before now',
      from: 'DigestEntry.stalled doc: "True when the latest submission, or the posting if there is none, is 14 days or more before now."',
      when: (inp) => ok(inp) && open(inp).length > 0,
      check: (r, inp) => r.tasks.every((e) => e.stalled === (inp.now.getTime() - lastAt(byId(inp, e.id)) >= 14 * DAY)) },
    { says: 'stalled tasks come first, then older tasks first, then by id',
      from: 'Digest.tasks doc: "Stalled tasks first, then the others; within each group, older tasks first, then by id."',
      when: (inp) => ok(inp) && open(inp).length > 1,
      check: (r, inp) => r.tasks.every((e, i) => {
        if (i === 0) return true;
        const p = r.tasks[i - 1];
        if (p.stalled !== e.stalled) return p.stalled && !e.stalled;
        const pa = byId(inp, p.id).postedAt.getTime(), ea = byId(inp, e.id).postedAt.getTime();
        if (pa !== ea) return pa < ea;
        return p.id < e.id;
      }) },
  ],
  rejects: [
    { says: 'an unknown time zone throws an error naming the zone',
      from: 'doc comment: "Throws an error naming the time zone when it is unknown."',
      when: (inp) => !ok(inp),
      check: (e, inp) => e instanceof Error && String(e.message).includes(inp.timeZone) },
  ],
  pick: (r) => r === null ? null : r.tasks.map((e) => `${e.id} age${e.ageDays} subs${e.submissions} g${e.furthestGate}${e.stalled ? ' STALLED' : ''}`),
  unsaid: [
    { ask: 'What does the subject say for exactly one open task ("1 open task" or "1 open tasks")?',
      input: [{ timeZone: 'UTC', now: new Date(NOW0), tasks: [{ id: 'A', title: 'a', status: 'open', postedAt: new Date(NOW0 - DAY), submissions: [] }] }] },
    { ask: 'Does an open task posted in the future (after now) get a negative age?',
      input: [{ timeZone: 'UTC', now: new Date(NOW0), tasks: [{ id: 'A', title: 'a', status: 'open', postedAt: new Date(NOW0 + 3 * DAY), submissions: [] }] }] },
    { ask: 'Do days count in the organization time zone, or as plain 24-hour periods around a daylight-saving change?',
      input: [{ timeZone: 'America/New_York', now: new Date(Date.UTC(2026, 2, 9, 12)), tasks: [{ id: 'A', title: 'a', status: 'open', postedAt: new Date(Date.UTC(2026, 2, 8, 6)), submissions: [] }] }] },
    { ask: 'Two tasks with the same id: both listed?',
      input: [{ timeZone: 'UTC', now: new Date(NOW0), tasks: [{ id: 'A', title: 'a', status: 'open', postedAt: new Date(NOW0 - DAY), submissions: [] }, { id: 'A', title: 'b', status: 'open', postedAt: new Date(NOW0 - DAY), submissions: [] }] }] },
    { ask: 'Does an unknown time zone throw even when no task is open?',
      input: [{ timeZone: 'Mars/Olympus', now: new Date(NOW0), tasks: [] }] },
  ],
});
