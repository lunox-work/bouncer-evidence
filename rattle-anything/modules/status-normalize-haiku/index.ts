/** The fixed set of sandbox statuses: "draft", "review", "published", "claimed" and "merged". */
export type SandboxStatus = "draft" | "review" | "published" | "claimed" | "merged";

const STATUSES: readonly SandboxStatus[] = ["draft", "review", "published", "claimed", "merged"];

/** Old spellings, keyed by their cleaned form, read as the status they stand for. */
const OLD_SPELLINGS: ReadonlyMap<string, SandboxStatus> = new Map([
  ["in review", "review"],
]);

function isStatus(value: string): value is SandboxStatus {
  return (STATUSES as readonly string[]).includes(value);
}

/** Cleans a stored value: trims ends, lowercases, and turns each run of spaces, "-" or "_" into one space. */
function clean(stored: string): string {
  return stored.trim().toLowerCase().replace(/[\s\-_]+/g, " ");
}

/**
 * Reads a stored value as a status. The value is cleaned first (ends trimmed,
 * lowercased, every run of spaces, "-" and "_" made one space), and known old
 * spellings are read as their status. A value that is no status reads as
 * `null`, never as the nearest one.
 */
export function readStatus(stored: string): SandboxStatus | null {
  const cleaned = clean(stored);
  if (isStatus(cleaned)) return cleaned;
  return OLD_SPELLINGS.get(cleaned) ?? null;
}

/**
 * Returns the value to store for a status; a status is written as itself.
 * Throws an error that names the value as given if it is anything other than
 * a status, including an old spelling.
 */
export function writeStatus(value: string): string {
  if (isStatus(value)) return value;
  throw new Error(`not a sandbox status: ${JSON.stringify(value)}`);
}

/** A stored row: an id and its stored status value. */
export interface StoredStatusRow {
  id: string;
  status: string;
}

/** A row read back: its id and its status, or `null` for no status. */
export interface ReadStatusRow {
  id: string;
  status: SandboxStatus | null;
}

/** The result of reading many rows together. */
export interface ReadStatusesResult {
  /** Each row with its status, or no status. */
  rows: ReadStatusRow[];
  /** Each distinct original value that read as no status, once, sorted, exactly as it was stored. */
  unreadable: string[];
}

/** Reads many rows together and reports what could not be read. */
export function readStatuses(rows: StoredStatusRow[]): ReadStatusesResult {
  const unreadable = new Set<string>();
  const out: ReadStatusRow[] = rows.map((row) => {
    const status = readStatus(row.status);
    if (status === null) unreadable.add(row.status);
    return { id: row.id, status };
  });
  return { rows: out, unreadable: [...unreadable].sort() };
}
