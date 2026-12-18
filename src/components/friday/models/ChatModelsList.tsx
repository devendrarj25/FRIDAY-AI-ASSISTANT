import { useMemo, useState } from "react";
import { Download, KeyRound, Lock, Search, Star, History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { EmptyState, FilterTabs, HudPanel, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { primaryKindFor } from "@/lib/friday/model-row-data";
import { modelRegistry } from "@/lib/friday/model-registry";
import { toggleMultiPick } from "@/lib/friday/model-modes";
import {
  filterChatList,
  hiddenByRulesLine,
  selectionForMode,
  type CostFilter,
  type PlaceFilter,
} from "@/lib/friday/models-chat";
import { groupByPrefs, modelsPrefs, RECENT_ANY } from "@/lib/friday/models-prefs";
import { ModelRow, ModelRowList, type RowMenuItem, type RowSelection } from "./ModelRow";
import { useModelsJump } from "./use-models-jump";
import { useModelsPage } from "./use-models-page";
import { pinChatModel } from "./chat/chat-actions";
import { SameSetting } from "./chat/chat-bits";
import { MultiBar } from "./chat/MultiBar";
import { useChatRows, type ChatRow } from "./chat/use-chat-rows";
import { useChatSelection } from "./chat/use-chat-selection";

/** Rows drawn at first; "Show more" adds the same number again. */
const PAGE = 40;

/** A chat row offers only Details and Hide: managing a model belongs to the Local and Cloud tabs. */
const CHAT_MENU: readonly RowMenuItem[] = [{ id: "details" }, { id: "hide" }];

const PLACES = [
  { key: "all", label: "All sources" },
  { key: "local", label: "Local" },
  { key: "cloud", label: "Cloud" },
];
const COSTS = [
  { key: "all", label: "All" },
  { key: "free", label: "Free" },
];

type Group = {
  key: string;
  label: string;
  icon: "fav" | "recent" | null;
  rows: ChatRow[];
  /** The rows drawn now: the first `limit` rows across the groups, in order. */
  visible: ChatRow[];
};

/**
 * Block "usable" (Chat > Daily): the ONE list of chat models the router can use now, after the privacy and billing
 * rules. Rows only select: the radio pins one model in Manual, the checkbox picks several in Multi, and every other mode
 * shows a plain list with "In use" markers. Managing a model (download, delete, keep loaded) stays in the Local and
 * Cloud tabs. Models the billing firewall hides are only counted in the footer: no teaser rows.
 */
export function ChatModelsList() {
  const { registry, state } = useModelsPage();
  const jump = useModelsJump();
  const selection = useChatSelection();
  const chat = useChatRows(selection);
  const [query, setQuery] = useState("");
  const [place, setPlace] = useState<PlaceFilter>("all");
  const [cost, setCost] = useState<CostFilter>("all");
  const [limit, setLimit] = useState(PAGE);
  const kind = selectionForMode(registry.routeMode);
  const { list, prefs } = chat;

  const view = useMemo(() => {
    const byId = new Map(chat.rows.map((r) => [r.row.id, r] as const));
    const filtered = filterChatList(
      chat.rows.map((r) => r.entry),
      { query, place, cost },
    ).map((entry) => byId.get(entry.model.id)!);
    // A picked or pinned model is never hidden from its own list, so the owner can always see and change it.
    const listPrefs = {
      ...prefs,
      hidden: prefs.hidden.filter((id) => !registry.selected.includes(id)),
    };
    const grouped = groupByPrefs(
      filtered.map((r) => ({ id: r.row.id })),
      listPrefs,
      RECENT_ANY,
    );
    const pick = (ids: { id: string }[]) => ids.map((x) => byId.get(x.id)!).filter(Boolean);
    const allHidden = groupByPrefs(
      chat.rows.map((r) => ({ id: r.row.id })),
      listPrefs,
      RECENT_ANY,
    ).hidden.length;
    const groups: Group[] = [
      { key: "favourites", label: "Favourites", icon: "fav", rows: pick(grouped.favourites) },
      { key: "recent", label: "Recent", icon: "recent", rows: pick(grouped.recent) },
      { key: "rest", label: "More models", icon: null, rows: pick(grouped.rest) },
    ]
      .filter((g) => g.rows.length > 0)
      .map((g) => ({ ...g, visible: [] as ChatRow[] })) as Group[];
    let left = limit;
    for (const group of groups) {
      group.visible = group.rows.slice(0, Math.max(0, left));
      left -= group.visible.length;
    }
    return { groups, total: filtered.length, allHidden };
  }, [chat.rows, prefs, query, place, cost, registry.selected, limit]);

  const selectionFor = (r: ChatRow): RowSelection => {
    const id = r.row.id;
    const checked = registry.selected.includes(id);
    if (kind === "radio") {
      return r.entry.usable || registry.selected[0] === id
        ? {
            variant: "radio",
            groupName: "chat-pin",
            checked: registry.selected[0] === id,
            onSelect: () => void pinChatModel(id, r.row.name),
          }
        : { variant: "none" };
    }
    if (kind === "checkbox") {
      return {
        variant: "checkbox",
        checked,
        onCheckedChange: () => void toggleMultiPick(id),
        // A model that cannot answer cannot be added, but one already picked can always be taken off.
        ...(!r.entry.usable && !checked ? { disabled: true, reason: r.entry.reason } : {}),
      };
    }
    return { variant: "none" };
  };

  const primaryFor = (r: ChatRow) => {
    if (kind !== "none") return null;
    const primaryKind = primaryKindFor(r.row.chips);
    if (primaryKind === "connect") {
      return {
        kind: primaryKind,
        onClick: () => jump({ section: "cloud", open: "connect" }),
      } as const;
    }
    return {
      kind: "use",
      onClick: () => pinChatModel(r.row.id, r.row.name),
      ...(r.entry.usable ? {} : { disabled: true, reason: r.entry.reason }),
    } as const;
  };

  const read = registry.at > 0;
  const hiddenLine = hiddenByRulesLine(list.hidden);

  const body = !read ? (
    registry.error ? (
      <ErrorState
        title="The model list could not be read"
        error={registry.error}
        onRetry={() => void modelRegistry.refresh(true)}
      />
    ) : registry.loading ? (
      <LoadingState label="Reading your models..." rows={3} />
    ) : (
      <EmptyState
        title={
          state.bridge === "desktop"
            ? "No model list has been read yet."
            : "The desktop app is not connected."
        }
        hint="Chat models appear here once the desktop app reads them. Your choices are saved meanwhile."
      />
    )
  ) : list.usableCount === 0 && list.entries.length === 0 ? (
    <EmptyState
      title="No chat model is ready yet."
      hint="Get a model on this PC, or connect a cloud provider with your own key."
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => jump({ section: "local", open: "get" })}
          >
            Get a local model
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => jump({ section: "cloud", open: "connect" })}
          >
            Connect a provider
          </Button>
        </div>
      }
    />
  ) : view.total === 0 ? (
    <EmptyState
      title="No model matches."
      hint="Clear the search or the Place and Cost filters to see the rest."
    />
  ) : (
    <ModelRowList label="Chat models you can use" hasSelection={kind !== "none"}>
      {view.groups.map((group) => {
        const rows = group.visible;
        if (rows.length === 0) return null;
        const showHeader = view.groups.length > 1 || group.key !== "rest";
        return [
          showHeader ? (
            <li
              key={`${group.key}-head`}
              role="presentation"
              data-chat-group={group.key}
              className="flex items-center gap-2 px-2 pb-1 pt-3 text-meta text-primary/80"
            >
              {group.icon === "fav" ? (
                <Star className="size-3.5" aria-hidden="true" />
              ) : group.icon === "recent" ? (
                <History className="size-3.5" aria-hidden="true" />
              ) : null}
              {group.label} ({group.rows.length})
              <span aria-hidden="true" className="h-px flex-1 bg-primary/15" />
            </li>
          ) : null,
          ...rows.map((r) => (
            <ModelRow
              key={r.row.id}
              row={r.row}
              selection={selectionFor(r)}
              primary={primaryFor(r)}
              menu={CHAT_MENU}
            />
          )),
        ];
      })}
    </ModelRowList>
  );

  return (
    <HudPanel
      title="Chat models you can use"
      {...(read ? { hint: `${list.usableCount} usable now, after privacy and billing rules` } : {})}
      bodyClassName="@container space-y-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-chat-toolbar="">
        <div className="relative min-w-[12rem] max-w-sm flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(PAGE);
            }}
            placeholder="Search models..."
            aria-label="Search chat models"
            className="h-8 pl-8 text-sm"
          />
        </div>
        <div className="flex items-center gap-2 text-meta text-muted-foreground">
          <span>Place</span>
          <FilterTabs
            tabs={PLACES}
            value={place}
            onChange={(key) => {
              setPlace(key as PlaceFilter);
              setLimit(PAGE);
            }}
          />
        </div>
        <div className="flex items-center gap-2 text-meta text-muted-foreground">
          <span>Cost</span>
          <FilterTabs
            tabs={COSTS}
            value={cost}
            onChange={(key) => {
              setCost(key as CostFilter);
              setLimit(PAGE);
            }}
          />
        </div>
        <label className="flex items-center gap-2 text-meta text-muted-foreground">
          <span>Show every catalog model</span>
          <Switch
            checked={registry.showAll}
            onCheckedChange={(next) => modelRegistry.setShowAll(next)}
            aria-label="Show every catalog model"
          />
        </label>
        <SameSetting where="the chat dock menu" />
      </div>

      {read && kind === "checkbox" ? <MultiBar /> : null}
      {read && kind === "radio" ? (
        <p data-list-caption="" className="text-meta text-muted-foreground">
          Pick one model. It answers every turn; the fallback policy in Answering chat now says what
          may follow it.
        </p>
      ) : null}
      {read && kind === "none" ? (
        <p data-list-caption="" className="text-meta text-muted-foreground">
          {registry.routeMode === "auto"
            ? "FRIDAY chooses the model. Use pins a model and switches chat to Manual."
            : "The mode above decides which of these answer. Use pins a model and switches chat to Manual."}
        </p>
      ) : null}

      {body}

      {read ? (
        <div className="space-y-2 border-t border-primary/15 pt-3" data-chat-footer="">
          {hiddenLine ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground">
              <Lock className="size-3.5 shrink-0" aria-hidden="true" />
              <span data-hidden-by-rules={list.hidden.total}>{hiddenLine}</span>
              <Button
                size="sm"
                variant="link"
                className="h-auto p-0"
                onClick={() => jump({ section: "limits", open: "billing" })}
              >
                Open Limits
              </Button>
            </p>
          ) : null}
          {view.allHidden > 0 ? (
            <p className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
              <span data-hidden-by-you={view.allHidden}>{view.allHidden} hidden by you.</span>
              <Button
                size="sm"
                variant="link"
                className="h-auto p-0"
                onClick={() => modelsPrefs.showAllHidden()}
              >
                Show them again
              </Button>
            </p>
          ) : null}
          {prefs.favourites.length === 0 && list.entries.length > 0 ? (
            <p className="text-meta-sm text-muted-foreground">
              No favourites yet. Press the star on any model.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => jump({ section: "local", open: "get" })}
            >
              <Download aria-hidden="true" />
              Get more local models
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => jump({ section: "cloud", open: "connect" })}
            >
              <KeyRound aria-hidden="true" />
              Connect a cloud provider
            </Button>
            {view.total > limit ? (
              <Button size="sm" variant="ghost" onClick={() => setLimit((n) => n + PAGE)}>
                Show more
              </Button>
            ) : null}
            <span role="status" className="ml-auto text-meta text-muted-foreground">
              Showing {Math.min(limit, view.total)} of {view.total}
            </span>
          </div>
        </div>
      ) : null}
    </HudPanel>
  );
}
