import { useEffect, useRef, useState, type RefObject } from "react";
import {
  experimental_appendQuoteToDraft as appendQuoteToDraft,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { codeReference, type Spot } from "../lib/quote";

/** The diff line and file under a mouse event, read through the host Diff's shadow root. */
function spotOf(event: MouseEvent): Spot {
  let line: Spot["line"] = null;
  for (const node of event.composedPath()) {
    if (!(node instanceof HTMLElement)) continue;
    const type = node.getAttribute("data-line-type");
    if (line === null && type !== null) {
      line = {
        number: Number(node.getAttribute("data-line")),
        side: type === "change-deletion" ? "old" : "new",
      };
    }
    const file = node.getAttribute("data-explainer-file");
    if (file !== null) return { file, line };
  }
  return { file: null, line: null };
}

/**
 * Shows "В чат" next to a mouse selection made inside `scope`. The click
 * appends the selection to the thread composer's draft as a quote, as bb's own
 * Add to chat does, and focuses the composer.
 */
export function QuoteSelection({ scope }: { scope: RefObject<HTMLElement | null> }) {
  const composer = useComposer();
  // Where the current drag started; null when it did not start inside the scope.
  const start = useRef<Spot | null>(null);
  const [quote, setQuote] = useState<{ text: string; x: number; y: number } | null>(null);

  useEffect(() => {
    const element = scope.current;
    if (!element) return;
    const isButton = (event: MouseEvent) =>
      event.target instanceof Element && event.target.closest("[data-explainer-quote]") !== null;

    function onMouseDown(event: MouseEvent) {
      if (isButton(event)) return;
      start.current = spotOf(event);
      setQuote(null);
    }
    function onMouseUp(event: MouseEvent) {
      if (isButton(event)) return;
      const from = start.current;
      start.current = null;
      if (from === null) return;
      const selected = document.getSelection()?.toString().trim() ?? "";
      if (selected === "") return;
      const reference = codeReference(from, spotOf(event));
      setQuote({
        text: reference ? `${reference}\n${selected}` : selected,
        x: event.clientX,
        y: event.clientY,
      });
    }
    element.addEventListener("mousedown", onMouseDown);
    element.addEventListener("mouseup", onMouseUp);
    return () => {
      element.removeEventListener("mousedown", onMouseDown);
      element.removeEventListener("mouseup", onMouseUp);
    };
  }, [scope]);

  if (!quote) return null;
  return (
    <button
      type="button"
      data-explainer-quote=""
      className="fixed z-50 rounded-md border border-border bg-card px-2 py-1 text-xs font-medium shadow-md hover:bg-muted"
      style={{ left: quote.x, top: quote.y + 14 }}
      // Keeps the selection visible while the button is pressed.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        composer.replace((draft) => appendQuoteToDraft(draft, quote.text));
        composer.focus();
        setQuote(null);
      }}
    >
      В чат
    </button>
  );
}
