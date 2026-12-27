import { memo, useEffect, useRef, useState } from "react";
import { Check, Copy, X } from "lucide-react";
import {
  assistantMode,
  type Caption,
  type PanelDisplay,
  type PendingConfirm,
} from "@/lib/friday/assistant-mode";
import { copyText } from "@/lib/friday/clipboard";
import { AnswerText, Line } from "@/components/friday/ChatMessages";
import { CorrectHeard } from "@/components/friday/CorrectHeard";
import { SunaoButton, SunaoNote } from "@/components/friday/SunaoButton";
import { formatOwnerDate } from "@/lib/friday/settings-runtime";
import { useCaptionText } from "@/lib/friday/use-caption-text";
import { useListening } from "@/lib/friday/use-listening";
import { cn } from "@/lib/utils";
import { captionMetaWords } from "@/lib/friday/voice-engine/voice-caption";
import {
  CONFIRM_TTL_MS,
  confirmCountdown,
  emptyTranscriptLine,
} from "@/components/friday/voice-transcript-model";

/**
 * What the Auto (voice) window shows of the conversation: one caption row
 * used at every level, the streaming interim line, FRIDAY's display panel and
 * the confirmation card. Compact and Expanded keep the one-line caption look;
 * Transcript lays the same rows out as a centred conversation. Everything is
 * read from the assistant-mode store; nothing here holds conversation state.
 */

export type CaptionLayout = "line" | "bubble";

/** FRIDAY shows code, a list, text or a status inside her own box. */
export function DisplayPanel({ display }: { display: PanelDisplay }) {
  const toneClass =
    display.kind === "status"
      ? display.tone === "ok"
        ? "border-accent/40 text-accent"
        : display.tone === "warn"
          ? "border-warning/40 text-warning"
          : display.tone === "error"
            ? "border-destructive/40 text-destructive"
            : "border-primary/30 text-primary"
      : "border-primary/25 text-foreground/90";

  return (
    <div className={cn("rounded-surface border bg-surface/60 p-2.5", toneClass)}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="label-xs text-primary/70">{display.title ?? display.kind}</p>
        <button
          type="button"
          onClick={() => assistantMode.clearDisplay()}
          className="text-muted-foreground hover:text-primary"
          title="Dismiss"
          aria-label="Dismiss"
        >
          <X className="size-3" />
        </button>
      </div>
      {display.kind === "code" ? (
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words text-data leading-relaxed text-foreground/90">
          {display.code}
        </pre>
      ) : display.kind === "list" ? (
        <ul className="space-y-1 text-xs text-foreground/90">
          {display.items.map((item, i) => (
            <li key={`${i}-${item.slice(0, 12)}`} className="flex gap-2">
              <span className="text-primary">›</span>
              <span className="min-w-0">
                <Line text={item} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="whitespace-pre-wrap text-xs leading-relaxed">{display.text}</p>
      )}
    </div>
  );
}

/** A spoken command waiting for YES or NO. The only path is confirmPending. */
export function ConfirmationCard({
  pending,
  className,
  ttlMs = CONFIRM_TTL_MS,
}: {
  pending: PendingConfirm;
  className?: string;
  /** How long the approval stays open, from when it was asked. */
  ttlMs?: number;
}) {
  const card = useRef<HTMLDivElement | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // The card owns its tick (one timeout re-armed each second) and drops it on unmount; nothing runs while no
  // command waits, and it stops once the approval has expired.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const step = () => {
      const at = Date.now();
      setNow(at);
      if (!confirmCountdown(pending.at, at, ttlMs).expired) timer = setTimeout(step, 1000);
    };
    timer = setTimeout(step, 1000);
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [pending.at, ttlMs]);
  // A command waiting for yes or no takes keyboard focus so Escape (NO) and Tab reach the buttons at once.
  useEffect(() => {
    card.current?.focus();
  }, [pending.at]);
  const countdown = confirmCountdown(pending.at, now, ttlMs);
  return (
    <div
      ref={card}
      tabIndex={-1}
      role="alertdialog"
      aria-label="Confirmation required"
      // Escape inside the card is NO. Only the cancelling answer has a shortcut; running the command always takes
      // a click or a spoken yes.
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          assistantMode.confirmPending(false);
        }
      }}
      className={cn(
        "mx-auto w-[min(560px,96%)] rounded-surface border border-warning/50 bg-warning/10 p-3 backdrop-blur-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        className,
      )}
    >
      <p className="label-xs text-warning">Confirmation required</p>
      <p className="mt-1 text-sm text-foreground">{pending.command}</p>
      <p className="mt-1 text-xs text-muted-foreground">{pending.reason}</p>
      <p
        role="status"
        className={cn("mt-1 text-meta", countdown.expired ? "text-destructive" : "text-warning")}
      >
        {countdown.label}
      </p>
      <div className="mt-2.5 flex gap-2">
        <button
          type="button"
          onClick={() => assistantMode.confirmPending(true)}
          className="rounded-ctl border border-accent/50 bg-accent/15 px-3 py-1.5 text-meta text-accent hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Check className="size-3" aria-hidden="true" />
          YES · run it
        </button>
        <button
          type="button"
          onClick={() => assistantMode.confirmPending(false)}
          className="rounded-ctl border border-primary/25 px-3 py-1.5 text-meta text-muted-foreground hover:border-destructive/60 hover:text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <X className="size-3" aria-hidden="true" />
          NO · cancel
        </button>
      </div>
    </div>
  );
}

function CopyLine({ text }: { text: string }) {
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
      aria-label="Copy this line"
      title={copied ? "Copied" : "Copy this line"}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1200);
        });
      }}
      className="chat-row-action inline-flex size-4 shrink-0 items-center justify-center rounded-ctl text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
    </button>
  );
}

function CaptionMeta({ caption }: { caption: Caption }) {
  // A heard line says whether it is still being heard (partial) or final, and the script it is written in.
  // A plain finished Roman line keeps today's caption; only "hearing" and a non-Roman script add a word.
  const live = captionMetaWords(caption).filter(
    (w) => w !== "heard" && w !== "Roman" && w !== caption.language,
  );
  if (!caption.tag && !live.length) return null;
  return (
    <span className="ml-2 text-meta-sm uppercase text-muted-foreground">
      {[...(caption.tag ? [caption.tag] : []), ...live].join(" · ")}
      {caption.language ? `${caption.tag || live.length ? " · " : ""}${caption.language}` : ""}
      {typeof caption.confidence === "number" ? ` · ${caption.confidence.toFixed(2)}` : ""}
    </span>
  );
}

/** Marks of a written answer (a list, a heading, bold, code, a link); a plain sentence stays one plain line. */
const FORMATTED = /```|`[^`]+`|\*\*|^\s*(?:[-*•#>|]|\d+[.)])\s|\]\(/m;

/**
 * The words of a caption. While she speaks they come one at a time: a screen reader hears the finished line once
 * instead of every word. An answer that stands there whole is drawn like one in the chat.
 */
function CaptionWords({ caption, className }: { caption: Caption; className: string }) {
  const text = useCaptionText(caption.text);
  if (caption.live || (caption.partial && caption.who === "friday"))
    return (
      <span aria-live="off" aria-busy="true" data-caption-live className={className}>
        {text}
      </span>
    );
  if (caption.who === "friday" && FORMATTED.test(text))
    return <AnswerText text={text} className={cn("whitespace-pre-wrap break-words", className)} />;
  return <span className={className}>{text}</span>;
}

/**
 * One caption. Memoised on the caption object: the store replaces only the
 * line that changed, so a streaming line re-renders itself and nothing else.
 */
export const CaptionRow = memo(function CaptionRow({
  caption,
  layout,
  showTime,
}: {
  caption: Caption;
  layout: CaptionLayout;
  showTime: boolean;
}) {
  const who = caption.who === "user" ? "you" : "friday";
  const shown = useCaptionText(caption.text);
  const reads =
    caption.who === "friday" && !caption.live && !caption.partial && Boolean(caption.text.trim());
  if (layout === "line") {
    return (
      <div className={cn(reads && "group", "flex gap-2 text-sm")}>
        <span
          className={cn(
            "shrink-0 text-meta-sm uppercase",
            caption.who === "user" ? "text-accent" : "text-primary",
          )}
        >
          {who}
        </span>
        <div className="min-w-0 text-foreground/90">
          <CaptionWords caption={caption} className="" />
          <CaptionMeta caption={caption} />
          {reads ? <SunaoNote id={caption.id} /> : null}
        </div>
        {reads ? (
          <SunaoButton
            id={caption.id}
            text={caption.written ?? caption.text}
            privateAnswer={caption.private === true}
            className="ml-auto mt-0.5"
          />
        ) : null}
      </div>
    );
  }
  const user = caption.who === "user";
  return (
    <div className={cn("group flex", user ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "w-fit min-w-0 max-w-[85%] px-3.5 py-2",
          user ? "bubble-user" : "bubble-friday",
        )}
      >
        <div
          className={cn(
            "mb-0.5 flex items-center gap-1.5 text-meta-sm uppercase",
            user ? "flex-row-reverse text-accent" : "text-primary",
          )}
        >
          <span>{who}</span>
          {showTime ? (
            <span className="normal-case text-muted-foreground">{formatOwnerDate(caption.at)}</span>
          ) : null}
          <CopyLine text={shown} />
          {reads ? (
            <SunaoButton
              id={caption.id}
              text={caption.written ?? caption.text}
              privateAnswer={caption.private === true}
            />
          ) : null}
        </div>
        <div
          className={cn(
            "whitespace-pre-wrap text-sm leading-relaxed text-foreground/90",
            user && "text-right",
          )}
        >
          <CaptionWords caption={caption} className="" />
          <CaptionMeta caption={caption} />
        </div>
        {reads ? <SunaoNote id={caption.id} /> : null}
        <CorrectHeard caption={caption} />
      </div>
    </div>
  );
});

/** Speech still being recognised: italic and dimmed, at every level. */
export function InterimLine({ text: heard, layout }: { text: string; layout: CaptionLayout }) {
  const text = useCaptionText(heard);
  if (layout === "line") {
    return (
      <div className="flex gap-2 text-sm opacity-70">
        <span className="shrink-0 text-meta-sm uppercase text-accent">you</span>
        <span className="min-w-0 italic text-foreground/70">{text}</span>
      </div>
    );
  }
  return (
    <div className="flex justify-end opacity-70">
      <p className="max-w-[85%] rounded-2xl rounded-br-md border border-dashed border-primary/35 bg-primary/5 px-3.5 py-2 text-right text-sm italic text-foreground/70">
        {text}
      </p>
    </div>
  );
}

/**
 * The conversation inside the caption scroller. Compact shows the last two
 * captions; Expanded and Transcript show all of them. Transcript centres the
 * column. A command that waits for yes or no stands inline at every level.
 */
export function VoiceTranscript({
  captions,
  interim,
  display,
  pending,
  layout,
  showTime,
  wakeWord,
  handsFree,
  muted,
  paused,
  error,
  confirmTtlMs,
}: {
  captions: Caption[];
  interim: string;
  display: PanelDisplay | null;
  pending: PendingConfirm | null;
  layout: CaptionLayout;
  showTime: boolean;
  /** Empty-state inputs; with none given the text is "Say “FRIDAY” followed by what you need". */
  wakeWord?: string;
  handsFree?: boolean;
  muted?: boolean;
  paused?: boolean;
  error?: string | null;
  /** How long a waiting command stays open, in milliseconds. */
  confirmTtlMs?: number;
}) {
  const listening = useListening();
  const body = (
    <>
      {captions.length === 0 && !interim && !display ? (
        <p className="text-xs text-muted-foreground">
          {emptyTranscriptLine({
            ...(wakeWord !== undefined ? { wakeWord } : {}),
            ...(handsFree !== undefined ? { handsFree } : {}),
            ...(muted !== undefined ? { muted } : {}),
            ...(paused !== undefined ? { paused } : {}),
            ...(error !== undefined ? { error } : {}),
            ...(listening.key === "ear-unavailable" || listening.coming
              ? { ear: listening.empty }
              : {}),
            ...(listening.key === "stopped" ? { stopped: true } : {}),
          })}
        </p>
      ) : null}
      {captions.map((c) => (
        <CaptionRow key={c.id} caption={c} layout={layout} showTime={showTime} />
      ))}
      {/* Live speech streams inside this same box */}
      {interim ? <InterimLine text={interim} layout={layout} /> : null}
      {display ? <DisplayPanel display={display} /> : null}
      {pending ? (
        <ConfirmationCard pending={pending} {...(confirmTtlMs ? { ttlMs: confirmTtlMs } : {})} />
      ) : null}
    </>
  );
  if (layout === "line") return body;
  return <div className="mx-auto w-full max-w-[96rem] space-y-2">{body}</div>;
}
