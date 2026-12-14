import { useLayoutEffect, useRef, useState } from "react";
import { experimental_Diff as Diff } from "@get-bb/plugin-sdk/app";
import type { LineAnchor } from "../lib/diff";

/** A note and the rendered diff lines it explains. */
export interface PlacedNote {
  key: string;
  start: LineAnchor;
  end: LineAnchor;
  comment: string;
}

interface Position {
  /** Top and height of the explained lines, for the range bar. */
  top: number;
  height: number;
  /** Top of the note itself: `top`, or lower when the previous note is in the way. */
  noteTop: number;
}

const NOTE_GAP = 8;

/**
 * The line's element inside the host Diff. The host draws into an open shadow
 * root and marks each line with `data-line` (the number its gutter shows) and
 * `data-line-type`; that markup is not an SDK contract, see SPEC.md "Риски".
 */
function findLine(root: ShadowRoot, anchor: LineAnchor): Element | null {
  const candidates = root.querySelectorAll(`[data-line="${anchor.line}"][data-line-type]`);
  for (const element of Array.from(candidates)) {
    const deletion = element.getAttribute("data-line-type") === "change-deletion";
    if (deletion === (anchor.side === "old")) return element;
  }
  return null;
}

/** Notes rendered as plain text, with `backticked` spans in monospace. */
function NoteText({ text }: { text: string }) {
  return (
    <>
      {text.split("`").map((part, index) =>
        index % 2 === 1 ? (
          <code key={index} className="rounded bg-muted px-1 font-mono text-[0.9em]">
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** One host Diff for a file, with each note placed beside the lines it explains. */
export function AnnotatedDiff({
  path,
  patch,
  notes,
}: {
  path: string;
  patch: string;
  notes: PlacedNote[];
}) {
  const wrapper = useRef<HTMLDivElement>(null);
  const noteElements = useRef(new Map<string, HTMLDivElement>());
  const [positions, setPositions] = useState<(Position | null)[]>([]);
  const [notesHeight, setNotesHeight] = useState(0);

  useLayoutEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    let watchedRoot: ShadowRoot | null = null;
    const mutation = new MutationObserver(() => measure());
    const resize = new ResizeObserver(() => measure());

    function measure() {
      const root = element!.querySelector("diffs-container")?.shadowRoot ?? null;
      if (root && root !== watchedRoot) {
        watchedRoot = root;
        mutation.observe(root, { childList: true, subtree: true });
      }
      const origin = element!.getBoundingClientRect().top;
      let floor = 0;
      const next = notes.map((note) => {
        const first = root && findLine(root, note.start);
        const last = root && findLine(root, note.end);
        if (!first || !last) return null;
        const top = first.getBoundingClientRect().top - origin;
        const height = last.getBoundingClientRect().bottom - origin - top;
        const noteTop = Math.max(top, floor);
        floor = noteTop + (noteElements.current.get(note.key)?.offsetHeight ?? 0) + NOTE_GAP;
        return { top, height, noteTop };
      });
      setPositions((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      );
      setNotesHeight(floor);
    }

    resize.observe(element);
    for (const note of noteElements.current.values()) resize.observe(note);
    mutation.observe(element, { childList: true, subtree: true });
    measure();
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, [notes]);

  return (
    <div ref={wrapper} data-explainer-file={path} className="relative grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="min-w-0">
        <Diff patch={patch} path={path} view="unified" overflow="wrap" />
      </div>
      <div className="relative border-l border-border" style={{ minHeight: notesHeight }}>
        {notes.map((note, index) => {
          const position = positions[index] ?? null;
          return (
            <div key={note.key}>
              {position ? (
                <div
                  className="absolute left-0 w-1 rounded bg-primary/60"
                  style={{ top: position.top, height: position.height }}
                />
              ) : null}
              <div
                ref={(node) => {
                  if (node) noteElements.current.set(note.key, node);
                  else noteElements.current.delete(note.key);
                }}
                data-explainer-note=""
                className="absolute left-3 right-2 text-sm leading-snug"
                style={{
                  top: position?.noteTop ?? 0,
                  // A note whose lines are not rendered has nowhere to stand.
                  visibility: position ? "visible" : "hidden",
                }}
              >
                <NoteText text={note.comment} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
