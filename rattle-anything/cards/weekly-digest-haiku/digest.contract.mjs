import { buildDigest, isDigestDue } from '<trials>/b/weekly-digest/haiku/src/index.ts';

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 14, 9, 0, 0); // fixed "now"
const goodZones = ['Asia/Singapore', 'America/New_York', 'UTC', 'Pacific/Kiritimati', 'Europe/London'];
const zone = gen.of(...goodZones);
const badZone = gen.of('Not/AZone', 'Mars/Olympus');
const anyZone = gen.any(zone, zone, badZone);
const isGoodZone = (z) => goodZones.includes(z);

const weekdayIn = (tz, d) => new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(d);

const nameOk = (e, tz) => e instanceof Error && String(e.message).includes(tz);

contract('isDigestDue', isDigestDue, {
  file: 'src/index.ts',
  inputs: [anyZone, gen.map(gen.int(0, 14 * DAY), (n) => new Date(NOW - 7 * DAY + n))],
  requires: [],
  ensures: [
    { says: 'it is due exactly when it is Monday in that time zone',
      from: 'doc comment: "true during Monday in the organization\'s time zone"',
      when: (tz) => isGoodZone(tz),
      check: (r, tz, now) => r === (weekdayIn(tz, now) === 'Monday') },
  ],
  rejects: [
    { says: 'an unknown time zone throws an error that names the time zone',
      from: 'doc comment: "Throws an error naming the time zone when it is unknown."',
      when: (tz) => !isGoodZone(tz), check: (e, tz) => nameOk(e, tz) },
  ],
  pure: true,
  unsaid: [
    { ask: 'What if the time zone is an empty string?', input: ['', new Date(NOW)] },
    { ask: 'What if now is an invalid Date?', input: ['UTC', new Date(NaN)] },
  ],
});

// ---- buildDigest ----
const ids = (n) => Array.from({ length: n }, (_, i) => 't' + String(i).padStart(2, '0'));
// offsets (days before now), clustered around the 14-day boundary
const dayOffset = gen.any(
  gen.of(0, 1, 13 * DAY, 14 * DAY - 1, 14 * DAY, 14 * DAY + 1, 15 * DAY),
  gen.int(0, 40 * DAY),
);
const taskList = (s) => {
  const n = gen.int(0, 8)(s);
  return ids(n).map((id) => {
    const posted = gen.any(dayOffset, gen.int(14 * DAY, 60 * DAY))(s); // before now
    const sc = gen.int(0, 4)(s);
    const subs = [];
    for (let i = 0; i < sc; i++) {
      const back = gen.any(dayOffset, gen.int(0, posted))(s);
      const b = Math.min(back, posted); // submission not before posting, not after now
      subs.push({ at: new Date(NOW - b), gate: gen.of(1, 2, 3)(s) });
    }
    return { id, title: 'Task ' + id, status: gen.of('open', 'open', 'merged')(s), postedAt: new Date(NOW - posted), submissions: subs };
  });
};
const input = gen.map(gen.tuple(taskList, zone), ([tasks, timeZone]) => ({ timeZone, tasks, now: new Date(NOW) }));
const badInput = gen.map(gen.tuple(taskList, badZone), ([tasks, timeZone]) => ({ timeZone, tasks, now: new Date(NOW) }));

const open = (inp) => inp.tasks.filter((t) => t.status === 'open');
const byId = (inp, id) => inp.tasks.find((t) => t.id === id);
const latest = (t) => Math.max(t.postedAt.getTime(), ...t.submissions.map((x) => x.at.getTime()));

contract('buildDigest', buildDigest, {
  file: 'src/index.ts',
  inputs: [gen.any(input, input, badInput)],
  requires: [],
  ensures: [
    { says: 'there is no digest at all (null) exactly when no task is open',
      from: 'doc comment: "Returns null when no task is open: there is no digest at all, rather than an empty one."',
      when: (inp) => isGoodZone(inp.timeZone),
      check: (r, inp) => (r === null) === (open(inp).length === 0) },
    { says: 'every open task is listed once and merged tasks are not listed',
      from: 'doc comment: "Builds the weekly digest of open tasks; merged tasks are not listed."',
      when: (inp) => isGoodZone(inp.timeZone) && open(inp).length > 0,
      check: (r, inp) => r.tasks.map((e) => e.id).sort().join() === open(inp).map((t) => t.id).sort().join() },
    { says: 'age is the whole 24-hour periods since the task was posted',
      from: 'DigestEntry.ageDays doc: "Age in whole 24-hour periods since the task was posted."',
      when: (inp) => isGoodZone(inp.timeZone) && open(inp).length > 0,
      check: (r, inp) => r.tasks.every((e) => e.ageDays === Math.floor((inp.now - byId(inp, e.id).postedAt) / DAY)) },
    { says: 'the submission count is the number of submissions',
      from: 'DigestEntry.submissions doc: "Number of submissions."',
      when: (inp) => isGoodZone(inp.timeZone) && open(inp).length > 0,
      check: (r, inp) => r.tasks.every((e) => e.submissions === byId(inp, e.id).submissions.length) },
    { says: 'the furthest gate is the highest gate any submission reached, 0 with no submissions',
      from: 'FurthestGate doc: "The furthest gate reached across a task\'s submissions; 0 when it has none."',
      when: (inp) => isGoodZone(inp.timeZone) && open(inp).length > 0,
      check: (r, inp) => r.tasks.every((e) => e.furthestGate === Math.max(0, ...byId(inp, e.id).submissions.map((x) => x.gate))) },
    { says: 'a task is stalled when its latest submission (or its posting if none) is 14 days or more before now',
      from: 'DigestEntry.stalled doc: "True when the latest submission, or the posting if there is none, is 14 days or more before now."',
      when: (inp) => isGoodZone(inp.timeZone) && open(inp).length > 0,
      check: (r, inp) => r.tasks.every((e) => e.stalled === (inp.now - latest(byId(inp, e.id)) >= 14 * DAY)) },
    { says: 'stalled tasks come first, then the others; within each group older first, then by id',
      from: 'Digest.tasks doc: "Stalled tasks first, then the others; within each group, older tasks first, then by id."',
      when: (inp) => isGoodZone(inp.timeZone) && open(inp).length > 1,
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
    { says: 'an unknown time zone throws an error that names the time zone',
      from: 'doc comment: "Throws an error naming the time zone when it is unknown."',
      when: (inp) => !isGoodZone(inp.timeZone), check: (e, inp) => nameOk(e, inp.timeZone) },
  ],
  pure: true,
  pick: (r) => r === null ? null : { subject: r.subject, tasks: r.tasks.map((e) => `${e.id} age${e.ageDays} s${e.submissions} g${e.furthestGate} ${e.stalled ? 'STALLED' : ''}`) },
  unsaid: [
    { ask: 'With exactly one open task, is the subject "1 open task" or "1 open tasks"?',
      input: [{ timeZone: 'UTC', now: new Date(NOW), tasks: [{ id: 'a', title: 'A', status: 'open', postedAt: new Date(NOW - DAY), submissions: [] }] }] },
    { ask: 'What if a task was posted after now (clock skew)?',
      input: [{ timeZone: 'UTC', now: new Date(NOW), tasks: [{ id: 'a', title: 'A', status: 'open', postedAt: new Date(NOW + 3 * DAY), submissions: [] }] }] },
    { ask: 'What if two tasks share the same id?',
      input: [{ timeZone: 'UTC', now: new Date(NOW), tasks: [
        { id: 'a', title: 'A', status: 'open', postedAt: new Date(NOW - 2 * DAY), submissions: [] },
        { id: 'a', title: 'B', status: 'open', postedAt: new Date(NOW - 3 * DAY), submissions: [] }] }] },
    { ask: 'Is the digest built on any day, or only when it is Monday?',
      input: [{ timeZone: 'UTC', now: new Date(Date.UTC(2026, 11, 16, 9)), tasks: [{ id: 'a', title: 'A', status: 'open', postedAt: new Date(NOW - DAY), submissions: [] }] }] },
    { ask: 'Does a submission dated after now count toward "latest submission"?',
      input: [{ timeZone: 'UTC', now: new Date(NOW), tasks: [{ id: 'a', title: 'A', status: 'open', postedAt: new Date(NOW - 30 * DAY), submissions: [{ at: new Date(NOW + DAY), gate: 1 }] }] }] },
  ],
});
