/** Everything FRIDAY remembers in one list: search it, narrow it, pin, open or forget a record, or many at once. */
import { useMemo, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { toast } from "sonner";
import { Archive, Check, Database, Pin, SearchX, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DataTable, EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { BulkBar, type BulkAction } from "@/components/friday/capability/BulkBar";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { askConfirm } from "@/lib/friday/ask-owner";
import { MEMORY_ADDRESS, type MemoryStatus } from "@/lib/friday/memory-sections";
import { memory, memoryTiers } from "@/lib/friday/self/memory-engine";
import { useMemory } from "@/lib/friday/self/use-self";
import { useBrain } from "@/lib/friday/use-brain";
import { relative } from "../brain/brain-words";
import { forgetOne } from "./forget-one";
import { MemorySheet } from "./MemorySheet";
import {
  forgetRow,
  hasMemoryStatus,
  memoryRows,
  pinRow,
  QUICK,
  searchRows,
  sortRows,
  type MemoryRow,
  type MemorySort,
} from "./memory-rows";

const STATUS_LABEL: Record<MemoryStatus, string> = {
  all: "All",
  pinned: "Pinned",
  unverified: "To verify",
  contradiction: "Contradictions",
  archived: "Archived",
};

export function MemoriesSection() {
  const navigate = useNavigate();
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const address = MEMORY_ADDRESS.parse(raw);
  const status: MemoryStatus = address.status ?? "all";
  const { items } = useMemory();
  const records = useBrain().memory;
  const [query, setQuery] = useState("");
  const [place, setPlace] = useState("all");
  const [kind, setKind] = useState("all");
  const [sort, setSort] = useState<MemorySort>("newest");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const searchRef = useRef<HTMLInputElement>(null);

  const go = (to: { status?: MemoryStatus; item?: string }) =>
    void navigate({
      to: MEMORY_ADDRESS.path,
      search: MEMORY_ADDRESS.link({
        section: "memories",
        ...(status === "all" ? {} : { status }),
        ...to,
      }).search as never,
      resetScroll: false,
    });
  const openItem = (id?: string) => go(id ? { item: id } : {});

  const rows = useMemo(() => memoryRows(items, records), [items, records]);
  const kinds = [...new Set(rows.map((row) => row.kind).filter(Boolean))].sort();
  const found = useMemo(
    () =>
      searchRows(
        rows.filter(
          (row) =>
            (place === "all" || row.place === place) && (kind === "all" || row.kind === kind),
        ),
        query,
        items,
      ),
    [rows, place, kind, query, items],
  );
  const matching = found.filter((row) => hasMemoryStatus(row, status));
  // A search ranks by itself; the sort orders the plain list.
  const shown = query.trim() ? matching : sortRows(matching, sort);
  const picked = rows.filter((row) => ticked.has(row.id));
  const loose = picked.filter((row) => !row.pinned);
  const filtered = query.trim() !== "" || status !== "all" || place !== "all" || kind !== "all";
  const open = rows.find((row) => row.id === address.item);
  const clear = () => {
    setQuery("");
    setPlace("all");
    setKind("all");
    go({ status: "all" });
  };
  const done = (text: string) => {
    setTicked(new Set());
    toast.success(text);
  };

  const forgetMany = async () => {
    const yes = await askConfirm({
      title: `Forget ${loose.length} record${loose.length === 1 ? "" : "s"} everywhere?`,
      lines: [
        ...loose.slice(0, 4).map((row) => row.title),
        ...(loose.length > 4 ? [`and ${loose.length - 4} more`] : []),
        ...(loose.length < picked.length
          ? [`${picked.length - loose.length} pinned one(s) stay.`]
          : []),
        "They leave every store, the index and the saved copies. This cannot be undone.",
      ],
      confirmLabel: "Forget",
      destructive: true,
    });
    if (!yes) return;
    for (const row of loose) forgetRow(row);
    done(`${loose.length} forgotten`);
  };
  const actions: BulkAction[] = [
    {
      key: "pin",
      label: "Pin",
      icon: Pin,
      ticked: true,
      title: "Pinned records are never dropped",
      run: () => {
        const rowsToPin = picked.filter((row) => !row.pinned);
        rowsToPin.forEach(pinRow);
        done(rowsToPin.length ? `${rowsToPin.length} pinned` : "They were pinned already");
      },
    },
    {
      key: "verify",
      label: "Mark verified",
      icon: Check,
      ticked: true,
      run: () => {
        const open = picked.filter((row) => row.item && !row.verified);
        for (const row of open) memory.update(row.id, { verified: true });
        done(open.length ? `${open.length} marked as right` : "Nothing was left to verify");
      },
    },
    {
      key: "archive",
      label: "Archive",
      icon: Archive,
      ticked: true,
      title: "Kept, but left out of answers",
      run: () => {
        const live = picked.filter((row) => row.item && row.item.tier !== "archived");
        for (const row of live) memory.archive(row.id);
        done(live.length ? `${live.length} archived` : "Nothing of these can be archived");
      },
    },
    {
      key: "forget",
      label: "Forget",
      icon: Trash2,
      ticked: true,
      ...(picked.length && !loose.length ? { waits: "Pinned records stay: unpin them first" } : {}),
      run: () => void forgetMany(),
    },
  ];

  return (
    <HudPanel
      title="Memories"
      icon={Database}
      hint={`${shown.length} of ${rows.length}`}
      className="overflow-visible"
    >
      {rows.length ? (
        <>
          <CapabilityToolbar
            search={{
              value: query,
              onChange: setQuery,
              label: "Search memory",
              placeholder: "Search files, chats, tasks, lessons and saved facts",
            }}
            searchRef={searchRef}
            selects={[
              {
                label: "Kept in",
                value: place,
                options: [
                  { key: "all", label: "Every store" },
                  ...memoryTiers.map((tier) => ({
                    key: tier.label,
                    label: `${tier.label} (${rows.filter((row) => row.place === tier.label).length})`,
                  })),
                  {
                    key: QUICK,
                    label: `${QUICK} (${rows.filter((row) => row.place === QUICK).length})`,
                  },
                ],
                onChange: setPlace,
              },
              {
                label: "Kind",
                value: kind,
                options: [
                  { key: "all", label: "Every kind" },
                  ...kinds.map((key) => ({ key, label: key })),
                ],
                onChange: setKind,
              },
              {
                label: "Sort",
                value: sort,
                options: [
                  { key: "newest", label: "Newest" },
                  { key: "used", label: "Most used" },
                  { key: "title", label: "Name" },
                ],
                onChange: (key) => setSort(key as MemorySort),
              },
            ]}
            status={{
              value: status,
              onChange: (key) => go({ status: key as MemoryStatus }),
              tabs: MEMORY_ADDRESS.statuses.map((key) => ({
                key,
                label: `${STATUS_LABEL[key]} (${found.filter((row) => hasMemoryStatus(row, key)).length})`,
              })),
            }}
            filtered={filtered}
            onClear={clear}
          />
          <BulkBar
            label="Memories in bulk"
            shown={shown.length}
            selected={picked.length}
            hidden={picked.filter((row) => !shown.includes(row)).length}
            allShownSelected={shown.length > 0 && shown.every((row) => ticked.has(row.id))}
            onSelectShown={(checked) =>
              setTicked((was) => {
                const now = new Set(was);
                for (const row of shown)
                  if (checked) now.add(row.id);
                  else now.delete(row.id);
                return now;
              })
            }
            onClearSelection={() => setTicked(new Set())}
            actions={actions}
            busy={null}
            disabled={false}
          />
        </>
      ) : null}
      {address.item && !open ? (
        <p role="status" className="mt-2 text-xs text-warning">
          The memory this link opens is gone.
        </p>
      ) : null}
      {shown.length ? (
        <DataTable
          pinLast
          step={20}
          columns={["", "Memory", "Kept in", "Used", "Changed", "Do"]}
          rowKey={(index) => shown[index]!.id}
          rows={shown.map((row) => [
            <Checkbox
              key="t"
              checked={ticked.has(row.id)}
              aria-label={`Select ${row.title}`}
              onCheckedChange={(next) =>
                setTicked((was) => {
                  const now = new Set(was);
                  if (next === true) now.add(row.id);
                  else now.delete(row.id);
                  return now;
                })
              }
            />,
            <button
              key="m"
              type="button"
              title={`Open ${row.title}`}
              className="flex min-w-[15rem] max-w-[34rem] flex-col gap-0.5 whitespace-normal text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring 2xl:max-w-[52rem]"
              onClick={() => openItem(row.id)}
            >
              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-foreground">
                {row.pinned ? <Pin className="size-3.5 shrink-0 text-primary" /> : null}
                <span className="min-w-0 break-words">{row.title}</span>
                {row.contradiction ? <StatusPill label="contradiction" tone="warning" /> : null}
                {row.verified ? <StatusPill label="verified" tone="accent" /> : null}
              </span>
              <span className="line-clamp-2 break-words text-note text-muted-foreground">
                {row.sensitive ? "Private: its words stay in the vault." : row.text}
              </span>
            </button>,
            <span key="p" className="flex flex-col gap-0.5">
              <span className="text-xs text-foreground">{row.place}</span>
              <span className="text-note text-muted-foreground">{row.kind}</span>
            </span>,
            <span key="u" className="font-mono text-xs text-foreground">
              {row.item ? `${row.uses}×` : "—"}
            </span>,
            <span key="a" className="text-note text-muted-foreground">
              {relative(row.at)}
            </span>,
            <span key="d" className="flex gap-1">
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                aria-label={`${row.pinned ? "Unpin" : "Pin"} ${row.title}`}
                onClick={() => pinRow(row)}
              >
                {row.pinned ? "Unpin" : "Pin"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                aria-label={`Open ${row.title}`}
                onClick={() => openItem(row.id)}
              >
                {row.item && !row.sensitive ? "Edit" : "Open"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className={`${SMALL_BUTTON} text-destructive`}
                aria-label={`Forget ${row.title}`}
                title="Forget this record everywhere"
                onClick={() => void forgetOne(row)}
              >
                <Trash2 className="size-3" />
              </Button>
            </span>,
          ])}
        />
      ) : rows.length ? (
        <EmptyState
          className="mt-3"
          icon={SearchX}
          title="No record matches"
          hint="Change the search, or clear the filters."
          action={
            <Button size="sm" variant="outline" onClick={clear}>
              Clear filters
            </Button>
          }
        />
      ) : (
        <EmptyState
          icon={Database}
          title="Nothing remembered yet"
          hint="FRIDAY keeps what matters as you talk. You can also teach her something now."
          action={
            <Button
              size="sm"
              onClick={() =>
                void navigate({
                  to: MEMORY_ADDRESS.path,
                  search: MEMORY_ADDRESS.link({ section: "teach" }).search as never,
                })
              }
            >
              Teach her something
            </Button>
          }
        />
      )}
      {open ? (
        <MemorySheet
          key={open.id}
          row={open}
          onForget={forgetOne}
          onOpen={openItem}
          onClose={() => openItem()}
        />
      ) : null}
    </HudPanel>
  );
}
