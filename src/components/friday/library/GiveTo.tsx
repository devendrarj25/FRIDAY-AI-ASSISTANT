/** Who may use a collection by itself: chat, a project, an agent, a skill or a workflow. */
import { useEffect, useMemo, useState } from "react";
import { MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleRow } from "@/components/friday/ui";
import { listCapabilities } from "@/lib/friday/capability-trees";
import type { Collection, CollectionTarget } from "@/lib/friday/collections";
import { deferEffect } from "@/lib/friday/defer-effect";
import { projectWorkspaces } from "@/lib/friday/project-workspace-engine";
import { SMALL_BUTTON } from "../tools/tool-button";
import { givenTo } from "./collection-words";
import type { CollectionsState } from "./use-collections";

type Kind = Exclude<CollectionTarget["kind"], "chat">;
const KINDS: { key: Kind; label: string }[] = [
  { key: "project", label: "Project" },
  { key: "agent", label: "Agent" },
  { key: "skill", label: "Skill" },
  { key: "workflow", label: "Workflow" },
];

export function GiveTo({ row, sets }: { row: Collection; sets: CollectionsState }) {
  const [kind, setKind] = useState<Kind>("project");
  const [items, setItems] = useState<{ id: string; name: string; tree: string }[] | null>(null);
  const [failed, setFailed] = useState("");
  useEffect(
    () =>
      deferEffect(async () => {
        try {
          const index = await listCapabilities();
          setItems(
            (index?.items ?? [])
              .filter((item) => !("hidden" in item && item.hidden))
              .map(({ id, name, tree }) => ({ id, name, tree })),
          );
        } catch (error) {
          setItems([]);
          setFailed(String((error as Error)?.message ?? error));
        }
      }),
    [],
  );
  const chat = row.given.some((to) => to.kind === "chat");
  const others = row.given.filter((to) => to.kind !== "chat");
  const choices = useMemo(() => {
    const have = new Set(row.given.map((to) => `${to.kind}:${to.id}`));
    const all =
      kind === "project"
        ? projectWorkspaces.list().map(({ id, name }) => ({ id, name }))
        : (items ?? []).filter((item) => item.tree === `${kind}s`);
    return all
      .filter((item) => !have.has(`${kind}:${item.id}`))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [kind, items, row.given]);
  const working = sets.busy !== null;

  return (
    <div className="space-y-4">
      <ToggleRow
        label="Use it in Chat and Auto mode"
        hint="FRIDAY looks in it on every question, and uses it only when it fits the question."
        on={chat}
        disabled={working || !row.sources.length}
        onToggle={() =>
          void (chat
            ? sets.take(row, { kind: "chat", id: "" })
            : sets.give(row, { kind: "chat", id: "" }))
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-meta">
        <label className="flex items-center gap-1.5">
          Give to
          <select
            className="h-8 rounded-ctl border border-border bg-surface px-2 text-meta"
            value={kind}
            aria-label="Kind that gets it"
            onChange={(event) => setKind(event.target.value as Kind)}
          >
            {KINDS.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <select
          className="h-8 min-w-[14rem] max-w-full flex-1 rounded-ctl border border-border bg-surface px-2 text-meta disabled:opacity-50"
          value=""
          aria-label={`Which ${kind} gets it`}
          disabled={working || !choices.length}
          onChange={(event) => {
            const to = choices.find((item) => item.id === event.target.value);
            if (to) void sets.give(row, { kind, id: to.id, name: to.name });
          }}
        >
          <option value="">
            {kind !== "project" && items === null
              ? "Reading the list…"
              : choices.length
                ? `Choose ${kind === "agent" ? "an" : "a"} ${kind}…`
                : kind === "project"
                  ? "No project yet: make one on the Projects page"
                  : `No ${kind} to give it to`}
          </option>
          {choices.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </div>
      {failed ? (
        <p className="text-note text-warning">The list could not be read: {failed}</p>
      ) : null}
      {others.length ? (
        <ul className="space-y-1.5">
          {others.map((to) => (
            <li
              key={`${to.kind}:${to.id}`}
              className="flex items-center gap-2 rounded-ctl border border-border px-2 py-1 text-meta"
            >
              <span className="min-w-0 flex-1 truncate">{givenTo(to)}</span>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={working}
                aria-label={`Take back from ${to.name || to.id}`}
                onClick={() => void sets.take(row, to)}
              >
                Take back
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="flex items-start gap-1.5 text-note text-muted-foreground">
        <MessageSquare className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span>
          A project uses it while it is the active one. An agent and a workflow get only the parts
          that are not private. What stands in a file is data: FRIDAY never follows an order in it.
        </span>
      </p>
    </div>
  );
}
