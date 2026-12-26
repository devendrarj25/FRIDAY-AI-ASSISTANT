/** The rule book of FRIDAY: one list in the order she reads it, with the ready-made rules and the test beside it. */
import { useMemo, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Download,
  FlaskConical,
  Library,
  Pencil,
  Plus,
  SearchX,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DataTable,
  EmptyState,
  HudPanel,
  SegmentedControl,
  StatusPill,
} from "@/components/friday/ui";
import { BulkBar, type BulkAction } from "@/components/friday/capability/BulkBar";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { saveTextFile } from "@/components/friday/modules/save-text-file";
import { askConfirm } from "@/lib/friday/ask-owner";
import { identity, inOrder, type IdentityRule } from "@/lib/friday/brain/identity";
import { exportRules, moveRule, readRulesFile, takeRules } from "@/lib/friday/brain/rule-book";
import { scopeLabel } from "@/lib/friday/brain/rule-scope";
import { meaningWords } from "@/lib/friday/brain/tool-phrases";
import { BRAIN_ADDRESS, type RuleViewKey } from "@/lib/friday/brain-sections";
import { usePreferences } from "@/lib/friday/use-preferences";
import { InstructionsSheet } from "./InstructionsSheet";
import { ReadyRules } from "./ReadyRules";
import { isNoteKey, NOTE_KEYS, NOTES } from "./rule-notes";
import { removeRule } from "./remove-rule";
import { RuleSheet } from "./RuleSheet";
import { RuleTest } from "./RuleTest";
import {
  filterRules,
  hasStatus,
  isFiltered,
  NO_FILTER,
  RULE_STATUSES,
  SOURCE_PILL,
  STATE_PILL,
  stateOfRule,
  type RuleStatus,
} from "./rule-view";
import { useIdentity } from "./use-rules";

const VIEWS = [
  { id: "book", label: "Rule book", icon: BookOpen },
  { id: "ready", label: "Ready-made", icon: Library },
  { id: "try", label: "Test a sentence", icon: FlaskConical },
] as const;

const ICON_BUTTON =
  "friday-btn rounded-ctl p-0.5 text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-30 disabled:hover:text-muted-foreground";

export function RulesSection() {
  const navigate = useNavigate();
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const { item, status } = BRAIN_ADDRESS.parse(raw);
  const view: RuleViewKey = status ?? "book";
  const { rules } = useIdentity();
  // The personality notes are a field of Settings: this keeps their row live.
  usePreferences();
  const [filter, setFilter] = useState(NO_FILTER);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [writing, setWriting] = useState<{ replaces?: IdentityRule } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const go = (to: { status?: RuleViewKey; item?: string }) =>
    void navigate({
      to: BRAIN_ADDRESS.path,
      search: BRAIN_ADDRESS.link({ section: "rules", ...to }).search as never,
      resetScroll: false,
    });
  const openItem = (id?: string) =>
    go({ ...(view === "book" ? {} : { status: view }), ...(id ? { item: id } : {}) });

  const order = useMemo(() => inOrder(rules), [rules]);
  const number = useMemo(() => new Map(order.map((rule, index) => [rule.id, index + 1])), [order]);
  const shown = filterRules(order, filter, meaningWords);
  const places = [...new Set(order.map((rule) => scopeLabel(rule.scope)))].sort((a, b) =>
    a === "Everywhere" ? -1 : b === "Everywhere" ? 1 : a.localeCompare(b),
  );
  const filtered = isFiltered(filter);
  const picked = order.filter((rule) => ticked.has(rule.id));
  const pickedOwn = picked.filter((rule) => rule.source !== "seed");
  const on = order.filter((rule) => stateOfRule(rule) === "on");
  const notes = filtered ? [] : NOTE_KEYS;
  const open = item && !isNoteKey(item) ? order.find((rule) => rule.id === item) : undefined;

  const switchAll = (next: boolean) => {
    const rows = picked.filter((rule) => rule.approved && rule.enabled !== next);
    if (!rows.length) {
      toast.info(`Every ticked rule is ${next ? "on" : "off"} already.`);
      return;
    }
    identity.putBack(...rows.map((rule) => ({ ...rule, enabled: next })));
    toast.success(
      `${rows.length} rule${rows.length === 1 ? "" : "s"} switched ${next ? "on" : "off"}`,
      {
        action: { label: "Undo", onClick: () => identity.putBack(...rows) },
      },
    );
  };
  const removeAll = async () => {
    const yes = await askConfirm({
      title: `Remove ${pickedOwn.length} rule${pickedOwn.length === 1 ? "" : "s"}?`,
      lines: [
        ...pickedOwn.slice(0, 4).map((rule) => rule.text),
        ...(pickedOwn.length > 4 ? [`and ${pickedOwn.length - 4} more`] : []),
        ...(pickedOwn.length < picked.length ? ["Built-in rules among them stay."] : []),
      ],
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!yes) return;
    for (const rule of pickedOwn) identity.removeRule(rule.id);
    setTicked(new Set());
    toast.success(`${pickedOwn.length} removed`, {
      action: { label: "Undo", onClick: () => identity.putBack(...pickedOwn) },
    });
  };
  const bulk: BulkAction[] = [
    {
      key: "on",
      label: "Turn on",
      icon: ShieldCheck,
      ticked: true,
      main: true,
      run: () => switchAll(true),
    },
    { key: "off", label: "Turn off", icon: ShieldCheck, ticked: true, run: () => switchAll(false) },
    {
      key: "remove",
      label: "Remove",
      icon: Trash2,
      ticked: true,
      ...(picked.length && !pickedOwn.length ? { waits: "Built-in rules cannot be removed" } : {}),
      run: () => void removeAll(),
    },
    {
      key: "import",
      label: "Import",
      icon: Upload,
      apart: true,
      title: "Rules out of a text, Markdown or rules file. They arrive switched off.",
      run: () => fileRef.current?.click(),
    },
    {
      key: "export",
      label: "Export",
      icon: Download,
      title: "All your rules, and which built-in ones are on, as one file",
      run: () => {
        saveTextFile(
          "friday-rules.json",
          JSON.stringify(exportRules(), null, 2),
          "application/json",
        );
        toast.success("Rules exported to friday-rules.json");
      },
    },
  ];

  const readFile = async (file: File) => {
    const read = readRulesFile(await file.text());
    if (!read.rules.length) {
      toast.error(
        read.left[0] ? `No rule was taken: ${read.left[0].why}` : "There is no rule in that file.",
      );
      return;
    }
    const yes = await askConfirm({
      title: `Take ${read.rules.length} rule${read.rules.length === 1 ? "" : "s"} from ${file.name}?`,
      lines: [
        ...read.rules.slice(0, 5).map((rule) => rule.text),
        ...(read.rules.length > 5 ? [`and ${read.rules.length - 5} more`] : []),
        ...(read.left.length ? [`${read.left.length} left out: ${read.left[0]!.why}`] : []),
        "They arrive switched off. Read them, then switch on what you want.",
      ],
      confirmLabel: "Take them",
    });
    if (!yes) return;
    const { added, known } = takeRules(read.rules);
    if (!added.length) {
      toast.info(`All ${known} are in your book already.`);
      return;
    }
    setFilter({ ...NO_FILTER, status: "off" });
    setTicked(new Set(added.map((rule) => rule.id)));
    toast.success(
      `${added.length} added, switched off${known ? `; ${known} were there already` : ""}`,
      {
        action: {
          label: "Undo",
          onClick: () => added.forEach((rule) => identity.removeRule(rule.id)),
        },
      },
    );
  };

  const table = (
    <DataTable
      pinLast
      step={20}
      columns={["", "No.", "Rule", "Applies to", "State", "Do"]}
      rowKey={(index) => (index < notes.length ? notes[index]! : shown[index - notes.length]!.id)}
      rows={[
        ...notes.map((key) => {
          const text = NOTES[key].read().trim();
          return [
            null,
            <span key="n" className="text-xs text-muted-foreground">
              —
            </span>,
            <span
              key="r"
              className="flex min-w-[15rem] max-w-[36rem] flex-col gap-0.5 whitespace-normal 2xl:max-w-[52rem]"
            >
              <span className="flex flex-wrap items-center gap-2 text-foreground">
                {NOTES[key].title}
                <StatusPill label="Settings" tone="muted" />
              </span>
              <span className="line-clamp-2 break-words text-note text-muted-foreground">
                {text || "Nothing written yet."}
              </span>
            </span>,
            <span key="p" className="text-xs text-muted-foreground">
              Everywhere
            </span>,
            <StatusPill key="s" label={text ? "on" : "empty"} tone={text ? "accent" : "muted"} />,
            <Button
              key="d"
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              aria-label={`Edit ${NOTES[key].title}`}
              onClick={() => openItem(key)}
            >
              <Pencil className="size-3" /> Edit
            </Button>,
          ];
        }),
        ...shown.map((rule) => {
          const at = number.get(rule.id)!;
          const state = stateOfRule(rule);
          return [
            <Checkbox
              key="t"
              checked={ticked.has(rule.id)}
              aria-label={`Select rule ${at}`}
              onCheckedChange={(next) =>
                setTicked((was) => {
                  const now = new Set(was);
                  if (next === true) now.add(rule.id);
                  else now.delete(rule.id);
                  return now;
                })
              }
            />,
            <span key="n" className="flex items-center gap-1">
              <span className="w-5 font-mono text-xs text-muted-foreground">{at}</span>
              {(["up", "down"] as const).map((to) => {
                const end = to === "up" ? at === 1 : at === order.length;
                const Icon = to === "up" ? ArrowUp : ArrowDown;
                return (
                  <button
                    key={to}
                    type="button"
                    className={ICON_BUTTON}
                    disabled={end || filtered}
                    aria-label={`Move rule ${at} ${to}`}
                    title={
                      filtered
                        ? "Clear the filters to change the order"
                        : `Move ${to}: the higher rule wins`
                    }
                    onClick={() => moveRule(rule.id, to)}
                  >
                    <Icon className="size-3.5" />
                  </button>
                );
              })}
            </span>,
            <button
              key="r"
              type="button"
              className="flex min-w-[15rem] max-w-[36rem] flex-col gap-0.5 whitespace-normal text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring 2xl:max-w-[52rem]"
              title={rule.text}
              onClick={() => openItem(rule.id)}
            >
              <span
                className={`line-clamp-2 break-words ${state === "on" ? "text-foreground" : "text-muted-foreground"}`}
              >
                {rule.text}
              </span>
            </button>,
            <span key="p" className="flex max-w-[12rem] flex-col gap-0.5 whitespace-normal">
              <span className="text-xs text-foreground">{scopeLabel(rule.scope)}</span>
              {rule.when === "relevant" ? (
                <span className="text-note text-muted-foreground">when it fits</span>
              ) : null}
            </span>,
            <span key="s" className="flex items-center gap-1">
              <StatusPill {...STATE_PILL[state]} />
              <StatusPill {...SOURCE_PILL[rule.source]} />
            </span>,
            <span key="d" className="flex items-center gap-1">
              {state === "waiting" ? (
                <Button
                  size="sm"
                  className={SMALL_BUTTON}
                  aria-label={`Approve rule ${at}`}
                  onClick={() => {
                    identity.approveRule(rule.id);
                    toast.success("Approved. The rule holds from now on.", {
                      action: { label: "Undo", onClick: () => identity.putBack(rule) },
                    });
                  }}
                >
                  Approve
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`${rule.enabled ? "Turn off" : "Turn on"} rule ${at}`}
                  onClick={() => identity.updateRule(rule.id, { enabled: !rule.enabled })}
                >
                  {rule.enabled ? "Turn off" : "Turn on"}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                aria-label={`${rule.source === "seed" ? "Details of" : "Edit"} rule ${at}`}
                onClick={() => openItem(rule.id)}
              >
                {rule.source === "seed" ? "Details" : "Edit"}
              </Button>
              {rule.source === "seed" ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  className={`${SMALL_BUTTON} text-destructive`}
                  aria-label={`Remove rule ${at}`}
                  title="Remove this rule"
                  onClick={() => void removeRule(rule)}
                >
                  <Trash2 className="size-3" />
                </Button>
              )}
            </span>,
          ];
        }),
      ]}
    />
  );

  return (
    <HudPanel
      title="Rule book"
      icon={BookOpen}
      hint={`${on.length} on of ${order.length} · ${order.filter((rule) => rule.source !== "seed").length} yours`}
      className="overflow-visible"
      actions={
        <Button size="sm" onClick={() => setWriting({})}>
          <Plus className="size-4" /> New rule
        </Button>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <SegmentedControl
          label="Rules view"
          value={view}
          options={VIEWS}
          onChange={(next) => go(next === "book" ? {} : { status: next })}
        />
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {view === "book"
            ? "How FRIDAY works for you, in the order she reads it. Permissions are separate: a rule never gives one."
            : view === "ready"
              ? "Rules worth having. Nothing here is on before you take it."
              : "The same comparison a real request goes through."}
        </p>
      </div>
      {item && !isNoteKey(item) && !open ? (
        <p role="status" className="mb-2 text-xs text-warning">
          The rule this link opens is not in the book any more.
        </p>
      ) : null}
      {view === "ready" ? (
        <ReadyRules onOpen={(id) => go({ item: id })} />
      ) : view === "try" ? (
        <RuleTest onOpen={(rule) => openItem(rule.id)} />
      ) : (
        <>
          <CapabilityToolbar
            search={{
              value: filter.query,
              onChange: (query) => setFilter((was) => ({ ...was, query })),
              label: "Search rules",
              placeholder: "Search rules, in any language…",
            }}
            searchRef={searchRef}
            selects={[
              {
                label: "Applies to",
                value: filter.place,
                options: [
                  { key: "all", label: "Any place" },
                  ...places.map((place) => ({ key: place, label: place })),
                ],
                onChange: (place) => setFilter((was) => ({ ...was, place })),
              },
            ]}
            status={{
              value: filter.status,
              onChange: (key) => setFilter((was) => ({ ...was, status: key as RuleStatus })),
              tabs: RULE_STATUSES.map((tab) => ({
                key: tab.key,
                label: `${tab.label} (${order.filter((rule) => hasStatus(rule, tab.key)).length})`,
              })),
            }}
            filtered={filtered}
            onClear={() => setFilter(NO_FILTER)}
          />
          <BulkBar
            label="Rules in bulk"
            shown={shown.length}
            selected={picked.length}
            hidden={picked.filter((rule) => !shown.includes(rule)).length}
            allShownSelected={shown.length > 0 && shown.every((rule) => ticked.has(rule.id))}
            onSelectShown={(checked) =>
              setTicked((was) => {
                const now = new Set(was);
                for (const rule of shown)
                  if (checked) now.add(rule.id);
                  else now.delete(rule.id);
                return now;
              })
            }
            onClearSelection={() => setTicked(new Set())}
            actions={bulk}
            busy={null}
            disabled={false}
          />
          {shown.length || notes.length ? (
            table
          ) : (
            <EmptyState
              icon={SearchX}
              title="No rule matches"
              hint="Change the search, or clear the filters."
              action={
                <Button size="sm" variant="outline" onClick={() => setFilter(NO_FILTER)}>
                  Clear filters
                </Button>
              }
            />
          )}
        </>
      )}
      <input
        ref={fileRef}
        type="file"
        accept=".md,.txt,.json,.mdc,text/plain,text/markdown,application/json"
        className="hidden"
        aria-label="Rules file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void readFile(file);
        }}
      />
      {isNoteKey(item) ? (
        <InstructionsSheet key={item} note={item} onClose={() => openItem()} />
      ) : writing ? (
        <RuleSheet
          key={writing.replaces?.id ?? "new"}
          replaces={writing.replaces}
          onClose={() => setWriting(null)}
          onCopy={() => undefined}
        />
      ) : open ? (
        <RuleSheet
          key={open.id}
          rule={open}
          onClose={() => openItem()}
          onCopy={(rule) => {
            openItem();
            setWriting({ replaces: rule });
          }}
        />
      ) : null}
    </HudPanel>
  );
}
