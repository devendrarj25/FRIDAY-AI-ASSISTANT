import type { ReactNode } from "react";
import { Check, Download, Play, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { LANG_NAME, type VoiceListRow } from "@/lib/friday/models-voice";
import type { useVoicePreview } from "./use-voice-preview";
import { models } from "@/lib/friday/models-engine";
import { cn } from "@/lib/utils";
import { ModelChipPill } from "../ModelChipPill";

/* ----------------------------------------------------------------- the row */

export function VoiceRowList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="divide-y divide-border/60">
      {children}
    </ul>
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
      className="grid items-center gap-x-3 gap-y-1.5 px-2 py-2.5 @4xl:grid-cols-[minmax(0,1fr)_auto]"
    >
      <div className="min-w-0 space-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate font-medium" title={row.label}>
            {row.label}
          </span>
          {row.tags.map((tag) => (
            <StatusPill key={tag} label={tag} tone="muted" />
          ))}
          {row.licence ? (
            <span title={row.licence.title}>
              <StatusPill label={row.licence.text} tone="muted" />
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <ModelChipPill chip={row.place} />
          {row.cost ? <ModelChipPill chip={row.cost} /> : null}
          <ModelChipPill chip={row.state} />
          <span
            className={cn("text-meta-sm", row.leaves ? "text-warning" : "text-muted-foreground")}
            data-voice-data-line=""
          >
            {row.dataLine}
          </span>
          {pinnedWords ? (
            <span className="text-meta-sm text-primary" data-voice-picked="">
              {pinnedWords}
            </span>
          ) : null}
        </div>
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

      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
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
            aria-label={`Open Settings > Voice for ${row.label}`}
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
    </li>
  );
}
