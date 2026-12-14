// Explainer frontend: the Review button in a thread's header and the Review
// tab in its side panel. See SPEC.md.
import { useEffect, useMemo, useRef } from "react";
import {
  definePluginApp,
  experimental_useRpcKeyedQuery,
  experimental_useRpcMutation,
  experimental_useRpcQuery,
} from "@get-bb/plugin-sdk/app";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { AnnotatedDiff, type PlacedNote } from "./components/annotated-diff";
import { QuoteSelection } from "./components/quote-selection";
import { rpcContract, type Note, type Review, type ReviewFile, type SkipReason } from "./lib/contract";
import { anchorOf, parsePatch } from "./lib/diff";

const TAB = { id: "review", context: { kind: "thread" }, availability: "action" } as const;

/** The part of the Git plugin's contract the Review button reads. */
const git = defineRpcContract({
  status: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(
      z.string(),
      z.object({
        outcome: z.string(),
        workspace: z
          .object({
            workingTree: z.object({ fileCount: z.number() }),
            mergeBase: z.object({ insertions: z.number(), deletions: z.number() }).nullable(),
          })
          .optional(),
      }),
    ),
  },
  otherRepoChanges: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(z.string(), z.object({ repos: z.array(z.unknown()).nullable() })),
  },
});

/** Ids of the environments that hold code changes, in the folder or in repositories inside it. */
function useChangedEnvironments(environmentIds: readonly string[]): ReadonlySet<string> {
  // Callers pass a new array on every render; the joined ids keep the keys stable.
  const joined = [...new Set(environmentIds)].sort().join("\n");
  const keys = useMemo(() => (joined === "" ? [] : joined.split("\n")), [joined]);
  const enabled = keys.length > 0;
  const status = experimental_useRpcKeyedQuery({
    pluginId: "bb--git",
    contract: git,
    method: "status",
    keys,
    enabled,
  });
  const nested = experimental_useRpcKeyedQuery({
    pluginId: "bb--git",
    contract: git,
    method: "otherRepoChanges",
    keys,
    enabled,
  });
  return useMemo(() => {
    const changed = new Set<string>();
    for (const id of keys) {
      const workspace = status.data?.[id]?.workspace;
      const base = workspace?.mergeBase;
      if (
        (workspace && workspace.workingTree.fileCount > 0) ||
        (base && base.insertions + base.deletions > 0) ||
        (nested.data?.[id]?.repos?.length ?? 0) > 0
      ) {
        changed.add(id);
      }
    }
    return changed;
  }, [keys, status.data, nested.data]);
}

const SKIP_TEXT: Record<SkipReason, string> = {
  binary: "Бинарный файл: дифф не показывается.",
  no_lines: "Строки не менялись: переименование или смена прав.",
  too_large: "Файл слишком большой: дифф не показывается.",
  truncated: "Патч обрезан: дифф не показывается.",
};

function FileSection({ file, notes }: { file: ReviewFile; notes: Note[] }) {
  const placed = useMemo<PlacedNote[]>(() => {
    if (file.patch === null) return [];
    const lines = parsePatch(file.patch);
    return notes
      .filter((note) => lines[note.from - 1] && lines[note.to - 1])
      .sort((a, b) => a.from - b.from)
      .map((note) => ({
        key: `${note.from}-${note.to}`,
        start: anchorOf(lines[note.from - 1]),
        end: anchorOf(lines[note.to - 1]),
        comment: note.comment,
      }));
  }, [file.patch, notes]);

  return (
    <details open className="mb-4 overflow-hidden rounded-lg border border-border">
      <summary className="flex cursor-pointer items-center gap-3 bg-muted/40 px-3 py-2 font-mono text-xs">
        <span className="min-w-0 flex-1 truncate">{file.path}</span>
        <span className="text-green-700 dark:text-green-400">+{file.additions}</span>
        <span className="text-red-700 dark:text-red-400">−{file.deletions}</span>
      </summary>
      {file.patch === null ? (
        <p className="px-3 py-2 text-sm text-muted-foreground">
          {file.skipped ? SKIP_TEXT[file.skipped] : null}
        </p>
      ) : (
        <AnnotatedDiff path={file.path} patch={file.patch} notes={placed} />
      )}
    </details>
  );
}

function statusText(review: Review): string {
  if (review.status === "failed") return review.error ?? "Не удалось сгенерировать пояснения.";
  const total = review.files.filter((file) => file.skipped === null).length;
  const explained = new Set(review.notes.map((note) => note.file)).size;
  if (review.status === "generating") return `Агент пишет пояснения: ${explained} из ${total} файлов…`;
  return explained < total
    ? `Пояснения готовы: ${explained} из ${total} файлов.`
    : "Пояснения готовы.";
}

function Banner({ children }: { children: string }) {
  return (
    <p className="mb-3 rounded-md border border-border bg-muted/60 px-3 py-2 text-sm">{children}</p>
  );
}

const EMPTY_NOTES: Note[] = [];

function ReviewTab({ threadId }: { threadId: string }) {
  const root = useRef<HTMLDivElement>(null);
  const stored = experimental_useRpcQuery({
    contract: rpcContract,
    method: "review_get",
    input: { threadId },
  });
  const open = experimental_useRpcMutation({ contract: rpcContract, method: "review_open" });
  const regenerate = experimental_useRpcMutation({
    contract: rpcContract,
    method: "review_regenerate",
  });
  const review = stored.data?.review ?? null;
  const fresh = experimental_useRpcQuery({
    contract: rpcContract,
    method: "review_fresh",
    input: { threadId },
    enabled: review?.status === "ready",
  });

  // Opening the tab is the request to explain: the server returns the stored
  // review or starts a generation, once per thread whoever asks.
  const openReview = open.mutate;
  useEffect(() => {
    openReview({ threadId }).catch(() => {});
  }, [openReview, threadId]);

  // An error from opening matters only while there is no review to show.
  const failure = regenerate.error ?? (review ? null : (open.error ?? stored.error));
  const busy = open.isPending || regenerate.isPending || review?.status === "generating";
  const notesByFile = useMemo(() => {
    const grouped = new Map<string, Note[]>();
    for (const note of review?.notes ?? []) {
      grouped.set(note.file, [...(grouped.get(note.file) ?? []), note]);
    }
    return grouped;
  }, [review?.notes]);

  return (
    <div ref={root} className="h-full overflow-y-auto p-3">
      <QuoteSelection scope={root} />
      <div className="mb-3 flex items-center gap-3 text-sm">
        <span className="min-w-0 flex-1">
          {review ? statusText(review) : failure ? failure.message : "Собираю дифф…"}
        </span>
        <button
          type="button"
          className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
          disabled={busy}
          onClick={() => {
            regenerate.mutate({ threadId }).catch(() => {});
          }}
        >
          Перегенерировать
        </button>
      </div>
      {review && failure ? <Banner>{failure.message}</Banner> : null}
      {review?.warning ? <Banner>{review.warning}</Banner> : null}
      {review?.status === "ready" && fresh.data?.fresh === false ? (
        <Banner>Код изменился после генерации: пояснения относятся к прежнему диффу.</Banner>
      ) : null}
      {review?.files.map((file) => (
        <FileSection key={file.id} file={file} notes={notesByFile.get(file.id) ?? EMPTY_NOTES} />
      ))}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: TAB.id,
    title: "Review",
    icon: "FileDiff",
    component: ReviewTab,
    layout: "flush",
  });

  app.slots.experimental_threadAction({
    id: "review",
    title: "Review",
    icon: "FileDiff",
    group: "review",
    placement: "header",
    useData: ({ experimental_threads }) =>
      useChangedEnvironments(
        experimental_threads.flatMap((thread) => (thread.environment ? [thread.environment.id] : [])),
      ),
    item: ({ thread, data, panel }) => 
      thread.status === "idle" && thread.environment && data.has(thread.environment.id)
        ? {
            label: "Review",
            icon: "FileDiff",
            detail: "Дифф треда с пояснениями агента",
            run: () => {
              panel.openTab({ tab: TAB });
            },
          }
        : null,
  });
});
