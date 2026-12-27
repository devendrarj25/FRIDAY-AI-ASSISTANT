import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ArrowDown, Check, Copy, Pencil, RotateCcw } from "lucide-react";
import type { Message, TurnExtras } from "@/lib/friday/brain-engine";
import { brain } from "@/lib/friday/brain-engine";
import {
  answerBlocks,
  answerPieces,
  inlineOf,
  type AnswerBlock,
  type Inline,
} from "@/lib/friday/chat-blocks";
import {
  followsLatest,
  selectionHeldIn,
  type ChatLevel,
  type TranscriptMark,
} from "@/lib/friday/chat-level";
import { copyText } from "@/lib/friday/clipboard";
import { formatOwnerDate } from "@/lib/friday/settings-runtime";
import { cn } from "@/lib/utils";
import { SunaoButton, SunaoNote } from "@/components/friday/SunaoButton";
import { useCaptionText } from "@/lib/friday/use-caption-text";
import type { OfferedAction } from "@/lib/friday/brain/tool-proposals";

/**
 * The Manual-mode transcript. One row component serves all three chat
 * levels, so Compact and Expanded show exactly the same rows Full chat does.
 * Rows are memoised on the message object, and every function they get is one
 * stable function. The words of a streaming reply come on the Brain's text
 * channel and are read by the one line that shows them (AnswerBody), so a token
 * draws that line and nothing else.
 */

const regenerate = () => brain.regenerate();

/** Within this many pixels of the bottom counts as "reading the newest". */
const PIN_SLACK_PX = 24;
/** Up to this many rows are all mounted; a longer chat starts with its newest ones and adds more when asked. */
const ROWS_ALL = 300;
const ROWS_FIRST = 120;
const ROWS_MORE = 200;

function CopyButton({
  text,
  label,
  className,
}: {
  text: string;
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      aria-label={label}
      title={copied ? "Copied" : label}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1200);
        });
      }}
      className={cn(
        "chat-row-action inline-flex size-4 items-center justify-center rounded-ctl text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary",
        className,
      )}
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
    </button>
  );
}

/** The pieces of a line as elements. A link goes out through the window's own external opener. */
function inlineNodes(pieces: Inline[]): ReactNode {
  return pieces.map((piece, i) => {
    switch (piece.t) {
      case "text":
        return <Fragment key={i}>{piece.text}</Fragment>;
      case "code":
        return (
          <code key={i} className="rounded-sm bg-primary/10 px-1 font-mono text-[0.92em]">
            {piece.text}
          </code>
        );
      case "bold":
        return (
          <strong key={i} className="font-semibold text-foreground">
            {inlineNodes(piece.kids)}
          </strong>
        );
      case "italic":
        return <em key={i}>{inlineNodes(piece.kids)}</em>;
      case "strike":
        return <s key={i}>{inlineNodes(piece.kids)}</s>;
      case "link":
        return (
          <a
            key={i}
            href={piece.href}
            title={piece.href}
            target="_blank"
            rel="noreferrer"
            className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
          >
            {inlineNodes(piece.kids)}
          </a>
        );
    }
  });
}
/** One line of a written answer: bold, code and links as elements, never their marks. */
export const Line = memo(function Line({ text }: { text: string }) {
  return <>{inlineNodes(inlineOf(text))}</>;
});

const CELL_ALIGN = { left: "text-left", center: "text-center", right: "text-right" } as const;

function Block({ block, className }: { block: AnswerBlock; className: string }) {
  switch (block.k) {
    case "text":
      return (
        <p className={className}>
          <Line text={block.text} />
        </p>
      );
    case "heading":
      return (
        <p
          role="heading"
          aria-level={Math.min(6, block.level + 2)}
          className={cn(
            className,
            "font-semibold text-primary",
            block.level <= 2 && "text-[1.1em]",
          )}
        >
          <Line text={block.text} />
        </p>
      );
    case "list":
      return (
        <ul className={cn(className, "space-y-0.5")}>
          {block.items.map((item, i) => (
            <li
              key={i}
              className="flex gap-1.5"
              style={item.depth ? { paddingInlineStart: `${item.depth * 1.1}rem` } : undefined}
            >
              <span className="shrink-0 text-primary">
                {item.done === undefined ? item.marker : item.done ? "☑" : "☐"}
              </span>
              <span className="min-w-0">
                <Line text={item.text} />
              </span>
            </li>
          ))}
        </ul>
      );
    case "quote":
      return (
        <blockquote className={cn(className, "border-l-2 border-primary/30 pl-2.5 opacity-90")}>
          <Line text={block.text} />
        </blockquote>
      );
    case "rule":
      return <hr className="border-primary/20" />;
    case "table":
      return (
        <div className="max-w-full overflow-x-auto rounded-surface border border-primary/20">
          <table className={cn(className, "w-full border-collapse")}>
            <thead>
              <tr className="bg-primary/8">
                {block.head.map((cell, i) => (
                  <th
                    key={i}
                    className={cn(
                      "border-b border-primary/20 px-2 py-1 font-semibold text-primary",
                      CELL_ALIGN[block.align[i] ?? "left"],
                    )}
                  >
                    <Line text={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, i) => (
                <tr key={i} className="border-t border-primary/10">
                  {row.map((cell, j) => (
                    <td
                      key={j}
                      className={cn("px-2 py-1 align-top", CELL_ALIGN[block.align[j] ?? "left"])}
                    >
                      <Line text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "code":
      return (
        <div className="overflow-hidden rounded-surface border border-primary/20 bg-surface">
          <div className="flex items-center justify-between border-b border-primary/10 px-2 py-0.5">
            <span className="label-xs text-note-sm text-muted-foreground">
              {block.lang || "code"}
            </span>
            <CopyButton text={block.code} label="Copy code" />
          </div>
          <pre className="overflow-x-auto p-2 text-data leading-relaxed text-foreground/90">
            <code>{block.code}</code>
          </pre>
        </div>
      );
  }
}

const AnswerPiece = memo(function AnswerPiece({
  text,
  className,
}: {
  text: string;
  className: string;
}) {
  return answerBlocks(text).map((block, i) => (
    <Block key={i} block={block} className={className} />
  ));
});

/** Wake at most once per frame, and not at all while the window is hidden: the newest words are read when it is back. */
function subscribeWords(wake: () => void): () => void {
  let frame = 0;
  const off = brain.subscribeText(() => {
    if (frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      wake();
    });
  });
  return () => {
    off();
    if (frame) window.cancelAnimationFrame(frame);
  };
}
const nothingToHear = () => () => undefined;

/** A finished text with its headings, lists and links, for a window that has no message row (the voice captions). */
export const AnswerText = memo(function AnswerText({
  text,
  className,
}: {
  text: string;
  className: string;
}) {
  return (
    <div className="chat-answer space-y-1.5">
      <AnswerPiece text={text} className={className} />
    </div>
  );
});

/**
 * FRIDAY's answer text: prose with its headings, lists and tables; fenced code gets its own box. The reply that is being
 * written reads its words from the Brain's text channel, and what stands before its last piece is not drawn again.
 */
function AnswerBody({
  message,
  live,
  className,
}: {
  message: Message;
  live: boolean;
  className: string;
}) {
  const read = () => {
    const words = live ? brain.getText() : null;
    return words?.messageId === message.id ? words.text : message.text;
  };
  const text = useSyncExternalStore(live ? subscribeWords : nothingToHear, read, read);
  const pieces = useMemo(() => answerPieces(text), [text]);
  return (
    <div className="chat-answer space-y-1.5">
      {pieces.map((piece, i) => (
        <AnswerPiece key={i} text={piece} className={className} />
      ))}
    </div>
  );
}

/** Three soft dots while a turn is running and no answer text has arrived yet. */
export function TypingDots() {
  return (
    <div
      role="status"
      aria-label="FRIDAY is replying"
      className="bubble-friday bubble-typing flex w-fit items-center gap-1 px-3 py-2.5"
    >
      <span aria-hidden="true" className="typing-dot" />
      <span aria-hidden="true" className="typing-dot" />
      <span aria-hidden="true" className="typing-dot" />
    </div>
  );
}

const CHIP =
  "rounded-ctl border border-primary/30 px-2 py-0.5 text-meta-sm text-primary transition-colors hover:bg-primary/10 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary";

const argText = (value: unknown) =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));

/**
 * A change a model asked for, with every argument in full, because the model wrote them. The press starts the usual
 * run: the main process asks as the owner's dial says, and "Done" comes from that run's own result.
 */
function OfferedChange({
  offer,
  answerSize,
  onRun,
}: {
  offer: OfferedAction;
  answerSize: string;
  onRun: (() => void) | undefined;
}) {
  const state = {
    waiting: "Nothing has run yet.",
    running: "Started. Approve it if FRIDAY asks.",
    done: "Done.",
    failed: `Not done: ${offer.note || "no reason was given"}`,
  }[offer.state];
  return (
    <div
      role="group"
      aria-label={`Suggested change: ${offer.label}`}
      className="mt-1.5 rounded-ctl border border-primary/20 bg-primary/5 px-2 py-1"
    >
      <p className={cn("break-words text-foreground", answerSize)}>{offer.prompt}</p>
      {Object.entries(offer.args).map(([name, value]) => (
        <p
          key={name}
          className="max-h-32 overflow-y-auto whitespace-pre-wrap break-all font-mono text-meta-sm text-muted-foreground"
        >
          {name.replace(/_/g, " ")}: {argText(value)}
        </p>
      ))}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {offer.state === "waiting" || offer.state === "failed" ? (
          <button type="button" disabled={!onRun} onClick={onRun} className={CHIP}>
            {offer.state === "failed"
              ? "Try again"
              : offer.agentRun
                ? "Do it"
                : `Run ${offer.label}`}
          </button>
        ) : null}
        <span role="status" className="break-words text-meta-sm text-muted-foreground">
          {state}
        </span>
      </div>
    </div>
  );
}

export const ChatMessageRow = memo(function ChatMessageRow({
  message,
  userBubbleClass,
  showTimestamps,
  full,
  answerSize,
  canRegenerate,
  onEdit,
  extras,
  onChip,
  onOpen,
  onOffer,
  quiet = true,
  live = false,
}: {
  message: Message;
  userBubbleClass: string;
  showTimestamps: boolean;
  full: boolean;
  answerSize: "text-xs" | "text-sm";
  /** Only the last FRIDAY answer, and only while no turn is running. */
  canRegenerate: boolean;
  /** False while a turn runs: chips and offers wait then (the functions stay the same ones, so no row is drawn anew). */
  quiet?: boolean;
  /** This row is the reply that is being written now. */
  live?: boolean;
  /** Only the owner's newest typed message, and only while no turn is running. */
  onEdit?: ((message: Message) => void) | undefined;
  /** This reply's owner-only output and suggested replies (BrainState.turnExtras), shown in this bubble only. */
  extras?: TurnExtras | undefined;
  /** Sends a suggested reply as the owner's next turn. */
  onChip?: ((prompt: string) => void) | undefined;
  /** Opens the page an answer points to. */
  onOpen?: ((route: string) => void) | undefined;
  /** Runs a change a model asked for. */
  onOffer?: ((runId: string, key: string) => void) | undefined;
}) {
  // What he said stands in the letters of the captions; what he typed stays as he typed it.
  const said = useCaptionText(
    message.role === "user" && message.source === "voice" ? message.text : "",
  );
  if (message.role === "user") {
    const text = said || message.text;
    return (
      <div className="bubble-enter group flex items-start justify-end gap-1">
        {onEdit ? (
          <button
            type="button"
            aria-label="Edit and resend this message"
            title="Edit and resend this message"
            onClick={() => onEdit(message)}
            className="chat-row-action chat-row-keep mt-0.5 inline-flex size-4 items-center justify-center rounded-ctl text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
          >
            <Pencil className="size-3" />
          </button>
        ) : null}
        <CopyButton text={text} label="Copy message" className="mt-0.5" />
        {/* The width cap lives on this column only, so a short line never wraps early. */}
        <div className="bubble-col flex min-w-0 max-w-[85%] flex-col items-end">
          <p className={cn("w-fit max-w-full whitespace-pre-wrap text-left", userBubbleClass)}>
            {text}
          </p>
          {showTimestamps ? (
            <p className="mt-0.5 text-meta-sm text-muted-foreground">
              {formatOwnerDate(message.at)}
            </p>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <AnswerRow
      message={message}
      showTimestamps={showTimestamps}
      full={full}
      answerSize={answerSize}
      canRegenerate={canRegenerate}
      extras={extras}
      onChip={onChip}
      onOpen={onOpen}
      onOffer={onOffer}
      quiet={quiet}
      live={live}
    />
  );
});

/** What he heard of a spoken answer he cut off, in the letters of the captions; null for every other answer. */
function useHeardPart(message: Message): string | null {
  const text = useCaptionText(message.playedText ?? "");
  return message.interrupted === true && message.playedText !== undefined ? text : null;
}

function AnswerRow({
  message,
  showTimestamps,
  full,
  answerSize,
  canRegenerate,
  extras,
  onChip,
  onOpen,
  onOffer,
  quiet,
  live,
}: {
  message: Message;
  showTimestamps: boolean;
  full: boolean;
  answerSize: "text-xs" | "text-sm";
  canRegenerate: boolean;
  extras: TurnExtras | undefined;
  onChip: ((prompt: string) => void) | undefined;
  onOpen: ((route: string) => void) | undefined;
  onOffer: ((runId: string, key: string) => void) | undefined;
  quiet: boolean;
  live: boolean;
}) {
  // Sound, caption, transcript and memory end at the same word; what she wrote beyond it is one press away.
  const played = useHeardPart(message);
  const heard = live ? null : played;
  const [rest, setRest] = useState(false);
  const shown = heard === null || rest ? message : { ...message, text: heard };
  const answerClass = cn(
    "whitespace-pre-wrap break-words font-sans leading-relaxed",
    answerSize,
    full ? "text-foreground/90" : "text-muted-foreground",
  );
  return (
    <div
      className={cn(
        "bubble-friday bubble-enter group w-fit min-w-0 max-w-[92%]",
        full ? "px-3.5 py-2.5" : "px-3 py-2",
      )}
    >
      <div className="mb-0.5 flex items-center gap-1">
        <p className="label-xs text-note-sm text-primary">
          FRIDAY
          {showTimestamps ? (
            <span className="ml-2 font-mono text-muted-foreground">
              {formatOwnerDate(message.at)}
            </span>
          ) : null}
        </p>
        {message.text ? (
          <span className="ml-auto flex items-center gap-0.5">
            {live ? null : (
              <SunaoButton
                id={message.id}
                // What he heard, as she wrote it: the letters of the captions are for the eye.
                text={(heard !== null && !rest && message.playedText) || message.text}
                privateAnswer={message.private === true}
              />
            )}
            <CopyButton text={shown.text || message.text} label="Copy answer" />
            {canRegenerate ? (
              <button
                type="button"
                aria-label="Regenerate this answer"
                title="Regenerate this answer"
                onClick={regenerate}
                className="chat-row-action chat-row-keep inline-flex size-4 items-center justify-center rounded-ctl text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              >
                <RotateCcw className="size-3" />
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
      {shown.text ? <AnswerBody message={shown} live={live} className={answerClass} /> : null}
      {heard !== null && message.text ? (
        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-meta-sm text-muted-foreground">
          {rest ? "She was stopped before the end." : "You stopped her here."}
          <button type="button" className={CHIP} onClick={() => setRest((on) => !on)}>
            {rest ? "Show what was said" : "Show the rest"}
          </button>
        </p>
      ) : null}
      <SunaoNote id={message.id} />
      {extras?.ownerOnly?.map((row, index) => (
        <div
          key={`own-${index}`}
          aria-label={`Only for you: ${row.label}`}
          className="mt-1.5 rounded-ctl border border-primary/20 bg-primary/5 px-2 py-1"
        >
          <p className="flex items-center gap-1 text-meta-sm text-muted-foreground">
            Only for you · {row.label}
            <CopyButton text={row.text} label={`Copy ${row.label}`} className="ml-auto" />
          </p>
          <p className={cn("whitespace-pre-wrap break-all font-mono", answerSize)}>{row.text}</p>
        </div>
      ))}
      {extras?.offers?.map((offer) => (
        <OfferedChange
          key={offer.key}
          offer={offer}
          answerSize={answerSize}
          onRun={
            quiet && onOffer && message.runId ? () => onOffer(message.runId!, offer.key) : undefined
          }
        />
      ))}
      {extras?.chips?.length || extras?.links?.length ? (
        <div className="mt-1.5 flex flex-wrap gap-1" aria-label="Suggested replies">
          {extras.chips?.map((chip) => (
            <button
              key={chip.prompt}
              type="button"
              disabled={!quiet || !onChip}
              title={`Send "${chip.prompt}"`}
              onClick={() => onChip?.(chip.prompt)}
              className={CHIP}
            >
              {chip.label}
            </button>
          ))}
          {extras.links?.map((link) => (
            <button
              key={link.route}
              type="button"
              disabled={!onOpen}
              title={link.label}
              onClick={() => onOpen?.(link.route)}
              className={CHIP}
            >
              {link.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Scroll container that follows a streaming reply while the owner is at the
 * bottom, stops following the moment they scroll up, and offers one
 * "Jump to latest" button to get back.
 */
export function ChatTranscript({
  messages,
  conversation,
  level,
  busy,
  bubbleStyle,
  showTimestamps,
  userBubbleClass,
  empty,
  className,
  onEditLast,
  runId = null,
  bounded = level === 3,
  extras,
  onChip,
  onOpen,
  onOffer,
}: {
  /** Owner-only output and suggested replies per run id (BrainState.turnExtras). */
  extras?: Record<string, TurnExtras> | undefined;
  /** Sends a suggested reply as the owner's next turn. */
  onChip?: ((prompt: string) => void) | undefined;
  /** Opens the page an answer points to. */
  onOpen?: ((route: string) => void) | undefined;
  /** Runs a change a model asked for, after the owner's press. */
  onOffer?: ((runId: string, key: string) => void) | undefined;
  /** What this level shows (Compact: the newest few; a search: the matches). */
  messages: Message[];
  /** The whole conversation, for "newest" and "a different chat". */
  conversation: Message[];
  level: ChatLevel;
  busy: boolean;
  bubbleStyle: string;
  showTimestamps: boolean;
  userBubbleClass: string;
  empty: string;
  className: string;
  /** The turn that runs now: its reply is read from the Brain's text channel. */
  runId?: string | null;
  /** The transcript scrolls inside the room it is given (the main window), instead of growing with its text. */
  bounded?: boolean;
  /** Puts the owner's last message back in the composer to change and send again. */
  onEditLast?: (message: Message) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  /** The owner has text selected in here: the view holds still for him. */
  const held = useRef(false);
  const [away, setAway] = useState(false);
  const full = level === 3;
  const answerSize = full && bubbleStyle !== "Compact" ? "text-sm" : "text-xs";
  // Regenerate redoes the newest exchange, so it belongs only on the newest
  // message of the whole conversation, never on a filtered search result.
  const newest = conversation[conversation.length - 1];
  const regenerateId = newest?.role === "friday" ? newest.id : undefined;
  const liveId =
    busy && newest?.role === "friday" && newest.runId === runId ? newest.id : undefined;
  // Edit-and-resend is for the owner's newest typed message while the chat is quiet.
  const lastOwn = conversation.filter((m) => m.role === "user").pop();
  const editId = !busy && lastOwn && !lastOwn.via && onEditLast ? lastOwn.id : undefined;
  const seen = useRef<TranscriptMark>({});

  // A very long chat mounts its newest rows; the rest is one press away. The whole transcript stays in the store.
  const first = conversation[0]?.id;
  const [older, setOlder] = useState<{ chat: string | undefined; more: number }>({
    chat: first,
    more: 0,
  });
  const more = older.chat === first ? older.more : 0;
  const hidden = messages.length > ROWS_ALL ? Math.max(0, messages.length - ROWS_FIRST - more) : 0;
  const rows = hidden ? messages.slice(hidden) : messages;
  /** How far the view was from the end when older rows were asked for: it is put back there once they stand. */
  const keepFromEnd = useRef<number | null>(null);

  const toBottom = useCallback(() => {
    // The browser stops at the end by itself: asking for the height first would lay the page out again.
    if (scrollRef.current) scrollRef.current.scrollTop = 1e9;
  }, []);

  // Before paint, so a new chunk never flashes one frame above the bottom.
  useLayoutEffect(() => {
    const mark: TranscriptMark = { first, last: newest?.id, lastRole: newest?.role };
    if (followsLatest(pinned.current, seen.current, mark)) {
      pinned.current = true;
      setAway(false);
      // Selecting text while a reply streams holds the view still.
      if (!held.current) toBottom();
    }
    seen.current = mark;
  }, [messages, first, newest, level, toBottom]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && keepFromEnd.current !== null) el.scrollTop = el.scrollHeight - keepFromEnd.current;
    keepFromEnd.current = null;
  }, [hidden]);

  // The text or the box got another size (new words, another level, a row that opened): stay at the newest line, or
  // keep the line he is reading where it is. The observer runs after layout and before paint, so nothing is measured twice.
  useEffect(() => {
    const el = scrollRef.current;
    const column = columnRef.current;
    if (!el || !column || typeof ResizeObserver === "undefined") return;
    let height = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const next = el.clientHeight;
      if (pinned.current) {
        if (!held.current) toBottom();
      } else if (next !== height) el.scrollTop += height - next;
      height = next;
    });
    ro.observe(el);
    ro.observe(column);
    return () => ro.disconnect();
  }, [toBottom]);

  // Asked when the selection changes, not for every word that arrives: reading it lays the page out.
  useEffect(() => {
    const note = () => {
      held.current = selectionHeldIn(
        scrollRef.current as Parameters<typeof selectionHeldIn>[0],
        window.getSelection(),
      );
    };
    document.addEventListener("selectionchange", note);
    return () => document.removeEventListener("selectionchange", note);
  }, []);

  return (
    // The transcript takes what the other rows leave: a bounded column in the main window and in the full chat.
    <div data-glide-text className={cn("relative", bounded && "flex min-h-0 flex-1 flex-col")}>
      <div
        ref={scrollRef}
        role="log"
        aria-label="Conversation"
        // A log is a live region: keep token-by-token streaming out of it and
        // let the finished answer be announced once.
        aria-live={busy ? "off" : "polite"}
        aria-busy={busy}
        onScroll={(event) => {
          const el = event.currentTarget;
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= PIN_SLACK_PX;
          pinned.current = atBottom;
          if (away === atBottom) setAway(!atBottom);
        }}
        className={cn("friday-chat-messages", className)}
      >
        <div ref={columnRef} className={cn("space-y-2", full && "mx-auto w-full max-w-[96rem]")}>
          {messages.length === 0 ? (
            <p className="py-3 text-center text-meta text-muted-foreground">{empty}</p>
          ) : null}
          {hidden ? (
            <button
              type="button"
              onClick={() => {
                const el = scrollRef.current;
                if (el) keepFromEnd.current = el.scrollHeight - el.scrollTop;
                setOlder({ chat: first, more: more + ROWS_MORE });
              }}
              className={cn(CHIP, "mx-auto block")}
            >
              Earlier messages ({hidden})
            </button>
          ) : null}
          {rows.map((m) => (
            <ChatMessageRow
              key={m.id}
              message={m}
              userBubbleClass={userBubbleClass}
              showTimestamps={showTimestamps}
              full={full}
              answerSize={answerSize}
              canRegenerate={!busy && m.id === regenerateId}
              onEdit={m.id === editId ? onEditLast : undefined}
              extras={m.role === "friday" && m.runId ? extras?.[m.runId] : undefined}
              // Only a row that has something to press hears that a turn started or ended.
              quiet={m.role === "friday" && m.runId && extras?.[m.runId] ? !busy : true}
              live={m.id === liveId}
              onChip={onChip}
              onOpen={onOpen}
              onOffer={onOffer}
            />
          ))}
          {busy && (!newest || newest.role === "user" || !newest.text) ? <TypingDots /> : null}
        </div>
      </div>
      {away ? (
        <button
          type="button"
          onClick={() => {
            pinned.current = true;
            setAway(false);
            toBottom();
          }}
          className="absolute bottom-2 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border border-primary/30 bg-card px-2.5 py-0.5 text-meta-sm text-primary shadow-sm transition-colors hover:border-primary/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
        >
          <ArrowDown className="size-3" /> Jump to latest
        </button>
      ) : null}
    </div>
  );
}
