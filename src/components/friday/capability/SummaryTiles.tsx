/**
 * The numbers at the top of a page. A tile that opens something is a button and its number is what the press shows; one
 * that opens nothing is plain text, never a dead button.
 */
import { toneText, type Tone } from "@/components/friday/tones";
import { cn } from "@/lib/utils";

/** Said by a tile whose number has not been read yet: a 0 there would be a claim. */
export const UNREAD = "not read yet";

export type SummaryTile = {
  key: string;
  label: string;
  /** Null: not read yet. */
  value: number | string | null;
  /** One short line under the number. */
  state: string;
  tone?: Tone;
  /** What the press opens is open now. */
  on?: boolean;
  /** What the press does, read out with the number: "Show these tools". */
  does?: string;
  onPress?: () => void;
};

const BOX = "hud-tile flex min-w-0 flex-col gap-0.5 rounded-surface px-3 py-1.5 text-left";

const COLUMNS: Record<number, string> = {
  1: "md:grid-cols-1",
  2: "md:grid-cols-2",
  3: "md:grid-cols-3",
  4: "md:grid-cols-4",
  5: "md:grid-cols-5",
  6: "md:grid-cols-6",
  7: "md:grid-cols-7",
};

export function SummaryTiles({ label, tiles }: { label: string; tiles: readonly SummaryTile[] }) {
  if (!tiles.length) return null;
  return (
    <div
      role="group"
      aria-label={label}
      className={cn("grid grid-cols-3 gap-2", COLUMNS[Math.min(tiles.length, 7)])}
    >
      {tiles.map((tile) => {
        const value = tile.value ?? "—";
        const state = tile.value === null ? UNREAD : tile.state;
        const body = (
          <>
            <span className={cn("label-xs truncate", toneText(tile.tone ?? "muted"))}>
              {tile.label}
            </span>
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="font-display text-base font-bold leading-tight text-foreground">
                {value}
              </span>
              <span className="truncate text-meta-sm text-muted-foreground" title={state}>
                {state}
              </span>
            </span>
          </>
        );
        return tile.onPress ? (
          <button
            key={tile.key}
            type="button"
            aria-label={`${tile.label}: ${value}, ${state}.${tile.does ? ` ${tile.does}` : ""}`}
            aria-pressed={tile.on}
            onClick={tile.onPress}
            className={cn(
              BOX,
              "friday-btn transition-colors hover:border-primary/45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              tile.on && "border-primary/60",
            )}
          >
            {body}
          </button>
        ) : (
          <div key={tile.key} className={BOX}>
            {body}
          </div>
        );
      })}
    </div>
  );
}
