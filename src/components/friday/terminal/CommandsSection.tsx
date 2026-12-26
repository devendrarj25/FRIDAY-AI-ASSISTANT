/** The owner's saved lines and FRIDAY's ready ones, by purpose: into the console with one press, or run at once. */
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { BookmarkPlus, Copy, Pencil, Play, SquareTerminal, Star, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import type { OpsState } from "@/lib/friday/ops-engine";
import {
  READY_COMMANDS,
  READY_GROUPS,
  asksFirst,
  blanksOf,
  savedCommands,
  shellFor,
  type SavedCommand,
} from "@/lib/friday/terminal-commands";

const YOURS = "Your own";
/** How many of a group stand on the page while every group is shown; the rest is one press away. */
const FIRST = 4;

type Row = {
  key: string;
  group: string;
  label: string;
  about: string;
  command: string;
  /** Where it runs, or why it cannot. */
  shell: string;
  missing: string;
  own?: SavedCommand;
};

export function CommandsSection({
  state,
  held,
  onUse,
  onRun,
  onCopy,
  onSave,
  onEdit,
  onRemove,
}: {
  state: OpsState;
  /** Why nothing may be run from here now, or "". */
  held: string;
  onUse: (command: string, shell: string) => void;
  onRun: (command: string, shell: string) => void;
  onCopy: (text: string, what: string) => void;
  onSave: () => void;
  onEdit: (row: SavedCommand) => void;
  onRemove: (row: SavedCommand) => void;
}) {
  const { shells, shell: current } = state;
  const saved = useSyncExternalStore(savedCommands.subscribe, savedCommands.get, savedCommands.get);
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("all");
  const [where, setWhere] = useState("here");

  const rows = useMemo<Row[]>(
    () => [
      ...saved.map((own) => ({
        key: own.id,
        group: YOURS,
        label: own.label,
        about: "",
        command: own.command,
        shell: own.shell,
        missing:
          !shells.length || shells.some((one) => one.id === own.shell && one.available)
            ? ""
            : `${own.shell} is not on this PC`,
        own,
      })),
      ...READY_COMMANDS.map((one) => {
        const found = shellFor(one.shell, shells, current);
        return {
          key: one.id,
          group: one.group,
          label: one.label,
          about: one.about,
          command: one.command,
          shell: "shell" in found ? found.shell : "",
          missing: "missing" in found ? found.missing : "",
        };
      }),
    ],
    [saved, shells, current],
  );
  const wanted = query.trim().toLowerCase();
  const found = rows.filter(
    (row) =>
      (where === "all" || !row.missing || row.own) &&
      (!wanted ||
        `${row.label} ${row.about} ${row.command} ${row.group}`.toLowerCase().includes(wanted)),
  );
  const shown = found.filter((row) => group === "all" || row.group === group);
  const groups = [YOURS, ...READY_GROUPS];
  const elsewhere = rows.filter((row) => row.missing && !row.own).length;
  const clear = () => {
    setQuery("");
    setGroup("all");
    setWhere("here");
  };
  return (
    <HudPanel
      title="Ready commands"
      icon={Star}
      hint={`${shown.length} shown · ${saved.length} of your own`}
      className="overflow-visible"
      actions={
        <Button size="sm" variant="outline" onClick={onSave}>
          <BookmarkPlus className="size-4" /> Add your own
        </Button>
      }
    >
      <CapabilityToolbar
        search={{
          value: query,
          onChange: setQuery,
          label: "Search commands",
          placeholder: "Search by what it does or by the command…",
        }}
        searchRef={searchRef}
        selects={[
          {
            label: "Show",
            value: where,
            onChange: setWhere,
            options: [
              { key: "here", label: "What this PC can run" },
              { key: "all", label: `Every command${elsewhere ? ` (${elsewhere} more)` : ""}` },
            ],
          },
        ]}
        status={{
          value: group,
          onChange: setGroup,
          tabs: [
            { key: "all", label: `All (${found.length})` },
            ...groups.map((name) => ({
              key: name,
              label: `${name} (${found.filter((row) => row.group === name).length})`,
            })),
          ],
        }}
        filtered={Boolean(query) || group !== "all" || where !== "here"}
        onClear={clear}
      />
      {group === YOURS && !saved.length ? (
        <EmptyState
          icon={BookmarkPlus}
          title="You saved no command yet"
          hint="Press Save beside the console line, or Add your own. A line with a key or a password is not kept."
        />
      ) : !shown.length ? (
        <EmptyState
          icon={SquareTerminal}
          title="No command matches"
          hint="Change the search or the group, or show every command."
        />
      ) : null}
      <div className="space-y-4">
        {groups.map((name) => {
          const every = shown.filter((row) => row.group === name);
          if (!every.length) return null;
          const list = group === "all" && !wanted ? every.slice(0, FIRST) : every;
          return (
            <section key={name} aria-label={name}>
              <h3 className="label-xs mb-1.5 text-primary">{name}</h3>
              <ul className="grid gap-2 lg:grid-cols-2">
                {list.map((row) => {
                  const blanks = blanksOf(row.command);
                  const why =
                    row.missing ||
                    (blanks.length ? `Fill in ${blanks.join(" and ")} in the console first` : held);
                  return (
                    <li
                      key={row.key}
                      className="flex min-w-0 flex-col gap-1.5 rounded-ctl border border-border bg-surface px-3 py-2"
                    >
                      <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                        <span className="break-words">{row.label}</span>
                        {asksFirst(row.command) ? (
                          <StatusPill label="asks first" tone="warning" />
                        ) : null}
                        {row.missing ? <StatusPill label="not on this PC" tone="muted" /> : null}
                      </p>
                      {row.about ? (
                        <p className="text-xs text-muted-foreground">{row.about}</p>
                      ) : null}
                      <p
                        className="truncate rounded-ctl bg-background px-2 py-1 text-data-sm text-primary"
                        title={row.command}
                      >
                        {row.command}
                      </p>
                      <div className="mt-auto flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex" title={why || `Runs in ${row.shell}`}>
                          <Button
                            size="sm"
                            className={SMALL_BUTTON}
                            disabled={Boolean(why)}
                            title={why || `Runs in ${row.shell}`}
                            aria-label={`Run: ${row.label}`}
                            onClick={() => onRun(row.command, row.shell)}
                          >
                            <Play className="size-3.5" /> Run
                          </Button>
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          className={SMALL_BUTTON}
                          disabled={Boolean(row.missing)}
                          title={row.missing || "Put it in the console line, to read or change it"}
                          aria-label={`Put in the console: ${row.label}`}
                          onClick={() => onUse(row.command, row.shell)}
                        >
                          <SquareTerminal className="size-3.5" />{" "}
                          {blanks.length ? "Fill in" : "To the console"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className={SMALL_BUTTON}
                          aria-label={`Copy: ${row.label}`}
                          onClick={() => onCopy(row.command, "The command")}
                        >
                          <Copy className="size-3.5" /> Copy
                        </Button>
                        {row.own ? (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              className={SMALL_BUTTON}
                              aria-label={`Change: ${row.label}`}
                              onClick={() => onEdit(row.own!)}
                            >
                              <Pencil className="size-3.5" /> Edit
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className={SMALL_BUTTON}
                              aria-label={`Remove: ${row.label}`}
                              onClick={() => onRemove(row.own!)}
                            >
                              <Trash2 className="size-3.5" /> Remove
                            </Button>
                          </>
                        ) : (
                          <span className="ml-auto text-meta-sm text-muted-foreground">
                            {row.missing || row.shell}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {list.length < every.length ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className={`mt-1 ${SMALL_BUTTON}`}
                  onClick={() => setGroup(name)}
                >
                  Show all {every.length} of {name}
                </Button>
              ) : null}
            </section>
          );
        })}
      </div>
    </HudPanel>
  );
}
