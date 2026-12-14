/** A point in the Review tab: the file whose diff it is in, and the diff line under it. */
export interface Spot {
  file: string | null;
  line: { number: number; side: "old" | "new" } | null;
}

/**
 * The reference that precedes a quoted selection of one file's diff. Old and
 * new line numbers are different scales, so a range is given only when both
 * ends are on the same side; removed lines are marked as such.
 */
export function codeReference(start: Spot, end: Spot): string | null {
  if (start.file === null || start.file !== end.file) return null;
  if (start.line === null || end.line === null) return null;
  if (start.line.side !== end.line.side) return start.file;
  const from = Math.min(start.line.number, end.line.number);
  const to = Math.max(start.line.number, end.line.number);
  const range = from === to ? `${from}` : `${from}-${to}`;
  return `${start.file}:${range}${start.line.side === "old" ? " (до правки)" : ""}`;
}
