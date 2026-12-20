/** The kinds of gate event delivered for a task. */
export type EscrowEventKind =
  | "hidden-tests-passed"
  | "hidden-tests-failed"
  | "uat-approved";

/** An event for the task, delivered by the payment worker at least once. */
export interface EscrowEvent {
  id: string;
  kind: EscrowEventKind;
}

/** A task whose bounty is locked in escrow when it is posted. */
export interface EscrowTask {
  /** The bounty in whole minor units, at least 0. */
  bounty: number;
  /** The hidden-test share in basis points, from 0 to 10000; by default 7500. */
  hiddenTestShareBps?: number;
}

/** Where the task's escrow stands. */
export type EscrowStatus =
  | "locked"
  | "partially released"
  | "fully released"
  | "pro bono";

/** Which gate a release was for: the hidden-test share or the rest, with UAT. */
export type ReleaseKind = "hidden-tests" | "uat";

/** A recorded release of money to the contributor. */
export interface Release {
  kind: ReleaseKind;
  /** The amount released, in whole minor units. */
  amount: number;
}

/** The task's escrow as recorded in the store. */
export interface EscrowState {
  status: EscrowStatus;
  /** Every release recorded so far, in the order recorded. */
  releases: Release[];
}

/**
 * The store the caller supplies. `get` resolves to `undefined` when nothing
 * has been saved yet.
 */
export interface EscrowStore {
  get(): Promise<EscrowState | undefined>;
  set(state: EscrowState): Promise<void>;
}

/** The two amounts a bounty is released in; they always add up to the bounty. */
export interface BountySplit {
  /** The hidden-test release, rounded down. */
  hiddenTests: number;
  /** The UAT release: the rest of the bounty. */
  uat: number;
}

/** Handles gate events for one task over the caller's store. */
export interface EscrowHandler {
  /**
   * Handles one event and resolves to the task's escrow afterwards. Money
   * moves once: a repeated event, or the same event delivered twice at the
   * same time, records nothing more.
   *
   * Rejects with an error saying the hidden tests have not passed when
   * "uat-approved" is handled before the hidden-test share was released.
   * Rejects with the store's error when the store rejects; nothing is
   * recorded and the same event can be handled again.
   */
  handle(event: EscrowEvent): Promise<EscrowState>;
}

/**
 * Splits a bounty into the hidden-test release (the share, rounded down) and
 * the UAT release (the rest), exact for any bounty up to
 * Number.MAX_SAFE_INTEGER.
 */
export function splitBounty(bounty: number, hiddenTestShareBps: number): BountySplit {
  if (!Number.isSafeInteger(bounty) || bounty < 0) {
    throw new RangeError("bounty must be a whole number of at least 0");
  }
  if (!Number.isInteger(hiddenTestShareBps) || hiddenTestShareBps < 0 || hiddenTestShareBps > 10000) {
    throw new RangeError("hiddenTestShareBps must be a whole number from 0 to 10000");
  }
  const hiddenTests = Number((BigInt(bounty) * BigInt(hiddenTestShareBps)) / 10000n);
  return { hiddenTests, uat: bounty - hiddenTests };
}

function copy(state: EscrowState): EscrowState {
  return { status: state.status, releases: state.releases.map((r) => ({ ...r })) };
}

/** Creates the event handler that releases the task's escrow on gate events. */
export function createEscrowHandler(task: EscrowTask, store: EscrowStore): EscrowHandler {
  const split = splitBounty(task.bounty, task.hiddenTestShareBps ?? 7500);
  const proBono = task.bounty === 0;
  const initial: EscrowState = { status: proBono ? "pro bono" : "locked", releases: [] };

  const statusFor = (releases: Release[]): EscrowStatus => {
    if (proBono) return "pro bono";
    const total = releases.reduce((sum, r) => sum + r.amount, 0);
    if (total === task.bounty && releases.some((r) => r.kind === "uat")) return "fully released";
    if (total === task.bounty) return "fully released";
    return releases.length > 0 ? "partially released" : "locked";
  };

  const process_ = async (event: EscrowEvent): Promise<EscrowState> => {
    const saved = await store.get();
    const current = saved ?? initial;
    const has = (kind: ReleaseKind) => current.releases.some((r) => r.kind === kind);

    if (event.kind === "hidden-tests-failed") return copy(current);

    if (event.kind === "hidden-tests-passed") {
      if (has("hidden-tests")) return copy(current);
      const releases: Release[] = [...current.releases, { kind: "hidden-tests", amount: split.hiddenTests }];
      const next: EscrowState = { status: statusFor(releases), releases };
      await store.set(copy(next));
      return copy(next);
    }

    if (event.kind === "uat-approved") {
      if (!has("hidden-tests")) throw new Error("the hidden tests have not passed");
      if (has("uat")) return copy(current);
      const releases: Release[] = [...current.releases, { kind: "uat", amount: split.uat }];
      const next: EscrowState = { status: statusFor(releases), releases };
      await store.set(copy(next));
      return copy(next);
    }

    throw new Error(`unknown event kind: ${String((event as EscrowEvent).kind)}`);
  };

  // Events are handled one at a time so concurrent duplicates record once.
  let tail: Promise<unknown> = Promise.resolve();
  return {
    handle(event: EscrowEvent): Promise<EscrowState> {
      const run = tail.then(() => process_(event));
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
