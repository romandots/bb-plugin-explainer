import type { PluginRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

/** Why a changed file is listed without a diff and without notes. */
export const skipReasonSchema = z.enum(["binary", "too_large", "truncated", "no_lines"]);
export type SkipReason = z.infer<typeof skipReasonSchema>;

export const reviewFileSchema = z.object({
  /** The agent's address for the file: `F1`, `F2`, … */
  id: z.string(),
  path: z.string(),
  additions: z.number(),
  deletions: z.number(),
  skipped: skipReasonSchema.nullable(),
  /** Unified patch for this one file; null when skipped. */
  patch: z.string().nullable(),
});
export type ReviewFile = z.infer<typeof reviewFileSchema>;

export const MAX_COMMENT_LENGTH = 2000;
/** No file needs more blocks than this; bounds what one submission can store. */
export const MAX_BLOCKS_PER_FILE = 500;

/** One explanation: numbered patch lines `from..to` of one file. */
export const noteSchema = z.object({
  file: z.string(),
  from: z.number().int(),
  to: z.number().int(),
  comment: z.string(),
});
export type Note = z.infer<typeof noteSchema>;

export const diffTargetSchema = z.union([
  z.object({ type: z.literal("uncommitted") }),
  z.object({ type: z.literal("all"), mergeBaseBranch: z.string() }),
]);
export type DiffTarget = z.infer<typeof diffTargetSchema>;

export const reviewSchema = z.object({
  threadId: z.string(),
  environmentId: z.string(),
  status: z.enum(["generating", "ready", "failed"]),
  createdAt: z.number(),
  target: diffTargetSchema,
  fingerprint: z.string(),
  files: z.array(reviewFileSchema),
  notes: z.array(noteSchema),
  forkThreadId: z.string().nullable(),
  error: z.string().nullable(),
  warning: z.string().nullable(),
});
export type Review = z.infer<typeof reviewSchema>;

const target = z.object({ threadId: z.string().min(1) });
type Target = z.infer<typeof target>;

export const reviewTag = (threadId: string) => `review:${threadId}`;
const tags = ({ threadId }: Target) => [reviewTag(threadId)];

export const rpcContract = {
  /** The stored review of a thread, or null. */
  review_get: { input: target, output: z.object({ review: reviewSchema.nullable() }), tags },
  /** The stored review, generating one when the thread has none. */
  review_open: { input: target, output: z.object({ review: reviewSchema }), tags },
  /** Replaces the stored review with a new generation. */
  review_regenerate: { input: target, output: z.object({ review: reviewSchema }), tags },
  /** Whether the code still matches the stored review's snapshot. */
  review_fresh: { input: target, output: z.object({ fresh: z.boolean() }), tags },
} satisfies PluginRpcContract;
