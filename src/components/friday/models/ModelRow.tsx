import {
  createContext,
  memo,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronDown,
  Cpu,
  ExternalLink,
  EyeOff,
  FlaskConical,
  Gauge,
  Info,
  Pin,
  Play,
  RefreshCw,
  Square,
  Star,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { StatusPill } from "@/components/friday/ui";
import {
  MORE_ACTION_LABELS,
  PRIMARY_LABELS,
  orderMoreActions,
  type ModelRowData,
  type MoreActionId,
  type RowPrimaryKind,
} from "@/lib/friday/model-row-data";
import { modelsPrefs } from "@/lib/friday/models-prefs";
import { cn } from "@/lib/utils";
import { CHIP_ICONS, ModelChipPill } from "./ModelChipPill";
import { ModelDetailsSheet, type DetailAction } from "./ModelDetailsSheet";

/* ------------------------------------------------------------------- props */

/**
 * How a row is picked. `none`: the row is only shown (the primary button, if any, acts). `radio`: one model is pinned
 * (Manual mode). `checkbox`: several models are picked (Multi mode). The radio and the checkbox are the row's own
 * native controls, named "Pin {name}" and "Include {name}".
 */
export type RowSelection =
  | { variant: "none" }
  | { variant: "radio"; groupName: string; checked: boolean; onSelect: () => void }
  | {
      variant: "checkbox";
      checked: boolean;
      onCheckedChange: (checked: boolean) => void;
      disabled?: boolean;
      /** Why the box is disabled (for example the strategy's maximum is reached). */
      reason?: string;
    };

/** The row's one primary button. `Use`, `Download`, `Update`, `Load` or `Connect`; the row says "In use" itself. */
export type RowPrimary = {
  kind: RowPrimaryKind;
  /** May return a promise: the button shows a pending state until it settles. */
  onClick: () => void | Promise<unknown>;
  disabled?: boolean;
  /** Why it is disabled: shown as the button's tooltip and read out with the row. */
  reason?: string;
};

/**
 * One item of the More menu. A tab lists only the items it owns, so Chat rows carry `details` and `hide` and Local
 * rows carry the management items: the same action is never offered twice.
 *  - `details` opens the drawer (nothing to pass); `hide` hides the model from the pickers unless `onSelect` is given.
 *  - `test`: the callback may return a sentence (a result), which the row shows under it.
 *  - `delete` always asks first.
 *  - `official-source` is a link (`href`).
 *  - `keep-loaded` is a toggle: pass `checked`.
 *  - `runner` moves the model to another runner that can take it: pass the label with its name.
 */
export type RowMenuItem = {
  id: MoreActionId;
  onSelect?: () => void | string | Promise<void | string>;
  href?: string;
  disabled?: boolean;
  reason?: string;
  checked?: boolean;
  /** Replaces the default label ("Release" for a kept model, for example). */
  label?: string;
  /** `delete` only: one more line of its question. */
  ask?: string;
};

export type ModelRowProps = {
  row: ModelRowData;
  selection?: RowSelection;
  primary?: RowPrimary | null;
  menu?: readonly RowMenuItem[];
  /** Show the favourite star (default true). It writes `friday.models.prefs.v1`, never a firewall. */
  favourite?: boolean;
  /** A group of rows reads "model, place, cost, fit, state" in columns when the list is wide. */
  className?: string;
};

/* ------------------------------------------------------------- the list shell */

const ListColumns = createContext(false);
/** A reason line the whole list says once above its rows, so a row does not repeat it. */
const SharedReason = createContext("");

/**
 * The container of a group of rows: a `list` with the column header. Rows are two lines in a narrow window and one
 * line (model, place, cost, fit, state, buttons) when the container is wide. Several lists on a page each get their own.
 */
export function ModelRowList({
  label,
  hasSelection = false,
  header = true,
  sharedReason = "",
  children,
  className,
}: {
  label: string;
  /** A radio or checkbox column is in front of the rows. */
  hasSelection?: boolean;
  /** Draw the column header (wide containers only). */
  header?: boolean;
  /** One reason every row would repeat: printed once above the list and left off the rows. */
  sharedReason?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <ListColumns.Provider value={hasSelection}>
      <SharedReason.Provider value={sharedReason}>
        <div className={cn("@container", className)}>
          {sharedReason ? (
            <p className="mb-1.5 text-meta-sm text-muted-foreground">{sharedReason}</p>
          ) : null}
          {header ? (
            <div
              aria-hidden="true"
              className={cn(
                "label-xs hidden gap-x-3 border-b border-primary/15 px-2 pb-1.5 text-primary/70 @5xl:grid",
                hasSelection ? GRID_WITH_SELECT : GRID_PLAIN,
              )}
            >
              {hasSelection ? <span /> : null}
              <span />
              <span>Model</span>
              <span>Place</span>
              <span>Cost</span>
              <span>Fit</span>
              <span>State</span>
              <span />
            </div>
          ) : null}
          <ul aria-label={label} className="divide-y divide-border/60">
            {children}
          </ul>
        </div>
      </SharedReason.Provider>
    </ListColumns.Provider>
  );
}

const GRID_PLAIN = "@5xl:grid-cols-[1.75rem_minmax(0,1fr)_6.5rem_9.5rem_7.5rem_12rem_11rem]";
const GRID_WITH_SELECT =
  "@5xl:grid-cols-[1.5rem_1.75rem_minmax(0,1fr)_6.5rem_9.5rem_7.5rem_12rem_11rem]";

/* --------------------------------------------------------------- favourite */

/** The favourite star. It re-renders only when this one model's star changes. */
export function FavouriteStar({ id, name }: { id: string; name: string }) {
  const on = useSyncExternalStore(
    modelsPrefs.subscribe,
    () => modelsPrefs.isFavourite(id),
    () => false,
  );
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${on ? "Remove from favourites" : "Add to favourites"}: ${name}`}
      title={on ? "Favourite: press to remove" : "Press the star to keep it near the top"}
      onClick={() => modelsPrefs.toggleFavourite(id)}
      className="friday-btn grid size-7 shrink-0 place-items-center rounded-ctl text-muted-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <Star className={cn("size-4", on && "fill-warning text-warning")} aria-hidden="true" />
    </button>
  );
}

/* --------------------------------------------------------------------- row */

const MENU_ICONS: Record<MoreActionId, LucideIcon> = {
  test: FlaskConical,
  details: Info,
  load: Play,
  unload: Square,
  "keep-loaded": Pin,
  runner: Cpu,
  "retry-runner": RefreshCw,
  benchmark: Gauge,
  "official-source": ExternalLink,
  hide: EyeOff,
  delete: Trash2,
};

/** The items a tab asked for, in the menu's own order, with the default behaviour of `hide` filled in. */
function resolveMenu(menu: readonly RowMenuItem[] | undefined) {
  return orderMoreActions(menu ?? []);
}

/**
 * One model, one row, in every list of the Models page: favourite star, name with its capability words, the place,
 * cost, fit and state chips (icon and words, never color alone), the reason line when it cannot answer, the primary
 * button (Use, Download, Update, Load, Connect) and a More menu with text labels. A tab passes only the actions it owns,
 * so the Chat list selects and pins while the Local and Cloud lists manage, and no action has two homes. The row draws
 * and calls back: it never selects a model for the router itself, and Hide and the star write only the page's own
 * preferences. Memoised, with no timer of its own.
 */
function ModelRowImpl({
  row,
  selection = { variant: "none" },
  primary = null,
  menu,
  favourite = true,
  className,
}: ModelRowProps) {
  const hasSelectColumn = useContext(ListColumns);
  const sharedReason = useContext(SharedReason);
  const reasonId = useId();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [note, setNote] = useState("");
  // The drawer and the delete dialog open from a menu item, so focus goes back to the More button by hand.
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const backToMore = () => window.setTimeout(() => moreButton.current?.focus(), 0);
  const items = useMemo(() => resolveMenu(menu), [menu]);
  const { chips } = row;

  const run = useCallback(
    async (item: RowMenuItem) => {
      if (item.id === "details") {
        setDetailsOpen(true);
        return;
      }
      if (item.id === "delete") {
        setConfirmOpen(true);
        return;
      }
      if (item.id === "hide" && !item.onSelect) {
        modelsPrefs.setHidden(row.id, true);
        return;
      }
      try {
        const result = await item.onSelect?.();
        if (typeof result === "string" && result) setNote(result);
      } catch (error) {
        setNote(error instanceof Error ? error.message : String(error));
      }
    },
    [row.id],
  );

  const labelOf = (item: RowMenuItem) => item.label ?? MORE_ACTION_LABELS[item.id];
  const deleteAsk = items.find((item) => item.id === "delete")?.ask;

  const detailActions: DetailAction[] = items
    .filter((item) => item.id !== "details")
    .map((item) => {
      const action: DetailAction = {
        id: item.id,
        label: labelOf(item),
        icon: MENU_ICONS[item.id],
        run: () => void run(item),
        ...(item.href ? { href: item.href } : {}),
        ...(item.disabled ? { disabled: true } : {}),
        ...(item.reason ? { reason: item.reason } : {}),
        ...(item.id === "keep-loaded" ? { pressed: item.checked === true } : {}),
        ...(item.id === "delete" ? { destructive: true } : {}),
      };
      return action;
    });

  const showReason = !chips.usable && chips.reasonLine && chips.reasonLine !== sharedReason;
  const StateIcon = CHIP_ICONS[chips.state.icon];
  const name = row.name;
  const primaryLabel = row.inUse ? "In use" : primary ? PRIMARY_LABELS[primary.kind] : "";

  return (
    <li
      data-model-row={row.id}
      className={cn(
        "grid items-center gap-x-3 gap-y-1.5 px-2 py-2.5",
        hasSelectColumn
          ? cn("grid-cols-[1.5rem_1.75rem_minmax(0,1fr)_auto]", GRID_WITH_SELECT)
          : cn("grid-cols-[1.75rem_minmax(0,1fr)_auto]", GRID_PLAIN),
        className,
      )}
    >
      {hasSelectColumn ? (
        <span className="grid size-6 place-items-center">
          {selection.variant === "radio" ? (
            <input
              type="radio"
              name={selection.groupName}
              checked={selection.checked}
              aria-label={`Pin ${name}`}
              title="Pin this model for chat (Manual mode)"
              onChange={selection.onSelect}
              className="size-4 cursor-pointer accent-[var(--color-primary)]"
            />
          ) : selection.variant === "checkbox" ? (
            <Checkbox
              checked={selection.checked}
              disabled={selection.disabled === true}
              aria-label={`Include ${name}`}
              title={selection.reason}
              onCheckedChange={(next) => selection.onCheckedChange(next === true)}
            />
          ) : null}
        </span>
      ) : null}

      <span className="grid place-items-center">
        {favourite ? <FavouriteStar id={row.id} name={name} /> : null}
      </span>

      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="max-w-full truncate font-medium" title={name}>
            {name}
          </span>
          {row.words.map((word) => (
            <span key={word} className="model-chip shrink-0">
              <StatusPill label={word} tone="muted" />
            </span>
          ))}
        </div>
        {row.hint ? (
          <p className="truncate text-meta-sm text-muted-foreground" title={row.hint}>
            {row.hint}
          </p>
        ) : null}
      </div>

      <div
        className={cn(
          "flex shrink-0 items-center justify-end gap-1.5 @5xl:row-start-1",
          // Pinned to the last column of the first row, so a reason or note line below never pushes it to a new row.
          hasSelectColumn ? "@5xl:col-start-8" : "@5xl:col-start-7",
        )}
      >
        {row.inUse ? (
          <span
            data-in-use=""
            className={cn(
              buttonVariants({ size: "sm", variant: "outline" }),
              "pointer-events-none text-accent",
            )}
          >
            <Check aria-hidden="true" />
            {primaryLabel}
            <span className="sr-only">: {name}</span>
          </span>
        ) : primary ? (
          <Button
            size="sm"
            variant="outline"
            disabled={primary.disabled === true}
            title={primary.reason}
            aria-describedby={primary.disabled && showReason ? reasonId : undefined}
            aria-label={`${primaryLabel}: ${name}`}
            data-no-icon=""
            onClick={primary.onClick}
          >
            {primaryLabel}
          </Button>
        ) : null}
        {items.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                ref={moreButton}
                type="button"
                aria-label={`More actions for ${name}`}
                className={buttonVariants({ size: "sm", variant: "ghost" })}
              >
                More
                <ChevronDown aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              {items.map((item) => {
                const Icon = MENU_ICONS[item.id];
                const label = labelOf(item);
                const body = (
                  <>
                    <Icon className="mr-2 size-4" aria-hidden="true" />
                    {label}
                  </>
                );
                if (item.id === "keep-loaded") {
                  return (
                    <DropdownMenuCheckboxItem
                      key={item.id}
                      checked={item.checked === true}
                      disabled={item.disabled === true}
                      title={item.reason}
                      onCheckedChange={() => void run(item)}
                    >
                      {label}
                    </DropdownMenuCheckboxItem>
                  );
                }
                if (item.href) {
                  return (
                    <DropdownMenuItem key={item.id} asChild disabled={item.disabled === true}>
                      <a href={item.href} target="_blank" rel="noreferrer" title={item.reason}>
                        {body}
                      </a>
                    </DropdownMenuItem>
                  );
                }
                return (
                  <DropdownMenuItem
                    key={item.id}
                    disabled={item.disabled === true}
                    title={item.reason}
                    className={item.id === "delete" ? "text-destructive" : undefined}
                    onSelect={() => void run(item)}
                  >
                    {body}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <div
        className={cn(
          "col-span-full flex flex-wrap items-center gap-1.5 @5xl:contents",
          // The narrow layout indents the chips under the name, past the star (and the select box).
          hasSelectColumn ? "pl-14" : "pl-8",
        )}
      >
        <span className="@5xl:justify-self-start">
          <ModelChipPill chip={chips.place} />
        </span>
        <span>
          <ModelChipPill chip={chips.cost} />
        </span>
        <span>
          {chips.fit ? (
            <ModelChipPill chip={chips.fit} />
          ) : (
            <span aria-hidden="true" className="hidden text-muted-foreground @5xl:inline">
              -
            </span>
          )}
        </span>
        <span>
          <ModelChipPill chip={chips.state} />
        </span>
      </div>

      {showReason || note ? (
        <div className={cn("col-span-full space-y-0.5", hasSelectColumn ? "pl-14" : "pl-8")}>
          {showReason ? (
            <p
              id={reasonId}
              data-row-reason=""
              className="flex items-start gap-1.5 text-note text-muted-foreground"
            >
              <StateIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {chips.reasonLine}
            </p>
          ) : null}
          {note ? (
            <p role="status" data-row-note="" className="text-note text-primary">
              {note}
            </p>
          ) : null}
        </div>
      ) : null}

      {items.some((item) => item.id === "details") && detailsOpen ? (
        <ModelDetailsSheet
          detail={row.detail}
          open={detailsOpen}
          onOpenChange={(next) => {
            setDetailsOpen(next);
            if (!next) backToMore();
          }}
          actions={detailActions}
          note={note}
        />
      ) : null}

      {items.some((item) => item.id === "delete") ? (
        <AlertDialog
          open={confirmOpen}
          onOpenChange={(next) => {
            setConfirmOpen(next);
            if (!next) backToMore();
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
              <AlertDialogDescription>
                This removes the model from this PC. You can download it again later. Your chats and
                settings are not touched.
                {deleteAsk ? ` ${deleteAsk}` : ""}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  const item = items.find((entry) => entry.id === "delete");
                  void item?.onSelect?.();
                }}
              >
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </li>
  );
}

export const ModelRow = memo(ModelRowImpl);
