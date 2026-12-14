import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import type { Review } from "./lib/contract";
import plugin from "./server";

const PATCH = "@@ -1,3 +1,4 @@\n keep\n-old\n+new\n+more\n tail\n";

interface GitState {
  status: unknown;
  revision: string;
  files: { path: string; binary?: boolean; loadMode?: string; patch?: string }[];
  /** Runs inside threads.fork, before it returns. */
  onFork?: () => Promise<void> | void;
  threadStatus?: "idle" | "active";
}

async function setup(overrides: Partial<GitState> = {}) {
  const gitState: GitState = {
    status: {
      outcome: "available",
      workspace: { branch: { defaultBranch: "main" }, mergeBase: { mergeBaseBranch: "develop" } },
    },
    revision: "r1",
    files: [{ path: "src/a.php" }, { path: "logo.png", binary: true }],
    ...overrides,
  };
  const forks: Record<string, unknown>[] = [];
  const archived: string[] = [];
  const gitCalls: { method: string; input: Record<string, unknown> }[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "explainer",
    sdk: {
      threads: {
        get: async ({ threadId }: { threadId: string }) =>
          makeThreadResponse({
            id: threadId,
            environmentId: threadId === "no-env" ? null : "env1",
            status: gitState.threadStatus ?? "idle",
          }),
        fork: async (args: Record<string, unknown>) => {
          forks.push(args);
          await gitState.onFork?.();
          return makeThreadResponse({ id: `fork${forks.length}` });
        },
        archive: async ({ threadId }: { threadId: string }) => {
          archived.push(threadId);
          return makeThreadResponse({ id: threadId });
        },
      },
      plugins: {
        callRpc: async ({ method, input }: { method: string; input: Record<string, unknown> }) => {
          gitCalls.push({ method, input });
          if (method === "workspaceStatus") return gitState.status;
          if (method === "files") {
            return {
              outcome: "available",
              truncated: false,
              files: gitState.files.map((file) => ({
                path: file.path,
                additions: 2,
                deletions: 1,
                binary: file.binary ?? false,
                loadMode: file.loadMode ?? "auto",
                revision: gitState.revision,
              })),
              initialPatches: [],
            };
          }
          if (method === "patches") {
            return Object.fromEntries(
              (input.keys as string[]).map((key) => [
                key,
                {
                  outcome: "available",
                  patch: {
                    path: JSON.parse(key)[3],
                    patch: gitState.files.find((file) => file.path === JSON.parse(key)[3])?.patch ?? PATCH,
                    truncated: false,
                  },
                },
              ]),
            );
          }
          throw new Error(`unexpected git method ${method}`);
        },
      },
    },
  });
  await plugin(bb);
  const reload = () => harness.lifecycle.reload(plugin);
  const rpc = async (method: string, threadId = "t1") =>
    (await harness.callRpc(method, { threadId })) as { review: Review; fresh?: boolean };
  /** Runs the fork's CLI command for a former tool name. */
  const tool = (name: string, input: { file: string; blocks?: unknown }, threadId: string) =>
    harness.runCli(
      name === "explainer_read"
        ? ["read", input.file]
        : ["submit", input.file, "--blocks", typeof input.blocks === "string" ? input.blocks : JSON.stringify(input.blocks)],
      { threadId },
    );
  const text = (result: Awaited<ReturnType<typeof tool>>) => result.stdout + result.stderr;
  return { harness, gitState, forks, archived, gitCalls, rpc, tool, text, reload };
}

describe("review_open", () => {
  it("snapshots the diff against the merge base and forks the thread hidden in its environment", async () => {
    const { rpc, forks, gitCalls } = await setup();
    const { review } = await rpc("review_open");

    expect(review.status).toBe("generating");
    expect(review.target).toEqual({ type: "all", mergeBaseBranch: "develop" });
    expect(review.forkThreadId).toBe("fork1");
    expect(review.files).toEqual([
      { id: "F1", path: "src/a.php", additions: 2, deletions: 1, skipped: null, patch: PATCH },
      { id: "F2", path: "logo.png", additions: 2, deletions: 1, skipped: "binary", patch: null },
    ]);
    expect(forks).toHaveLength(1);
    expect(forks[0]).toMatchObject({
      sourceThreadId: "t1",
      visibility: "hidden",
      environment: { type: "reuse", environmentId: "env1" },
    });
    const prompt = (forks[0].input as { text: string }[])[0].text;
    expect(prompt).toContain('F1  "src/a.php"');
    expect(prompt).not.toContain("logo.png");
    // Only the explainable file's patch is loaded.
    const patchCall = gitCalls.find((call) => call.method === "patches");
    expect((patchCall?.input.keys as string[]).map((key) => JSON.parse(key)[3])).toEqual(["src/a.php"]);
  });

  it("returns the stored review without generating again", async () => {
    const { rpc, forks } = await setup();
    await rpc("review_open");
    await rpc("review_open");
    expect(forks).toHaveLength(1);
  });

  it("starts one generation for concurrent opens", async () => {
    const { rpc, forks } = await setup();
    await Promise.all([rpc("review_open"), rpc("review_open")]);
    expect(forks).toHaveLength(1);
  });

  it("reads uncommitted changes where the folder itself is not a repository", async () => {
    const { rpc } = await setup({
      status: { outcome: "not_applicable", reason: "non_git_environment", message: "no git" },
    });
    expect((await rpc("review_open")).review.target).toEqual({ type: "uncommitted" });
  });

  it("rejects a thread with nothing to explain and stores nothing", async () => {
    const { rpc, forks } = await setup({ files: [{ path: "logo.png", binary: true }] });
    await expect(rpc("review_open")).rejects.toThrow("нет изменений");
    expect(forks).toHaveLength(0);
    expect((await rpc("review_get")).review).toBeNull();
  });

  it("lists a file whose patch has no lines without explaining it", async () => {
    const { rpc, forks } = await setup({
      files: [{ path: "src/a.php" }, { path: "renamed.php", patch: "rename from old.php\nrename to renamed.php\n" }],
    });
    const { review } = await rpc("review_open");
    expect(review.files[1]).toMatchObject({ path: "renamed.php", skipped: "no_lines", patch: null });
    expect((forks[0].input as { text: string }[])[0].text).not.toContain("renamed.php");
  });

  it("rejects a thread that is still running", async () => {
    const { rpc, forks } = await setup({ threadStatus: "active" });
    await expect(rpc("review_open")).rejects.toThrow("ещё работает");
    expect(forks).toHaveLength(0);
  });

  it("rejects its own fork", async () => {
    const { rpc, forks } = await setup();
    await rpc("review_open");
    await expect(rpc("review_open", "fork1")).rejects.toThrow("служебный тред");
    expect(forks).toHaveLength(1);
  });

  it("stores a failed review when the fork cannot be created", async () => {
    const { rpc } = await setup({
      onFork: () => {
        throw new Error("provider is down");
      },
    });
    expect((await rpc("review_open")).review).toMatchObject({
      status: "failed",
      error: "provider is down",
      forkThreadId: null,
    });
  });

  it("rejects a thread without an environment", async () => {
    const { rpc } = await setup();
    await expect(rpc("review_open", "no-env")).rejects.toThrow("нет окружения");
  });
});

describe("fork commands", () => {
  it("serve only the review's own fork", async () => {
    const { rpc, tool, text } = await setup();
    await rpc("review_open");

    const foreign = await tool("explainer_read", { file: "F1" }, "t1");
    expect(text(foreign)).toContain("only in the Explainer fork");
    const foreignSubmit = await tool(
      "explainer_submit",
      { file: "F1", blocks: [{ from: 2, to: 4, comment: "x" }] },
      "other",
    );
    expect(text(foreignSubmit)).toContain("only in the Explainer fork");
    expect((await rpc("review_get")).review.notes).toEqual([]);
  });

  it("read a numbered diff and refuse files without one", async () => {
    const { rpc, tool, text } = await setup();
    await rpc("review_open");
    expect(text(await tool("explainer_read", { file: "F1" }, "fork1"))).toBe(
      "src/a.php\n@@ -1,3 +1,4 @@\n1 | keep\n2 |-old\n3 |+new\n4 |+more\n5 | tail\n",
    );
    expect(text(await tool("explainer_read", { file: "F2" }, "fork1"))).toContain("no diff");
    expect(text(await tool("explainer_read", { file: "F9" }, "fork1"))).toContain("Unknown file id");
  });

  it("store valid blocks, replace a file's earlier ones, and refuse invalid ranges", async () => {
    const { rpc, tool, text } = await setup();
    await rpc("review_open");
    await tool("explainer_submit", { file: "F1", blocks: [{ from: 2, to: 2, comment: "first" }] }, "fork1");
    await tool("explainer_submit", { file: "F1", blocks: [{ from: 2, to: 4, comment: "second" }] }, "fork1");
    expect((await rpc("review_get")).review.notes).toEqual([
      { file: "F1", from: 2, to: 4, comment: "second" },
    ]);

    const refused = await tool(
      "explainer_submit",
      { file: "F1", blocks: [{ from: 4, to: 9, comment: "x" }] },
      "fork1",
    );
    expect(text(refused)).toContain("outside F1");
    expect((await rpc("review_get")).review.notes).toHaveLength(1);
  });

  it("refuse blocks that are not a JSON array of blocks", async () => {
    const { rpc, tool, text } = await setup();
    await rpc("review_open");
    const broken = await tool("explainer_submit", { file: "F1", blocks: "[{" }, "fork1");
    expect(broken.exitCode).toBe(1);
    expect(text(broken)).toContain("not valid JSON");
    const shapeless = await tool("explainer_submit", { file: "F1", blocks: [{ from: 2 }] }, "fork1");
    expect(shapeless.exitCode).toBe(1);
    expect((await rpc("review_get")).review.notes).toEqual([]);
  });

  it("are not agent tools: a forked session may keep its source's tool set", async () => {
    const { harness } = await setup();
    const configuration = await harness.resolveAgentConfiguration(makePluginAgentConfigurationContext({}));
    expect(configuration.tools).toEqual([]);
  });
});

describe("fork completion", () => {
  async function generated(overrides: Partial<GitState> = {}) {
    const context = await setup(overrides);
    await context.rpc("review_open");
    return context;
  }
  const idle = (context: Awaited<ReturnType<typeof setup>>, id = "fork1") =>
    context.harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id }),
      lastAssistantText: "done",
    });

  it("marks the review ready and archives the fork", async () => {
    const context = await generated();
    await context.tool("explainer_submit", { file: "F1", blocks: [{ from: 2, to: 4, comment: "x" }] }, "fork1");
    await idle(context);
    const { review } = await context.rpc("review_get");
    expect(review.status).toBe("ready");
    expect(review.warning).toBeNull();
    expect(context.archived).toEqual(["fork1"]);
  });

  it("fails a review whose fork submitted nothing", async () => {
    const context = await generated();
    await idle(context);
    const { review } = await context.rpc("review_get");
    expect(review.status).toBe("failed");
    expect(review.error).toContain("ни одного пояснения");
  });

  it("fails a review whose fork failed", async () => {
    const context = await generated();
    await context.harness.emitThreadEvent("thread.failed", {
      thread: makeThreadResponse({ id: "fork1" }),
      error: "provider overloaded",
    });
    const { review } = await context.rpc("review_get");
    expect(review).toMatchObject({ status: "failed", error: "provider overloaded" });
  });

  it("warns when the working tree changed during generation", async () => {
    const context = await generated();
    await context.tool("explainer_submit", { file: "F1", blocks: [{ from: 2, to: 4, comment: "x" }] }, "fork1");
    context.gitState.revision = "r2";
    await idle(context);
    expect((await context.rpc("review_get")).review.warning).toContain("изменилось во время генерации");
  });

  it("ignores a second idle and the events of a replaced fork", async () => {
    const context = await generated();
    await idle(context);
    await context.rpc("review_regenerate");
    await context.tool("explainer_submit", { file: "F1", blocks: [{ from: 2, to: 4, comment: "x" }] }, "fork2");
    await idle(context, "fork1");
    expect((await context.rpc("review_get")).review).toMatchObject({ status: "generating", forkThreadId: "fork2" });
    expect(context.archived).toEqual(["fork1"]);
  });

  it("fails a review whose fork was archived or deleted before it finished", async () => {
    for (const event of ["thread.archived", "thread.deleted"] as const) {
      const context = await generated();
      await context.harness.emitThreadEvent(event, { thread: makeThreadResponse({ id: "fork1" }) });
      expect((await context.rpc("review_get")).review).toMatchObject({
        status: "failed",
        error: "Форк удалён до завершения.",
      });
    }
  });

  it("fails a generation interrupted by a plugin restart and archives its fork", async () => {
    const context = await generated();
    // The reloaded host replaces the harness; storage and sdk stubs carry over.
    const { harness } = await context.reload();
    const rpc = async (method: string) => (await harness.callRpc(method, { threadId: "t1" })) as { review: Review };
    expect((await rpc("review_get")).review).toMatchObject({
      status: "failed",
      error: "Генерация прервана перезапуском плагина.",
    });
    expect(context.archived).toEqual(["fork1"]);
    // The way out: regeneration is no longer blocked.
    expect((await rpc("review_regenerate")).review).toMatchObject({ status: "generating", forkThreadId: "fork2" });
  });

  it("ignores the idle of an unrelated thread", async () => {
    const context = await generated();
    await idle(context, "someone-else");
    expect((await context.rpc("review_get")).review.status).toBe("generating");
    expect(context.archived).toEqual([]);
  });
});

describe("staleness and regeneration", () => {
  it("reports a review stale once a file revision changes", async () => {
    const context = await setup();
    await context.rpc("review_open");
    expect((await context.rpc("review_fresh")).fresh).toBe(true);
    context.gitState.revision = "r2";
    expect((await context.rpc("review_fresh")).fresh).toBe(false);
  });

  it("regenerates a finished review with a new fork and keeps a running one", async () => {
    const context = await setup();
    await context.rpc("review_open");
    await context.rpc("review_regenerate");
    expect(context.forks).toHaveLength(1);

    await context.harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "fork1" }),
      lastAssistantText: null,
    });
    const { review } = await context.rpc("review_regenerate");
    expect(context.forks).toHaveLength(2);
    expect(review).toMatchObject({ status: "generating", forkThreadId: "fork2", notes: [] });
  });

  it("drops the review and archives a running fork when its thread is deleted", async () => {
    const context = await setup();
    await context.rpc("review_open");
    await context.harness.emitThreadEvent("thread.deleted", { thread: makeThreadResponse({ id: "t1" }) });
    expect((await context.rpc("review_get")).review).toBeNull();
    expect(context.archived).toEqual(["fork1"]);
  });

  it("stores nothing and archives the fork when the thread is deleted while it is being forked", async () => {
    const context = await setup();
    context.gitState.onFork = () =>
      context.harness.emitThreadEvent("thread.deleted", { thread: makeThreadResponse({ id: "t1" }) }).then(() => {});
    await expect(context.rpc("review_open")).rejects.toThrow("Тред удалён");
    expect((await context.rpc("review_get")).review).toBeNull();
    expect(context.archived).toEqual(["fork1"]);
  });
});
