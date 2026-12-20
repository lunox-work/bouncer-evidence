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

/**
 * Whether the digest is due: true during Monday in the organization's time zone.
 * Throws an error naming the time zone when it is unknown.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const STALL_MS = 14 * DAY_MS;

/** Throws an error naming the time zone when the runtime does not know it. */
function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new Error(`Unknown time zone: ${timeZone}`);
  }
}

export function isDigestDue(timeZone: string, now: Date): boolean {
  assertTimeZone(timeZone);
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
  }).format(now);
  return weekday === "Monday";
}

/**
 * Builds the weekly digest of open tasks; merged tasks are not listed.
 * Returns null when no task is open: there is no digest at all, rather than an empty one.
 * Throws an error naming the time zone when it is unknown.
 */
export function buildDigest(input: DigestInput): Digest | null {
  assertTimeZone(input.timeZone);
  const nowMs = input.now.getTime();

  const open = input.tasks.filter((task) => task.status === "open");
  if (open.length === 0) return null;

  const rows = open.map((task) => {
    const postedMs = task.postedAt.getTime();
    // Latest submission, or the posting itself when there is none.
    const latestMs =
      task.submissions.length === 0
        ? postedMs
        : Math.max(...task.submissions.map((s) => s.at.getTime()));
    const stalled = nowMs - latestMs >= STALL_MS;
    const entry: DigestEntry = {
      id: task.id,
      title: task.title,
      ageDays: Math.floor((nowMs - postedMs) / DAY_MS),
      submissions: task.submissions.length,
      furthestGate: task.submissions.reduce<FurthestGate>(
        (furthest, s) => (s.gate > furthest ? s.gate : furthest),
        0,
      ),
      stalled,
    };
    return { entry, postedMs };
  });

  rows.sort((a, b) => {
    if (a.entry.stalled !== b.entry.stalled) return a.entry.stalled ? -1 : 1;
    if (a.postedMs !== b.postedMs) return a.postedMs - b.postedMs;
    return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
  });

  const tasks = rows.map((row) => row.entry);
  const stalledCount = tasks.filter((t) => t.stalled).length;
  const noun = tasks.length === 1 ? "task" : "tasks";
  return {
    subject: `Weekly digest: ${tasks.length} open ${noun}, ${stalledCount} stalled`,
    tasks,
  };
}
