/** A task's status: "open" or "merged". */
export type TaskStatus = "open" | "merged";

/** A gate a submission can reach: 1, 2 or 3. */
export type Gate = 1 | 2 | 3;

/** The furthest gate reached across a task's submissions; 0 when it has none. */
export type FurthestGate = 0 | Gate;

/** A submission to a task: its time and the furthest gate it reached. */
export interface Submission {
  at: Date;
  gate: Gate;
}

/** A posted task with its id, title, status, posting time and submissions. */
export interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  postedAt: Date;
  submissions: Submission[];
}

/** What the digest is built from: the organization's time zone, its tasks, and "now" as given by the caller. */
export interface DigestInput {
  /** An IANA time zone name such as "Asia/Singapore" or "America/New_York". */
  timeZone: string;
  tasks: Task[];
  now: Date;
}

/** An open task as listed in the digest, with its state. */
export interface DigestEntry {
  id: string;
  title: string;
  /** Age in whole 24-hour periods since the task was posted. */
  ageDays: number;
  /** Number of submissions. */
  submissions: number;
  furthestGate: FurthestGate;
  /** True when the latest submission, or the posting if there is none, is 14 days or more before now. */
  stalled: boolean;
}

/** The weekly digest of open tasks. */
export interface Digest {
  /** For example "Weekly digest: 5 open tasks, 2 stalled". */
  subject: string;
  /** Stalled tasks first, then the others; within each group, older tasks first, then by id. */
  tasks: DigestEntry[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const STALL_DAYS = 14;

function checkTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
  } catch {
    throw new Error(`Unknown time zone: ${timeZone}`);
  }
}

/**
 * Whether the digest is due: true during Monday in the organization's time zone.
 * Throws an error naming the time zone when it is unknown.
 */
export function isDigestDue(timeZone: string, now: Date): boolean {
  checkTimeZone(timeZone);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(now);
  return weekday === "Monday";
}

/**
 * Builds the weekly digest of open tasks; merged tasks are not listed.
 * Returns null when no task is open: there is no digest at all, rather than an empty one.
 * Throws an error naming the time zone when it is unknown.
 */
export function buildDigest(input: DigestInput): Digest | null {
  checkTimeZone(input.timeZone);
  const nowMs = input.now.getTime();
  const rows = input.tasks
    .filter((t) => t.status === "open")
    .map((t) => {
      let latest = t.postedAt.getTime();
      let gate = 0;
      for (const s of t.submissions) {
        latest = Math.max(latest, s.at.getTime());
        gate = Math.max(gate, s.gate);
      }
      const entry: DigestEntry = {
        id: t.id,
        title: t.title,
        ageDays: Math.max(0, Math.floor((nowMs - t.postedAt.getTime()) / DAY_MS)),
        submissions: t.submissions.length,
        furthestGate: gate as FurthestGate,
        stalled: nowMs - latest >= STALL_DAYS * DAY_MS,
      };
      return { entry, postedMs: t.postedAt.getTime() };
    });
  if (rows.length === 0) return null;
  rows.sort(
    (a, b) =>
      Number(b.entry.stalled) - Number(a.entry.stalled) ||
      a.postedMs - b.postedMs ||
      (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0),
  );
  const stalled = rows.filter((r) => r.entry.stalled).length;
  const n = rows.length;
  return {
    subject: `Weekly digest: ${n} open ${n === 1 ? "task" : "tasks"}, ${stalled} stalled`,
    tasks: rows.map((r) => r.entry),
  };
}
