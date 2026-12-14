// Explainer backend: snapshots a thread's diff, has a hidden fork of that
// thread explain it file by file, and stores the result. See SPEC.md.
import { cliCommand, defineCli, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  MAX_BLOCKS_PER_FILE,
  MAX_COMMENT_LENGTH,
  reviewSchema,
  reviewTag,
  rpcContract,
  type DiffTarget,
  type Review,
  type ReviewFile,
} from "./lib/contract";
import { numberPatch, parsePatch } from "./lib/diff";
import { buildPrompt, checkBlocks, fingerprint } from "./lib/review";

const GIT = "bb--git";
/** The Git plugin's cap on keys per `patches` call. */
const PATCH_BATCH = 50;

const blocksSchema = z
  .array(z.object({ from: z.number().int(), to: z.number().int(), comment: z.string().max(MAX_COMMENT_LENGTH) }))
  .min(1)
  .max(MAX_BLOCKS_PER_FILE);

const unavailable = z.object({ outcome: z.enum(["not_applicable", "unavailable", "failed"]) }).loose();
const workspaceStatusOutput = z.union([
  z.object({
    outcome: z.literal("available"),
    workspace: z.object({
      branch: z.object({ defaultBranch: z.string() }),
      mergeBase: z.object({ mergeBaseBranch: z.string() }).nullable(),
    }),
  }),
  unavailable,
]);
const patchSchema = z.object({ path: z.string(), patch: z.string(), truncated: z.boolean() });
const filesOutput = z.union([
  z.object({
    outcome: z.literal("available"),
    truncated: z.boolean(),
    files: z.array(
      z.object({
        path: z.string(),
        additions: z.number(),
        deletions: z.number(),
        binary: z.boolean(),
        loadMode: z.enum(["auto", "on_demand", "too_large"]),
        revision: z.string(),
      }),
    ),
    initialPatches: z.array(patchSchema),
  }),
  unavailable,
]);
const patchesOutput = z.record(
  z.string(),
  z.union([z.object({ outcome: z.literal("available"), patch: patchSchema }), unavailable]),
);

type GitInput = Parameters<BbPluginApi["sdk"]["plugins"]["callRpc"]>[0]["input"];

/** Why the Git plugin could not read, in its own words when it gave any. */
function gitFailure(result: z.infer<typeof unavailable>): Error {
  const failure = result.failure as { message?: unknown } | undefined;
  const message = typeof failure?.message === "string" ? failure.message : result.message;
  return new Error(typeof message === "string" ? message : `Git: ${result.outcome}`);
}

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    "CREATE TABLE reviews (thread_id TEXT PRIMARY KEY, fork_thread_id TEXT, data TEXT NOT NULL)",
    "CREATE INDEX reviews_fork ON reviews (fork_thread_id)",
  ]);
  const selectByThread = db.prepare("SELECT data FROM reviews WHERE thread_id = ?");
  const selectByFork = db.prepare("SELECT data FROM reviews WHERE fork_thread_id = ?");
  const upsert = db.prepare(
    "INSERT INTO reviews (thread_id, fork_thread_id, data) VALUES (?, ?, ?) " +
      "ON CONFLICT (thread_id) DO UPDATE SET fork_thread_id = excluded.fork_thread_id, data = excluded.data",
  );
  const remove = db.prepare("DELETE FROM reviews WHERE thread_id = ?");

  /** A row this version cannot read counts as no review. */
  function parse(row: unknown): Review | null {
    if (!row) return null;
    const parsed = reviewSchema.safeParse(JSON.parse((row as { data: string }).data));
    return parsed.success ? parsed.data : null;
  }
  const byThread = (threadId: string) => parse(selectByThread.get(threadId));
  const byFork = (forkThreadId: string) => parse(selectByFork.get(forkThreadId));
  function save(review: Review) {
    upsert.run(review.threadId, review.forkThreadId, JSON.stringify(review));
    bb.rpc.experimental_invalidate([reviewTag(review.threadId)]);
  }

  function git<Output>(method: string, input: GitInput, outputSchema: z.ZodType<Output>) {
    return bb.sdk.plugins.callRpc({ pluginId: GIT, method, input, outputSchema });
  }

  /** Everything the thread changed against its base; uncommitted only where the folder itself is not a repository. */
  async function resolveTarget(environmentId: string): Promise<DiffTarget> {
    const status = await git("workspaceStatus", { environmentId }, workspaceStatusOutput);
    if (status.outcome === "available") {
      const { branch, mergeBase } = status.workspace;
      return { type: "all", mergeBaseBranch: mergeBase?.mergeBaseBranch ?? branch.defaultBranch };
    }
    if (status.outcome === "not_applicable") return { type: "uncommitted" };
    throw gitFailure(status);
  }

  async function readFiles(environmentId: string, target: DiffTarget) {
    const result = await git("files", { environmentId, target, ignoreWhitespace: false }, filesOutput);
    if (result.outcome !== "available") throw gitFailure(result);
    return result;
  }

  async function snapshot(environmentId: string, target: DiffTarget) {
    const listing = await readFiles(environmentId, target);
    const patches = new Map(listing.initialPatches.map((patch) => [patch.path, patch]));
    const keyOf = (file: { path: string; revision: string }) =>
      JSON.stringify([environmentId, target, false, file.path, file.revision]);
    const missing = listing.files.filter(
      (file) => !file.binary && file.loadMode !== "too_large" && !patches.has(file.path),
    );
    for (let start = 0; start < missing.length; start += PATCH_BATCH) {
      const batch = missing.slice(start, start + PATCH_BATCH);
      const loaded = await git("patches", { keys: batch.map(keyOf) }, patchesOutput);
      for (const file of batch) {
        const entry = loaded[keyOf(file)];
        if (!entry || entry.outcome !== "available") {
          throw entry ? gitFailure(entry) : new Error(`Git returned no patch for ${file.path}`);
        }
        patches.set(file.path, entry.patch);
      }
    }
    const files: ReviewFile[] = listing.files.map((file, index) => {
      const patch = patches.get(file.path);
      const skipped = file.binary
        ? "binary"
        : file.loadMode === "too_large"
          ? "too_large"
          : patch?.truncated
            ? "truncated"
            : // A rename or a mode change: a patch without a single line.
              patch && parsePatch(patch.patch).length === 0
              ? "no_lines"
              : null;
      return {
        id: `F${index + 1}`,
        path: file.path,
        additions: file.additions,
        deletions: file.deletions,
        skipped,
        patch: skipped === null && patch ? patch.patch : null,
      };
    });
    return {
      files,
      fingerprint: fingerprint(listing.files),
      warning: listing.truncated ? "Список файлов обрезан: изменений больше, чем отдаёт Git." : null,
    };
  }

  function archiveFork(forkThreadId: string) {
    return bb.sdk.threads.archive({ threadId: forkThreadId }).catch((cause: unknown) => {
      bb.log.warn(`could not archive fork ${forkThreadId}: ${String(cause)}`);
    });
  }

  async function generate(threadId: string): Promise<Review> {
    if (byFork(threadId)) throw new Error("Это служебный тред Explainer.");
    const thread = await bb.sdk.threads.get({ threadId });
    if (thread.status !== "idle") throw new Error("Тред ещё работает: дождитесь конца хода.");
    if (!thread.environmentId) throw new Error("У треда нет окружения с кодом.");
    const environmentId = thread.environmentId;
    const target = await resolveTarget(environmentId);
    const snap = await snapshot(environmentId, target);
    if (!snap.files.some((file) => file.skipped === null)) {
      throw new Error("В треде нет изменений, которые можно объяснить.");
    }
    const review: Review = {
      threadId,
      environmentId,
      status: "generating",
      createdAt: Date.now(),
      target,
      fingerprint: snap.fingerprint,
      files: snap.files,
      notes: [],
      forkThreadId: null,
      error: null,
      warning: snap.warning,
    };
    save(review);
    try {
      const fork = await bb.sdk.threads.fork({
        sourceThreadId: threadId,
        environment: { type: "reuse", environmentId },
        visibility: "hidden",
        title: "Explainer",
        input: [{ type: "text", text: buildPrompt(snap.files), mentions: [] }],
      });
      if (!byThread(threadId)) {
        // The thread was deleted while it was being forked.
        archiveFork(fork.id);
        throw new Error("Тред удалён.");
      }
      // Stored before the next await: the fork's events are held until fork() returns.
      review.forkThreadId = fork.id;
    } catch (cause) {
      if (!byThread(threadId)) throw cause;
      review.status = "failed";
      review.error = cause instanceof Error ? cause.message : String(cause);
    }
    save(review);
    return review;
  }

  // One generation per thread at a time, whoever asks.
  const generating = new Map<string, Promise<Review>>();
  function generateOnce(threadId: string): Promise<Review> {
    let pending = generating.get(threadId);
    if (!pending) {
      pending = generate(threadId).finally(() => generating.delete(threadId));
      generating.set(threadId, pending);
    }
    return pending;
  }

  async function finish(forkThreadId: string, failure: string | null) {
    const review = byFork(forkThreadId);
    if (!review || review.status !== "generating") return;
    if (failure !== null) {
      review.status = "failed";
      review.error = failure;
    } else if (review.notes.length === 0) {
      review.status = "failed";
      review.error = "Агент не сдал ни одного пояснения.";
    } else {
      review.status = "ready";
    }
    save(review);
    // The fork cannot be made read-only, so check that it left the code alone.
    try {
      const listing = await readFiles(review.environmentId, review.target);
      const current = byThread(review.threadId);
      if (current?.forkThreadId === forkThreadId && fingerprint(listing.files) !== review.fingerprint) {
        save({ ...current, warning: "Рабочее дерево изменилось во время генерации." });
      }
    } catch (cause) {
      bb.log.warn(`fingerprint check failed for ${review.threadId}: ${String(cause)}`);
    }
    await archiveFork(forkThreadId);
  }

  // A generation does not survive a restart: its fork's events were missed.
  const interrupted = db.prepare("SELECT data FROM reviews").all().map(parse);
  for (const review of interrupted) {
    if (review?.status !== "generating") continue;
    save({ ...review, status: "failed", error: "Генерация прервана перезапуском плагина." });
    if (review.forkThreadId) void archiveFork(review.forkThreadId);
  }

  bb.events.on("thread.idle", ({ thread }) => finish(thread.id, null));
  bb.events.on("thread.failed", ({ thread, error }) =>
    finish(thread.id, error ?? "Форк завершился с ошибкой."),
  );
  // A fork removed by hand never reports idle. finish() ignores the archive it does itself.
  const FORK_REMOVED = "Форк удалён до завершения.";
  bb.events.on("thread.archived", ({ thread }) => finish(thread.id, FORK_REMOVED));
  bb.events.on("thread.deleted", async ({ thread }) => {
    await finish(thread.id, FORK_REMOVED);
    const review = byThread(thread.id);
    if (!review) return;
    remove.run(thread.id);
    if (review.status === "generating" && review.forkThreadId) await archiveFork(review.forkThreadId);
  });

  /** The generating review whose fork is the calling thread, with the named file. */
  function forkFile(threadId: string | undefined, fileId: string): { review: Review; file: ReviewFile } {
    const review = threadId ? byFork(threadId) : null;
    if (!review || review.status !== "generating") {
      throw new PluginCliError("This command works only in the Explainer fork while it is generating.");
    }
    const file = review.files.find((candidate) => candidate.id === fileId);
    if (!file) throw new PluginCliError(`Unknown file id ${fileId}.`);
    return { review, file };
  }

  const filePositional = [{ name: "file", description: "File id from the task, e.g. F1", required: true }] as const;

  // The fork talks to the plugin through the CLI, not agent tools: a forked
  // provider session can keep its source's tool set (Codex does).
  bb.cli.register(
    defineCli({
      name: "explainer",
      summary: "Read and explain a thread's diff (used by the Explainer fork)",
      commands: {
        read: cliCommand({
          summary: "Print one changed file's diff with numbered lines",
          positionals: filePositional,
          run({ positionals }, { threadId }) {
            const { file } = forkFile(threadId, positionals.file);
            if (file.patch === null) throw new PluginCliError(`${file.id} has no diff to explain.`);
            return { exitCode: 0, stdout: `${file.path}\n${numberPatch(file.patch)}\n` };
          },
        }),
        submit: cliCommand({
          summary: "Store the explanation blocks of one changed file",
          positionals: filePositional,
          options: {
            blocks: {
              type: "string",
              required: true,
              stdin: true,
              placeholder: "json",
              description: 'JSON array of {"from": n, "to": n, "comment": "..."}; pass it on stdin with --blocks-stdin',
            },
          },
          run({ positionals, options }, { threadId }) {
            const { review, file } = forkFile(threadId, positionals.file);
            let json: unknown;
            try {
              json = JSON.parse(options.blocks);
            } catch {
              throw new PluginCliError("--blocks is not valid JSON.");
            }
            const blocks = blocksSchema.safeParse(json);
            if (!blocks.success) {
              throw new PluginCliError(`--blocks: ${blocks.error.issues[0]?.message ?? "invalid"}`, {
                hint: 'Expected a JSON array of {"from": n, "to": n, "comment": "..."}.',
              });
            }
            const checked = checkBlocks(file, blocks.data);
            if ("error" in checked) throw new PluginCliError(checked.error);
            // A repeated submission of a file replaces its earlier blocks.
            review.notes = [...review.notes.filter((note) => note.file !== file.id), ...checked.notes];
            save(review);
            return { exitCode: 0, stdout: `Saved ${checked.notes.length} block(s) for ${file.id}.\n` };
          },
        }),
      },
    }),
  );

  bb.rpc.register(rpcContract, {
    async review_get({ threadId }) {
      return { review: byThread(threadId) };
    },
    async review_open({ threadId }) {
      return { review: byThread(threadId) ?? (await generateOnce(threadId)) };
    },
    async review_regenerate({ threadId }) {
      const current = byThread(threadId);
      if (current?.status === "generating") return { review: current };
      return { review: await generateOnce(threadId) };
    },
    async review_fresh({ threadId }) {
      const review = byThread(threadId);
      if (!review) return { fresh: true };
      const listing = await readFiles(review.environmentId, review.target);
      return { fresh: fingerprint(listing.files) === review.fingerprint };
    },
  });
}
