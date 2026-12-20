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
  const statuses = ["open", "on_hold", "filled", "cancelled"];
  const whole = (n: unknown): n is number =>
    typeof n === "number" && Number.isInteger(n) && n >= 0;
  for (const r of requisitions) {
    const id = String(r.id);
    if (!statuses.includes(r.status)) throw new Error(`Requisition ${id}: unknown status`);
    if (!whole(r.openings)) throw new Error(`Requisition ${id}: invalid openings`);
    if (!whole(r.filled)) throw new Error(`Requisition ${id}: invalid filled`);
    if (r.filled > r.openings) throw new Error(`Requisition ${id}: filled exceeds openings`);
    if (!(r.createdAt instanceof Date) || Number.isNaN(r.createdAt.getTime())) {
      throw new Error(`Requisition ${id}: invalid creation time`);
    }
  }
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const sorted = [...requisitions].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || cmp(a.id, b.id),
  );
  // Text fields: neutralise spreadsheet formulas, then quote per RFC 4180.
  const text = (v: string | null | undefined): string => {
    let t = v ?? "";
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
    return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  const lines = ["Requisition ID,Title,Status,Openings,Filled,Created"];
  for (const r of sorted) {
    lines.push(
      [text(r.id), text(r.title), r.status, r.openings, r.filled, r.createdAt.toISOString()].join(","),
    );
  }
  return "\uFEFF" + lines.map((l) => l + "\r\n").join("");
}
