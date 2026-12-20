/**
 * The store a counter is created over, supplied by the caller. Its calls may
 * take any time to resolve, and `set` may reject.
 */
export interface UsageStore {
  /** Resolves to the saved value for `key`, or `undefined` if none is saved. */
  get(key: string): Promise<unknown>;
  /** Saves `value` under `key`. May reject. */
  set(key: string, value: unknown): Promise<void>;
}

/**
 * The tokens and cost one model call reports: a task id, a contributor id,
 * input tokens, output tokens and a cost in micro-dollars, each count a whole
 * number of at least 0.
 */
export interface UsageReport {
  taskId: string;
  contributorId: string;
  inputTokens: number;
  outputTokens: number;
  costMicroDollars: number;
}

/**
 * Exact summed totals of input tokens, output tokens and cost in
 * micro-dollars. A task or contributor with no reports totals 0 for each.
 */
export interface UsageTotals {
  inputTokens: bigint;
  outputTokens: bigint;
  costMicroDollars: bigint;
}

const ZERO: UsageTotals = { inputTokens: 0n, outputTokens: 0n, costMicroDollars: 0n };

type Stored = { task: UsageTotals; contributors: Map<string, UsageTotals> };

function add(a: UsageTotals, r: UsageTotals): UsageTotals {
  return {
    inputTokens: a.inputTokens + r.inputTokens,
    outputTokens: a.outputTokens + r.outputTokens,
    costMicroDollars: a.costMicroDollars + r.costMicroDollars,
  };
}

function encodeTotals(t: UsageTotals): string[] {
  return [t.inputTokens.toString(), t.outputTokens.toString(), t.costMicroDollars.toString()];
}

function decodeTotals(v: unknown): UsageTotals {
  if (!Array.isArray(v) || v.length !== 3) throw new Error("corrupt usage record");
  return { inputTokens: BigInt(v[0]), outputTokens: BigInt(v[1]), costMicroDollars: BigInt(v[2]) };
}

function decode(v: unknown): Stored {
  if (v === undefined || v === null) return { task: ZERO, contributors: new Map() };
  const o = v as { task: unknown; contributors: unknown };
  if (typeof o !== "object" || !Array.isArray(o.contributors)) throw new Error("corrupt usage record");
  const contributors = new Map<string, UsageTotals>();
  for (const [id, t] of o.contributors as [string, unknown][]) contributors.set(id, decodeTotals(t));
  return { task: decodeTotals(o.task), contributors };
}

function encode(s: Stored): unknown {
  return {
    task: encodeTotals(s.task),
    contributors: [...s.contributors].map(([id, t]) => [id, encodeTotals(t)]),
  };
}

function validCount(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && Number.isInteger(n) && n >= 0;
}

/**
 * Counts token usage per task and per contributor on that task, over a store
 * the caller supplies. A new counter over the same store sees the totals
 * already counted.
 */
export class UsageCounter {
  private readonly store: UsageStore;
  private readonly tails = new Map<string, Promise<unknown>>();

  /** Creates a counter over `store`. */
  constructor(store: UsageStore) {
    this.store = store;
  }

  private key(taskId: string): string {
    return "usage:v1:" + encodeURIComponent(taskId);
  }

  /** Runs `fn` after all earlier work on the same key has settled. */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return run;
  }

  /**
   * Adds `report` to its task's total and to its contributor's total on that
   * task. Reports may overlap; reports on different tasks do not wait for
   * each other. Resolves only once the totals are saved.
   *
   * Rejects with an error, changing no total, if the report has an empty
   * task or contributor id, or a count that is negative, fractional or not a
   * number. Rejects with the store's error, counting nothing, if the store's
   * `set` rejects.
   */
  async report(report: UsageReport): Promise<void> {
    const r = report as unknown as Record<string, unknown> | null;
    if (
      r === null ||
      typeof r !== "object" ||
      typeof r.taskId !== "string" ||
      r.taskId === "" ||
      typeof r.contributorId !== "string" ||
      r.contributorId === "" ||
      !validCount(r.inputTokens) ||
      !validCount(r.outputTokens) ||
      !validCount(r.costMicroDollars)
    ) {
      throw new Error("invalid usage report");
    }
    const delta: UsageTotals = {
      inputTokens: BigInt(r.inputTokens),
      outputTokens: BigInt(r.outputTokens),
      costMicroDollars: BigInt(r.costMicroDollars),
    };
    const taskId = r.taskId;
    const contributorId = r.contributorId;
    const key = this.key(taskId);
    await this.serial(key, async () => {
      const cur = decode(await this.store.get(key));
      const next: Stored = {
        task: add(cur.task, delta),
        contributors: new Map(cur.contributors),
      };
      next.contributors.set(contributorId, add(cur.contributors.get(contributorId) ?? ZERO, delta));
      await this.store.set(key, encode(next));
    });
  }

  /** Resolves to the totals of task `taskId`. */
  async taskTotals(taskId: string): Promise<UsageTotals> {
    const key = this.key(taskId);
    return this.serial(key, async () => decode(await this.store.get(key)).task);
  }

  /** Resolves to the totals of contributor `contributorId` on task `taskId`. */
  async contributorTotals(taskId: string, contributorId: string): Promise<UsageTotals> {
    const key = this.key(taskId);
    return this.serial(key, async () => decode(await this.store.get(key)).contributors.get(contributorId) ?? ZERO);
  }
}
