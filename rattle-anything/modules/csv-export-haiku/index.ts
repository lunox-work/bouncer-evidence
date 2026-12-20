/** The status a requisition can have: "open", "on_hold", "filled" or "cancelled". */
export type RequisitionStatus = "open" | "on_hold" | "filled" | "cancelled";

/**
 * A requisition, with an id, a title, a status, a number of openings, a
 * number filled and a creation time. Fields are typed loosely enough to
 * carry the bad data the CSV builder must refuse.
 */
export interface Requisition {
  /** The requisition's id. */
  id: string;
  /** The title; a missing title (absent or null) is an empty field. */
  title?: string | null;
  /** Expected to be one of `RequisitionStatus`; any other value is an unknown status. */
  status: string;
  /** The number of openings; must be a whole number of at least 0. */
  openings: number;
  /** The number filled; must be a whole number of at least 0, not greater than openings. */
  filled: number;
  /** The creation time; an invalid Date is an invalid creation time. */
  createdAt: Date;
}

const STATUSES: ReadonlySet<string> = new Set<RequisitionStatus>([
  "open",
  "on_hold",
  "filled",
  "cancelled",
]);

const HEADER = "Requisition ID,Title,Status,Openings,Filled,Created";
const BYTE_ORDER_MARK = "\uFEFF";
const ROW_END = "\r\n";

/** Quotes a CSV field when it holds a comma, a double quote, or a line break (RFC 4180). */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Throws an Error naming the requisition's id when any field is bad. */
function checkRequisition(requisition: Requisition): void {
  const { id } = requisition;
  if (!STATUSES.has(requisition.status)) {
    throw new Error(`Requisition ${id} has an unknown status: ${String(requisition.status)}`);
  }
  if (!Number.isInteger(requisition.openings) || requisition.openings < 0) {
    throw new Error(`Requisition ${id} has invalid openings: ${String(requisition.openings)}`);
  }
  if (!Number.isInteger(requisition.filled) || requisition.filled < 0) {
    throw new Error(`Requisition ${id} has invalid filled: ${String(requisition.filled)}`);
  }
  if (requisition.filled > requisition.openings) {
    throw new Error(
      `Requisition ${id} has filled (${requisition.filled}) greater than openings (${requisition.openings})`,
    );
  }
  const created = requisition.createdAt;
  if (!(created instanceof Date) || Number.isNaN(created.getTime())) {
    throw new Error(`Requisition ${id} has an invalid creation time`);
  }
}

/** Orders by creation time, then by id (code-unit order, so it does not depend on locale). */
function byCreationThenId(a: Requisition, b: Requisition): number {
  const diff = a.createdAt.getTime() - b.createdAt.getTime();
  if (diff !== 0) return diff;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Builds the requisitions CSV: a UTF-8 byte order mark, the header row
 * "Requisition ID,Title,Status,Openings,Filled,Created", then one row per
 * requisition in order of creation time, then id, every row ending with "\r\n".
 *
 * Throws an Error naming the requisition's id when a requisition has an
 * unknown status, openings or filled that is not a whole number of at least
 * 0, filled greater than openings, or an invalid creation time.
 */
export function buildRequisitionsCsv(requisitions: readonly Requisition[]): string {
  for (const requisition of requisitions) {
    checkRequisition(requisition);
  }
  const ordered = [...requisitions].sort(byCreationThenId);
  const rows = ordered.map((requisition) =>
    [
      csvField(requisition.id),
      csvField(requisition.title ?? ""),
      csvField(requisition.status),
      String(requisition.openings),
      String(requisition.filled),
      requisition.createdAt.toISOString(),
    ].join(",") + ROW_END,
  );
  return BYTE_ORDER_MARK + HEADER + ROW_END + rows.join("");
}
