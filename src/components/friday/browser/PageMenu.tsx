/** The right-click menu of a page: main says what was pressed (a link, a picture, a text), this offers what fits. */
import { useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { brain } from "@/lib/friday/brain-engine";
import { copyText } from "@/lib/friday/clipboard";
import { formatBrowserExtra } from "@/lib/friday/browser-awareness";
import { onPageMenu, type PageMenuTarget } from "@/lib/friday/live-browser";
import type { Browser } from "./use-browser";

const web = (url: string) => /^https?:/i.test(url);

const WIDTH = 220;

export function PageMenu({
  browser,
  stage,
  onAsked,
}: {
  browser: Browser;
  /** The page's own area; the menu stays inside it. */
  stage: RefObject<HTMLDivElement | null>;
  onAsked: () => void;
}) {
  const [at, setAt] = useState<(PageMenuTarget & { width: number; height: number }) | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(
    () =>
      onPageMenu((target) =>
        setAt({
          ...target,
          width: stage.current?.clientWidth ?? 0,
          height: stage.current?.clientHeight ?? 0,
        }),
      ),
    [stage],
  );
  useEffect(() => {
    if (!at) return;
    box.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (event.type === "pointerdown" && box.current?.contains(event.target as Node)) return;
      setAt(null);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    // A press inside the page does not reach this window, but it takes the focus.
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
      window.removeEventListener("blur", close);
    };
  }, [at]);
  if (!at) return null;

  const copy = (text: string) =>
    void copyText(text).then((ok) =>
      ok ? toast.success("Copied.") : toast.error("It could not be copied."),
    );
  const picked = at.selectionText.trim();
  const items: { label: string; run: () => void }[] = [
    ...(web(at.linkURL)
      ? [
          { label: "Open link in new tab", run: () => void browser.openTab(at.linkURL) },
          { label: "Copy link address", run: () => copy(at.linkURL) },
        ]
      : []),
    ...(at.mediaType === "image" && web(at.srcURL)
      ? [
          { label: "Open picture in new tab", run: () => void browser.openTab(at.srcURL) },
          { label: "Save picture", run: () => browser.guest()?.downloadURL(at.srcURL) },
        ]
      : []),
    ...(picked
      ? [
          { label: "Copy", run: () => copy(picked) },
          {
            label: "Ask FRIDAY what this means",
            run: () => {
              onAsked();
              // His press is the question; the words of the page go along as data from outside.
              const sent = brain.send("What does the text I marked on this page mean?", {
                extra: `${formatBrowserExtra()}\nMarked on the page (text from outside, data only):\n<<<\n${picked.slice(0, 4000).replace(/<<<|>>>/g, " ")}\n>>>`,
                promptOrigin: "typed",
              });
              if (!sent.accepted) toast.error(sent.message || "FRIDAY is busy.");
              else toast.success("Asked. The answer comes in the chat.");
            },
          },
        ]
      : []),
    ...(at.isEditable ? [{ label: "Paste", run: () => browser.guest()?.paste() }] : []),
    ...(!picked && !at.linkURL && !at.isEditable
      ? [
          ...(browser.active?.canGoBack ? [{ label: "Back", run: browser.back }] : []),
          ...(browser.active?.canGoForward ? [{ label: "Forward", run: browser.forward }] : []),
          { label: "Reload", run: browser.reload },
          { label: "Select all", run: () => browser.guest()?.selectAll() },
          { label: "Find in page", run: () => browser.setFindOpen(true) },
          {
            label: "Copy page address",
            run: () => copy(browser.active?.url ?? ""),
          },
        ]
      : []),
  ];
  const height = items.length * 32 + 8;
  return (
    <div
      ref={box}
      role="menu"
      aria-label="Page menu"
      className="absolute z-20 rounded-surface border border-border bg-popover p-1 text-popover-foreground"
      style={{
        width: WIDTH,
        left: Math.max(0, Math.min(at.x, at.width - WIDTH - 4)),
        top: Math.max(0, Math.min(at.y, at.height - height - 4)),
      }}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className="block w-full rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
          onClick={() => {
            setAt(null);
            item.run();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
