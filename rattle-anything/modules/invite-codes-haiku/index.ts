/**
 * The store the caller supplies to a registry: async "get" and "set" whose
 * calls may take any time to resolve. `get` resolves to `undefined` for a
 * key that was never set; the values are whatever the registry stored.
 */
export interface Store {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

/** The clock the caller supplies: returns the current time. */
export type Clock = () => Date;

/**
 * The source of random integers the caller supplies: returns an integer
 * from 0 up to but not including `bound`.
 */
export type RandomInt = (bound: number) => number;

/** What a registry is built over. */
export interface RegistryOptions {
  store: Store;
  now: Clock;
  randomInt: RandomInt;
}

/** A code's state as the company sees it. */
export type CodeState = "unused" | "used" | "expired" | "revoked";

/** A code as listed for the company: its code, when it was made, when it expires, and its state. */
export interface InviteCode {
  code: string;
  taskId: string;
  createdAt: Date;
  expiresAt: Date;
  state: CodeState;
  /** Who used the code; present only when it was used. */
  usedBy?: string;
  /** When the code was used; present only when it was used. */
  usedAt?: Date;
}

/** Why a redemption failed. */
export type RedeemFailureReason =
  | "unknown"
  | "used"
  | "expired"
  | "revoked"
  | "already has access";

/** The outcome of redeeming a code: access to its task, or a failure with a reason. */
export type RedeemResult =
  | { ok: true; taskId: string }
  | { ok: false; reason: RedeemFailureReason };

// Codes are 8 characters from this alphabet (no I, O, 0 or 1, so they are
// hard to misread), shown as two groups of four with a "-" between them.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;
// How many fresh draws `create` makes before it gives up on a repeat streak.
const MAX_DRAWS = 100;

const CODE_KEY = "invite:code:";
const TASK_KEY = "invite:task:";
const ACCESS_KEY = "invite:access:";

/** What is stored for a code: plain values only, so the store can hold them as they are. */
interface CodeRecord {
  /** The canonical form of the code: uppercase, no spaces or dashes. */
  code: string;
  taskId: string;
  createdAt: number;
  expiresAt: number;
  revoked: boolean;
  usedBy?: string;
  usedAt?: number;
}

/** The canonical form a typed code is compared by. */
function canonical(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, "");
}

/** The form a code is shown in: two groups of four with a "-" between. */
function display(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** One random code, drawn character by character from the source of random integers. */
function draw(randomInt: RandomInt): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += ALPHABET[randomInt(ALPHABET.length)];
  }
  return code;
}

/** A registry of invite codes that grant contributors access to invite-only tasks. */
export class InviteRegistry {
  private readonly store: Store;
  private readonly now: Clock;
  private readonly randomInt: RandomInt;
  /**
   * The tail of the queue of operations. Each operation runs after the one
   * before it finishes, so a code cannot be redeemed twice when two
   * redemptions race over a store that resolves slowly.
   */
  private queue: Promise<void> = Promise.resolve();

  constructor(options: RegistryOptions) {
    this.store = options.store;
    this.now = options.now;
    this.randomInt = options.randomInt;
  }

  /**
   * Creates a code for a task at the clock's current time. The new code is
   * unused and expires 14 days later; a code that would repeat one already
   * in the registry is drawn again.
   */
  create(taskId: string): Promise<InviteCode> {
    return this.serial(async (): Promise<InviteCode> => {
      const at = this.now().getTime();
      let code: string | undefined;
      for (let i = 0; i < MAX_DRAWS && code === undefined; i++) {
        const candidate = draw(this.randomInt);
        if ((await this.readCode(candidate)) === undefined) code = candidate;
      }
      if (code === undefined) {
        throw new Error("could not draw a code that is not already in use");
      }
      const record: CodeRecord = {
        code,
        taskId,
        createdAt: at,
        expiresAt: at + LIFETIME_MS,
        revoked: false,
      };
      await this.store.set(CODE_KEY + code, record);
      await this.store.set(TASK_KEY + taskId, [...(await this.taskCodes(taskId)), code]);
      return this.toInviteCode(record);
    });
  }

  /**
   * Redeems a code for a contributor at the clock's current time, granting
   * access to the code's task. The code is read however it is typed:
   * lowercase, with spaces, or with a "-" in it.
   */
  redeem(code: string, contributorId: string): Promise<RedeemResult> {
    return this.serial(async (): Promise<RedeemResult> => {
      const at = this.now().getTime();
      const record = await this.readCode(canonical(code));
      if (record === undefined) return { ok: false, reason: "unknown" };
      const state = this.stateOf(record, at);
      if (state === "used") return { ok: false, reason: "used" };
      if (state === "revoked") return { ok: false, reason: "revoked" };
      if (state === "expired") return { ok: false, reason: "expired" };
      const tasks = await this.tasksOf(contributorId);
      // The code is left unused: the contributor already had what it grants.
      if (tasks.includes(record.taskId)) {
        return { ok: false, reason: "already has access" };
      }
      await this.store.set(CODE_KEY + record.code, {
        ...record,
        usedBy: contributorId,
        usedAt: at,
      });
      await this.store.set(ACCESS_KEY + contributorId, [...tasks, record.taskId]);
      return { ok: true, taskId: record.taskId };
    });
  }

  /** Revokes a code. Throws if the code has been used. */
  revoke(code: string): Promise<void> {
    return this.serial(async (): Promise<void> => {
      const key = canonical(code);
      const record = await this.readCode(key);
      if (record === undefined) throw new Error("unknown invite code");
      if (record.usedBy !== undefined) throw new Error("invite code has been used");
      if (record.revoked) return;
      await this.store.set(CODE_KEY + key, { ...record, revoked: true });
    });
  }

  /** Whether a contributor has access to a task. */
  hasAccess(contributorId: string, taskId: string): Promise<boolean> {
    return this.serial(async (): Promise<boolean> => {
      return (await this.tasksOf(contributorId)).includes(taskId);
    });
  }

  /** The tasks a contributor has access to. */
  tasksFor(contributorId: string): Promise<string[]> {
    return this.serial((): Promise<string[]> => this.tasksOf(contributorId));
  }

  /** Lists a task's codes with their state at the clock's current time. */
  list(taskId: string): Promise<InviteCode[]> {
    return this.serial(async (): Promise<InviteCode[]> => {
      const out: InviteCode[] = [];
      for (const code of await this.taskCodes(taskId)) {
        const record = await this.readCode(code);
        if (record !== undefined) out.push(this.toInviteCode(record));
      }
      return out;
    });
  }

  /** Runs one operation after every operation queued before it. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    // The queue itself never rejects, so one failed operation does not stall the next.
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async readCode(code: string): Promise<CodeRecord | undefined> {
    return (await this.store.get(CODE_KEY + code)) as CodeRecord | undefined;
  }

  private async taskCodes(taskId: string): Promise<string[]> {
    return ((await this.store.get(TASK_KEY + taskId)) as string[] | undefined) ?? [];
  }

  private async tasksOf(contributorId: string): Promise<string[]> {
    return ((await this.store.get(ACCESS_KEY + contributorId)) as string[] | undefined) ?? [];
  }

  /** A code's state at a time. Used wins over revoked, and revoked over expired. */
  private stateOf(record: CodeRecord, at: number): CodeState {
    if (record.usedBy !== undefined) return "used";
    if (record.revoked) return "revoked";
    if (at >= record.expiresAt) return "expired";
    return "unused";
  }

  private toInviteCode(record: CodeRecord): InviteCode {
    const out: InviteCode = {
      code: display(record.code),
      taskId: record.taskId,
      createdAt: new Date(record.createdAt),
      expiresAt: new Date(record.expiresAt),
      state: this.stateOf(record, this.now().getTime()),
    };
    if (record.usedBy !== undefined && record.usedAt !== undefined) {
      out.usedBy = record.usedBy;
      out.usedAt = new Date(record.usedAt);
    }
    return out;
  }
}
