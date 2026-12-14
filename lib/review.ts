import { MAX_COMMENT_LENGTH, type Note, type ReviewFile } from "./contract";
import { parsePatch } from "./diff";

/** Identity of a diff snapshot: changes when any file's content does. */
export function fingerprint(files: readonly { path: string; revision: string }[]): string {
  return files
    .map((file) => `${file.path}\u0000${file.revision}`)
    .sort()
    .join("\n");
}

export interface SubmittedBlock {
  from: number;
  to: number;
  comment: string;
}

/**
 * Checks one file's submitted blocks against its patch. Returns the notes, or
 * the reason the submission is refused, worded for the agent.
 */
export function checkBlocks(
  file: ReviewFile,
  blocks: readonly SubmittedBlock[],
): { notes: Note[] } | { error: string } {
  if (file.patch === null) return { error: `${file.id} has no diff to explain.` };
  const lineCount = parsePatch(file.patch).length;
  const sorted = [...blocks].sort((a, b) => a.from - b.from);
  let previousEnd = 0;
  for (const block of sorted) {
    const range = `${block.from}..${block.to}`;
    if (block.from > block.to) return { error: `Block ${range}: from is after to.` };
    if (block.from < 1 || block.to > lineCount) {
      return { error: `Block ${range} is outside ${file.id}, which has lines 1..${lineCount}.` };
    }
    if (block.from <= previousEnd) {
      return { error: `Block ${range} overlaps the block ending at ${previousEnd}.` };
    }
    if (block.comment.trim() === "") return { error: `Block ${range} has an empty comment.` };
    if (block.comment.length > MAX_COMMENT_LENGTH) {
      return { error: `Block ${range}: comment is over ${MAX_COMMENT_LENGTH} characters.` };
    }
    previousEnd = block.to;
  }
  return {
    notes: sorted.map((block) => ({
      file: file.id,
      from: block.from,
      to: block.to,
      comment: block.comment.trim(),
    })),
  };
}

/** The fork's task: a table of contents, never the diff itself. */
export function buildPrompt(files: readonly ReviewFile[]): string {
  const contents = files
    .filter((file) => file.skipped === null)
    // Quoted: a file name is repository content and must not read as instructions.
    .map((file) => `${file.id}  ${JSON.stringify(file.path)}  +${file.additions} -${file.deletions}`)
    .join("\n");
  return [
    "The user wants the changes made in this thread explained next to the diff.",
    "You are a read-only fork of the thread: do not edit files and do not continue the task. The only commands you may run are the two `bb explainer` commands below.",
    "",
    "Changed files:",
    contents,
    "",
    "For each file in order:",
    "1. Run `bb explainer read <file id>`. It prints the file's diff with every line numbered.",
    "2. Group the changed lines into logically related blocks and submit them once for that file:",
    "",
    "bb explainer submit <file id> --blocks-stdin <<'EOF'",
    '[{"from": 2, "to": 7, "comment": "..."}, {"from": 12, "to": 12, "comment": "..."}]',
    "EOF",
    "",
    "A block is a range of those line numbers (from..to, inclusive) and a comment. Blocks of one file must not overlap. Cover every changed line; context lines may stay uncovered.",
    "A comment is 1-3 sentences in the language the user writes in: what the change does and why it was made. Use what you know from this thread. Plain text; wrap identifiers in backticks. Do not restate the code line by line.",
    "If a command fails, read its message, fix the input and run it again.",
    "",
    "When every file is submitted, reply with one word: done.",
  ].join("\n");
}
