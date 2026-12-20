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

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 12;
const TTL_MS = 14 * 24 * 60 * 60 * 1000;

interface CodeRecord {
  code: string;
  taskId: string;
  createdAt: number;
  expiresAt: number;
  revoked: boolean;
  usedBy?: string;
  usedAt?: number;
}

const normalize = (code: string): string =>
  String(code).replace(/[\s-]+/g, "").toUpperCase();

/** A registry of invite codes that grant contributors access to invite-only tasks. */
export class InviteRegistry {
  private readonly store: Store;
  private readonly now: Clock;
  private readonly randomInt: RandomInt;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(options: RegistryOptions) {
    this.store = options.store;
    this.now = options.now;
    this.randomInt = options.randomInt;
  }

  /** Runs operations one at a time so concurrent calls cannot interleave. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async getRecord(code: string): Promise<CodeRecord | undefined> {
    const v = await this.store.get(`code:${code}`);
    return v === undefined || v === null ? undefined : { ...(v as CodeRecord) };
  }

  private async getList(key: string): Promise<string[]> {
    const v = await this.store.get(key);
    return Array.isArray(v) ? [...(v as string[])] : [];
  }

  private view(r: CodeRecord, at: number): InviteCode {
    let state: CodeState;
    if (r.usedBy !== undefined) state = "used";
    else if (r.revoked) state = "revoked";
    else if (at >= r.expiresAt) state = "expired";
    else state = "unused";
    const out: InviteCode = {
      code: r.code,
      taskId: r.taskId,
      createdAt: new Date(r.createdAt),
      expiresAt: new Date(r.expiresAt),
      state,
    };
    if (r.usedBy !== undefined) {
      out.usedBy = r.usedBy;
      out.usedAt = new Date(r.usedAt as number);
    }
    return out;
  }

  /**
   * Creates a code for a task at the clock's current time. The new code is
   * unused and expires 14 days later; a code that would repeat one already
   * in the registry is drawn again.
   */
  create(taskId: string): Promise<InviteCode> {
    return this.serial(async () => {
      const at = this.now().getTime();
      let code = "";
      for (;;) {
        code = "";
        for (let i = 0; i < CODE_LENGTH; i++) {
          code += ALPHABET[this.randomInt(ALPHABET.length)];
        }
        if ((await this.getRecord(code)) === undefined) break;
      }
      const rec: CodeRecord = {
        code,
        taskId,
        createdAt: at,
        expiresAt: at + TTL_MS,
        revoked: false,
      };
      await this.store.set(`code:${code}`, { ...rec });
      const key = `task:${taskId}`;
      const codes = await this.getList(key);
      codes.push(code);
      await this.store.set(key, codes);
      return this.view(rec, at);
    });
  }

  /**
   * Redeems a code for a contributor at the clock's current time, granting
   * access to the code's task. The code is read however it is typed:
   * lowercase, with spaces, or with a "-" in it.
   */
  redeem(code: string, contributorId: string): Promise<RedeemResult> {
    return this.serial(async () => {
      const at = this.now().getTime();
      const c = normalize(code);
      const rec = await this.getRecord(c);
      if (rec === undefined) return { ok: false, reason: "unknown" };
      if (rec.usedBy !== undefined) return { ok: false, reason: "used" };
      if (rec.revoked) return { ok: false, reason: "revoked" };
      if (at >= rec.expiresAt) return { ok: false, reason: "expired" };
      const key = `access:${contributorId}`;
      const tasks = await this.getList(key);
      if (tasks.includes(rec.taskId)) {
        return { ok: false, reason: "already has access" };
      }
      rec.usedBy = contributorId;
      rec.usedAt = at;
      await this.store.set(`code:${c}`, { ...rec });
      tasks.push(rec.taskId);
      await this.store.set(key, tasks);
      return { ok: true, taskId: rec.taskId };
    });
  }

  /** Revokes a code. Throws if the code has been used. */
  revoke(code: string): Promise<void> {
    return this.serial(async () => {
      const c = normalize(code);
      const rec = await this.getRecord(c);
      if (rec === undefined) throw new Error(`unknown code: ${code}`);
      if (rec.usedBy !== undefined) throw new Error("code has been used");
      if (rec.revoked) return;
      rec.revoked = true;
      await this.store.set(`code:${c}`, { ...rec });
    });
  }

  /** Whether a contributor has access to a task. */
  hasAccess(contributorId: string, taskId: string): Promise<boolean> {
    return this.serial(async () =>
      (await this.getList(`access:${contributorId}`)).includes(taskId),
    );
  }

  /** The tasks a contributor has access to. */
  tasksFor(contributorId: string): Promise<string[]> {
    return this.serial(() => this.getList(`access:${contributorId}`));
  }

  /** Lists a task's codes with their state at the clock's current time. */
  list(taskId: string): Promise<InviteCode[]> {
    return this.serial(async () => {
      const at = this.now().getTime();
      const out: InviteCode[] = [];
      for (const c of await this.getList(`task:${taskId}`)) {
        const rec = await this.getRecord(c);
        if (rec !== undefined) out.push(this.view(rec, at));
      }
      return out;
    });
  }
}
