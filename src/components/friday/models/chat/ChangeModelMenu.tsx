import { useMemo } from "react";
import { Check, ChevronDown } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { groupByPrefs, RECENT_ANY } from "@/lib/friday/models-prefs";
import { choiceOf, type RouteSurface } from "@/lib/friday/model-registry";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import type { ChatRows } from "./use-chat-rows";
import { chooseAutomatic, pinChatModel, pinVoiceModel } from "./chat-actions";

/** Each group shows this many models; the list below the panel has all of them. */
const GROUP_LIMIT = 8;

/**
 * Brain row: Change model. Automatic (recommended) first, then Favourites, Recent, This PC and Cloud, all from the one
 * list of usable models. A model here is a preference (it switches chat to Manual with that pin); the router still
 * checks the privacy and billing rules first. Choosing Automatic hands the choice back.
 */
export function ChangeModelMenu({
  chat,
  surface = "chat",
}: {
  chat: ChatRows;
  surface?: RouteSurface;
}) {
  const choice = choiceOf(useModelRegistry(), surface);
  const pin = surface === "voice" ? pinVoiceModel : pinChatModel;
  const usable = useMemo(() => chat.rows.filter((r) => r.entry.usable), [chat.rows]);
  const groups = useMemo(() => {
    const byId = new Map(usable.map((r) => [r.row.id, r] as const));
    const g = groupByPrefs(
      usable.map((r) => ({ id: r.row.id })),
      chat.prefs,
      RECENT_ANY,
    );
    const pick = (list: { id: string }[]) => list.map((x) => byId.get(x.id)!).filter(Boolean);
    const rest = pick(g.rest);
    return {
      favourites: pick(g.favourites),
      recent: pick(g.recent),
      local: rest.filter((r) => r.entry.model.type === "local"),
      cloud: rest.filter((r) => r.entry.model.type === "cloud"),
    };
  }, [usable, chat.prefs]);

  const automatic = choice.mode === "auto" && choice.ids.length === 0;
  const section = (label: string, rows: typeof usable) =>
    rows.length ? (
      <div key={label} data-change-group={label}>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-note-sm uppercase text-muted-foreground">
          {label}
        </DropdownMenuLabel>
        {rows.slice(0, GROUP_LIMIT).map(({ row }) => (
          <DropdownMenuItem key={row.id} onSelect={() => void pin(row.id, row.name)}>
            <span className="truncate">{row.name}</span>
            <span className="ml-auto shrink-0 pl-3 text-meta-sm text-muted-foreground">
              {row.chips.place.label}
              {(surface === "chat" ? row.inUse : choice.ids.includes(row.id)) ? " - in use" : ""}
            </span>
          </DropdownMenuItem>
        ))}
        {rows.length > GROUP_LIMIT ? (
          <p className="px-2 py-1 text-meta-sm text-muted-foreground">
            {rows.length - GROUP_LIMIT} more in the list below.
          </p>
        ) : null}
      </div>
    ) : null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={surface === "voice" ? "Change model for voice" : "Change model"}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Change model
          <ChevronDown aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-72 overflow-y-auto">
        <DropdownMenuItem onSelect={() => void chooseAutomatic(surface)}>
          <Check
            className={automatic ? "mr-2 size-4" : "mr-2 size-4 opacity-0"}
            aria-hidden="true"
          />
          <span className="truncate">Automatic (recommended)</span>
        </DropdownMenuItem>
        {section("Favourites", groups.favourites)}
        {section("Recent", groups.recent)}
        {section("This PC", groups.local)}
        {section("Cloud", groups.cloud)}
        {usable.length === 0 ? (
          <p className="px-2 py-2 text-meta text-muted-foreground">
            No chat model is ready yet. Get a local model or connect a provider.
          </p>
        ) : (
          <p className="px-2 pb-1 pt-2 text-meta-sm text-muted-foreground">
            Picking a model switches {surface} to Manual. Privacy and billing rules still apply.
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
