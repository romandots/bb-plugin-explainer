/** One content line of a file patch, numbered for the explaining agent. */
export interface DiffLine {
  /** 1-based position among the patch's content lines; the agent's address. */
  n: number;
  kind: "context" | "add" | "del";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

/** Where a rendered diff line is: the number its gutter shows and its side. */
export interface LineAnchor {
  side: "old" | "new";
  line: number;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Content lines of a unified patch for one file, in patch order. */
export function parsePatch(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const raw of patch.split("\n")) {
    const header = HUNK_HEADER.exec(raw);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) continue;
    const n = lines.length + 1;
    const text = raw.slice(1);
    if (raw.startsWith("+")) {
      lines.push({ n, kind: "add", oldLine: null, newLine: newLine++, text });
    } else if (raw.startsWith("-")) {
      lines.push({ n, kind: "del", oldLine: oldLine++, newLine: null, text });
    } else if (raw.startsWith(" ")) {
      lines.push({ n, kind: "context", oldLine: oldLine++, newLine: newLine++, text });
    }
  }
  return lines;
}

/** The patch as the agent reads it: every content line prefixed with its number. */
export function numberPatch(patch: string): string {
  const width = String(parsePatch(patch).length).length;
  const out: string[] = [];
  let n = 0;
  let inHunk = false;
  for (const raw of patch.split("\n")) {
    if (HUNK_HEADER.test(raw)) {
      inHunk = true;
      out.push(raw);
      continue;
    }
    if (!inHunk || raw.startsWith("\\") || !/^[ +-]/.test(raw)) continue;
    n += 1;
    out.push(`${String(n).padStart(width)} |${raw}`);
  }
  return out.join("\n");
}

/** The rendered line a numbered patch line maps to. */
export function anchorOf(line: DiffLine): LineAnchor {
  return line.kind === "del"
    ? { side: "old", line: line.oldLine as number }
    : { side: "new", line: line.newLine as number };
}
