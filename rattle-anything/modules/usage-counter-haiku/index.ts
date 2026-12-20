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

/** In-memory form of one task's saved record. */
interface Ledger {
  task: UsageTotals;
  contributors: Map<string, UsageTotals>;
}

/** Form a ledger takes in the store: bigints as decimal strings, so JSON survives. */
interface StoredTotals {
  inputTokens: string;
  outputTokens: string;
  costMicroDollars: string;
}

interface StoredLedger {
  task: StoredTotals;
  contributors: [string, StoredTotals][];
}

const COUNT_FIELDS = ["inputTokens", "outputTokens", "costMicroDollars"] as const;

function zeroTotals(): UsageTotals {
  return { inputTokens: 0n, outputTokens: 0n, costMicroDollars: 0n };
}

function validateReport(report: UsageReport): void {
  if (typeof report.taskId !== "string" || report.taskId === "") {
    throw new Error("usage report needs a non-empty task id");
  }
  if (typeof report.contributorId !== "string" || report.contributorId === "") {
    throw new Error("usage report needs a non-empty contributor id");
  }
  for (const field of COUNT_FIELDS) {
    const value: unknown = report[field];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new Error(`usage report ${field} must be a whole number of at least 0`);
    }
  }
}

function addReport(totals: UsageTotals, report: UsageReport): UsageTotals {
  return {
    inputTokens: totals.inputTokens + BigInt(report.inputTokens),
    outputTokens: totals.outputTokens + BigInt(report.outputTokens),
    costMicroDollars: totals.costMicroDollars + BigInt(report.costMicroDollars),
  };
}

function encodeTotals(totals: UsageTotals): StoredTotals {
  return {
    inputTokens: totals.inputTokens.toString(),
    outputTokens: totals.outputTokens.toString(),
    costMicroDollars: totals.costMicroDollars.toString(),
  };
}

function decodeTotals(value: unknown): UsageTotals {
  if (typeof value !== "object" || value === null) {
    throw new Error("corrupt usage record: totals are not an object");
  }
  const fields = value as Record<string, unknown>;
  const decoded = zeroTotals();
  const parse = (field: string): bigint => {
    const text = fields[field];
    if (typeof text !== "string" || !/^\d+$/.test(text)) {
      throw new Error(`corrupt usage record: ${field} is not a count`);
    }
    return BigInt(text);
  };
  decoded.inputTokens = parse("inputTokens");
  decoded.outputTokens = parse("outputTokens");
  decoded.costMicroDollars = parse("costMicroDollars");
  return decoded;
}

function decodeLedger(raw: unknown): Ledger {
  if (raw === undefined) {
    return { task: zeroTotals(), contributors: new Map() };
  }
  if (typeof raw !== "object" || raw === null) {
    throw new Error("corrupt usage record");
  }
  const stored = raw as Partial<StoredLedger>;
  if (!Array.isArray(stored.contributors)) {
    throw new Error("corrupt usage record: contributors missing");
  }
  const contributors = new Map<string, UsageTotals>();
  for (const entry of stored.contributors) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string") {
      throw new Error("corrupt usage record: bad contributor entry");
    }
    contributors.set(entry[0], decodeTotals(entry[1]));
  }
  return { task: decodeTotals(stored.task), contributors };
}

function encodeLedger(ledger: Ledger): StoredLedger {
  return {
    task: encodeTotals(ledger.task),
    contributors: [...ledger.contributors].map(([id, totals]) => [id, encodeTotals(totals)]),
  };
}

/** One record per task, so a report is a single `set` and lands whole or not at all. */
function keyFor(taskId: string): string {
  return JSON.stringify(["usage", taskId]);
}

/**
 * Counts token usage per task and per contributor on that task, over a store
 * the caller supplies. A new counter over the same store sees the totals
 * already counted.
 */
export class UsageCounter {
  private readonly store: UsageStore;
  /** Tail of the queue of operations for each task, so they run one at a time. */
  private readonly queues = new Map<string, Promise<void>>();

  /** Creates a counter over `store`. */
  constructor(store: UsageStore) {
    this.store = store;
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
    validateReport(report);
    return this.enqueue(report.taskId, async () => {
      const ledger = await this.load(report.taskId);
      const current = ledger.contributors.get(report.contributorId) ?? zeroTotals();
      ledger.contributors.set(report.contributorId, addReport(current, report));
      ledger.task = addReport(ledger.task, report);
      // Only mutate the in-memory copy above; nothing is counted until this save succeeds.
      await this.store.set(keyFor(report.taskId), encodeLedger(ledger));
    });
  }

  /** Resolves to the totals of task `taskId`. */
  async taskTotals(taskId: string): Promise<UsageTotals> {
    return this.enqueue(taskId, async () => {
      const ledger = await this.load(taskId);
      return { ...ledger.task };
    });
  }

  /** Resolves to the totals of contributor `contributorId` on task `taskId`. */
  async contributorTotals(taskId: string, contributorId: string): Promise<UsageTotals> {
    return this.enqueue(taskId, async () => {
      const ledger = await this.load(taskId);
      return { ...(ledger.contributors.get(contributorId) ?? zeroTotals()) };
    });
  }

  private async load(taskId: string): Promise<Ledger> {
    return decodeLedger(await this.store.get(keyFor(taskId)));
  }

  /**
   * Runs `operation` after every earlier operation on the same task has
   * settled, so reads see completed reports and no update is lost. A failed
   * operation does not block the ones queued after it.
   */
  private enqueue<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(taskId) ?? Promise.resolve();
    const run = previous.then(operation);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(taskId, tail);
    void tail.then(() => {
      if (this.queues.get(taskId) === tail) {
        this.queues.delete(taskId);
      }
    });
    return run;
  }
}
