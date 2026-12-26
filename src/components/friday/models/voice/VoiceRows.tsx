import { useState, type ReactNode } from "react";
import { Check, Download, Play, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { LANG_NAME, type VoiceListRow } from "@/lib/friday/models-voice";
import type { useVoicePreview } from "./use-voice-preview";
import { models } from "@/lib/friday/models-engine";
import { cn } from "@/lib/utils";
import { ModelChipPill } from "../ModelChipPill";

/* ----------------------------------------------------------------- the row */

/** The columns of an ear or voice row when the list is wide: name, place, cost, state, buttons. */
const VOICE_GRID = "@5xl:grid-cols-[minmax(0,1fr)_6.5rem_9.5rem_12rem_14rem]";

/** Rows drawn before "Show more". */
const VOICE_FIRST = 6;

export function VoiceRowList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="@container">
      <div
        aria-hidden="true"
        className={cn(
          "label-xs hidden gap-x-3 border-b border-primary/15 px-2 pb-1.5 text-primary/70 @5xl:grid",
          VOICE_GRID,
        )}
      >
        <span>Name</span>
        <span>Place</span>
        <span>Cost</span>
        <span>State</span>
        <span />
      </div>
      <ul aria-label={label} className="divide-y divide-border/60">
        {children}
      </ul>
    </div>
  );
}

/**
 * The rows of an ear or voice list, short first: the rows that work or can be set up come first, six at a time with
 * Show more, and the ones nothing in FRIDAY runs yet sit behind one "Not wired yet" button at the end.
 */
export function VoiceRowGroups({
  label,
  rows,
  render,
}: {
  label: string;
  rows: readonly VoiceListRow[];
  render: (row: VoiceListRow) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const [showUnwired, setShowUnwired] = useState(false);
  const wired = rows.filter((row) => row.state.label !== "Not wired yet");
  const unwired = rows.filter((row) => row.state.label === "Not wired yet");
  const shown = all ? wired : wired.slice(0, VOICE_FIRST);
  return (
    <div className="space-y-2">
      <VoiceRowList label={label}>{shown.map(render)}</VoiceRowList>
      <div className="flex flex-wrap items-center gap-2">
        {wired.length > VOICE_FIRST ? (
          <Button size="sm" variant="ghost" onClick={() => setAll((on) => !on)}>
            {all ? "Show fewer" : `Show ${wired.length - VOICE_FIRST} more`}
          </Button>
        ) : null}
        {unwired.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={showUnwired}
            onClick={() => setShowUnwired((on) => !on)}
          >
            {showUnwired ? "Hide" : "Show"} not wired yet ({unwired.length})
          </Button>
        ) : null}
      </div>
      {showUnwired ? (
        <VoiceRowList label={`${label}, not wired yet`}>{unwired.map(render)}</VoiceRowList>
      ) : null}
    </div>
  );
}

/**
 * One ear or voice row: the name with its languages and licence, the place, cost and state chips (icon and words), the
 * line saying where the audio or text goes, the reason when it cannot be used, and the row's own buttons. A row the
 * main process builds no request for carries no button at all.
 */
export function VoiceRowItem({
  row,
  noun,
  filterLabel,
  onUse,
  onSettings,
  preview,
}: {
  row: VoiceListRow;
  /** "ear" or "voice": the words of the buttons and their accessible names. */
  noun: "ear" | "voice";
  filterLabel?: string;
  onUse?: () => void;
  onSettings?: () => void;
  preview?: ReturnType<typeof useVoicePreview> | undefined;
}) {
  const { action } = row;
  // A voice that is not wired, or a final rung, has nothing to preview, so it carries no button at all.
  const showPreview =
    preview !== undefined &&
    row.role === "voice" &&
    row.engineKey !== null &&
    row.state.label !== "Not wired yet" &&
    row.state.label !== "Last resort";
  const hearing = preview?.hearing === row.id;
  const ps = preview ? preview.stateOf(row) : null;
  const note = preview?.note?.id === row.id ? preview.note.text : "";
  const pinnedWords = row.pinned.length
    ? row.pinned.length === 3
      ? "Picked for every language"
      : `Picked for ${row.pinned.map((l) => LANG_NAME[l]).join(", ")}`
    : "";
  return (
    <li
      data-voice-row={row.id}
      data-voice-row-role={row.role}
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-2 py-2.5",
        VOICE_GRID,
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="max-w-full truncate font-medium" title={row.label}>
            {row.label}
          </span>
          {row.tags.map((tag) => (
            <span key={tag} className="model-chip shrink-0">
              <StatusPill label={tag} tone="muted" />
            </span>
          ))}
          {row.licence ? (
            <span className="model-chip shrink-0" title={row.licence.title}>
              <StatusPill label={row.licence.text} tone="muted" />
            </span>
          ) : null}
        </div>
        <p
          className={cn(
            "truncate text-meta-sm",
            row.leaves ? "text-warning" : "text-muted-foreground",
          )}
          data-voice-data-line=""
          title={row.dataLine}
        >
          {row.dataLine}
          {pinnedWords ? (
            <span className="text-primary" data-voice-picked="">
              {" · "}
              {pinnedWords}
            </span>
          ) : null}
        </p>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 @5xl:col-start-5 @5xl:row-start-1">
        {action.kind === "use" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={action.disabled}
            title={action.disabled ? action.reason : `Use this ${noun}`}
            aria-label={`${action.label}: ${row.label}${filterLabel ? ` (${filterLabel})` : ""}`}
            data-no-icon=""
            onClick={() => onUse?.()}
          >
            {action.label}
          </Button>
        ) : null}
        {action.kind === "download" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={action.busy}
            aria-label={`Download: ${row.label}`}
            onClick={() => models.install(action.modelId)}
          >
            <Download aria-hidden="true" />
            {action.busy ? `Downloading ${action.percent}%` : "Download"}
          </Button>
        ) : null}
        {action.kind === "settings" ? (
          <Button
            size="sm"
            variant="ghost"
            title={action.reason}
            aria-label={`Set in Settings: ${row.label}`}
            onClick={() => onSettings?.()}
          >
            <Settings2 aria-hidden="true" />
            Set in Settings
          </Button>
        ) : null}
        {row.inUse && action.kind === "none" ? (
          <span
            data-in-use=""
            className="inline-flex items-center gap-1 text-meta-sm font-medium text-accent"
          >
            <Check className="size-3.5" aria-hidden="true" />
            In use
            <span className="sr-only">: {row.label}</span>
          </span>
        ) : null}
        {showPreview ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={!ps?.enabled || hearing}
            title={ps?.enabled ? "Hear a short sample" : ps?.reason}
            aria-label={`Preview voice: ${row.label}`}
            aria-describedby={!ps?.enabled ? `voice-preview-reason-${row.id}` : undefined}
            onClick={() => preview.hear(row)}
          >
            <Play aria-hidden="true" />
            {hearing ? "Speaking..." : "Preview voice"}
          </Button>
        ) : null}
        {showPreview && ps && !ps.enabled ? (
          <span id={`voice-preview-reason-${row.id}`} className="sr-only">
            {ps.reason}
          </span>
        ) : null}
      </div>

      <div className="col-span-full flex flex-wrap items-center gap-1.5 @5xl:contents">
        <span className="@5xl:justify-self-start">
          <ModelChipPill chip={row.place} />
        </span>
        <span>
          {row.cost ? (
            <ModelChipPill chip={row.cost} />
          ) : (
            <span aria-hidden="true" className="hidden text-muted-foreground @5xl:inline">
              -
            </span>
          )}
        </span>
        <span>
          <ModelChipPill chip={row.state} />
        </span>
      </div>

      {row.reason || note ? (
        <div className="col-span-full space-y-0.5">
          {row.reason ? (
            <p data-row-reason="" className="text-note text-muted-foreground">
              {row.reason}
            </p>
          ) : null}
          {note ? (
            <p role="status" data-row-note="" className="text-note text-primary">
              {note}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
