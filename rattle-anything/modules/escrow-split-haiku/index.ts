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

const DEFAULT_HIDDEN_TEST_SHARE_BPS = 7500;
const MAX_BPS = 10000;

function assertBounty(bounty: number): void {
  if (!Number.isSafeInteger(bounty) || bounty < 0)
    throw new RangeError(
      "bounty must be a whole number of minor units, at least 0",
    );
}

function assertShare(hiddenTestShareBps: number): void {
  if (
    !Number.isSafeInteger(hiddenTestShareBps) ||
    hiddenTestShareBps < 0 ||
    hiddenTestShareBps > MAX_BPS
  )
    throw new RangeError(
      "hidden-test share must be a whole number of basis points from 0 to 10000",
    );
}

/**
 * Splits a bounty into the hidden-test release (the share, rounded down) and
 * the UAT release (the rest), exact for any bounty up to
 * Number.MAX_SAFE_INTEGER.
 */
export function splitBounty(bounty: number, hiddenTestShareBps: number): BountySplit {
  assertBounty(bounty);
  assertShare(hiddenTestShareBps);
  // BigInt keeps the product exact even when bounty * bps exceeds 2^53.
  const hidden = (BigInt(bounty) * BigInt(hiddenTestShareBps)) / BigInt(MAX_BPS);
  const hiddenTests = Number(hidden);
  return { hiddenTests, uat: bounty - hiddenTests };
}

function copyState(state: EscrowState): EscrowState {
  return {
    status: state.status,
    releases: state.releases.map((release) => ({ ...release })),
  };
}

function releasedSoFar(releases: Release[]): number {
  return releases.reduce((sum, release) => sum + release.amount, 0);
}

/**
 * Tails of the in-flight work per store, so that calls on the same store run
 * one after another even across handlers. Each tail never rejects.
 */
const queues = new WeakMap<EscrowStore, Promise<void>>();

function serialized<T>(store: EscrowStore, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(store) ?? Promise.resolve();
  const run = previous.then(work);
  queues.set(
    store,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

async function applyEvent(
  task: EscrowTask,
  split: BountySplit,
  store: EscrowStore,
  event: EscrowEvent,
): Promise<EscrowState> {
  const bounty = task.bounty;
  const stored = await store.get();
  const current: EscrowState = stored
    ? copyState(stored)
    : { status: bounty === 0 ? "pro bono" : "locked", releases: [] };

  // A pro bono task has no escrow, so no gate event moves money or changes it.
  if (bounty === 0) return current;

  const releases = current.releases;
  const hasHiddenTests = releases.some((release) => release.kind === "hidden-tests");
  const hasUat = releases.some((release) => release.kind === "uat");

  switch (event.kind) {
    case "hidden-tests-failed":
      return current;
    case "hidden-tests-passed":
      if (hasHiddenTests) return current;
      releases.push({ kind: "hidden-tests", amount: split.hiddenTests });
      break;
    case "uat-approved":
      if (!hasHiddenTests)
        throw new Error(
          "the hidden tests have not passed, so the hidden-test share has not been released",
        );
      if (hasUat) return current;
      releases.push({ kind: "uat", amount: bounty - releasedSoFar(releases) });
      break;
    default:
      throw new Error(`unknown gate event kind: ${String((event as { kind: unknown }).kind)}`);
  }

  const remaining = bounty - releasedSoFar(releases);
  current.status = remaining === 0 ? "fully released" : "partially released";
  await store.set(copyState(current));
  return current;
}

/** Creates the event handler that releases the task's escrow on gate events. */
export function createEscrowHandler(task: EscrowTask, store: EscrowStore): EscrowHandler {
  const split = splitBounty(
    task.bounty,
    task.hiddenTestShareBps ?? DEFAULT_HIDDEN_TEST_SHARE_BPS,
  );
  return {
    handle(event: EscrowEvent): Promise<EscrowState> {
      return serialized(store, () => applyEvent(task, split, store, event));
    },
  };
}
