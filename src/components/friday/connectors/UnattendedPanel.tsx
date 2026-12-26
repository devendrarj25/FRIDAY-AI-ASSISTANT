/**
 * What may use this service while the owner is not there. It only narrows: a run that changes something waits for his yes
 * whatever stands here.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { SegmentedControl, StatusPill } from "@/components/friday/ui";
import { listCapabilities, type CapabilityItem } from "@/lib/friday/capability-trees";
import {
  setConnectorUnattended,
  type Connector,
  type UnattendedRule,
} from "@/lib/friday/connectors";
import { DIGEST_CALLER } from "@/lib/friday/connector-watch";
import { capabilityLink } from "@/lib/friday/page-addresses";

const MODES = [
  { id: "read", label: "Anything that only reads" },
  { id: "chosen", label: "Only the ones I tick" },
  { id: "never", label: "Nothing" },
] as const;

const WORDS: Record<UnattendedRule["mode"], string> = {
  read: "Workflows on a schedule, plugins and the morning digest may read here by themselves.",
  chosen: "Only the ones ticked below may read here by themselves.",
  never: "Nothing uses this service unless you ask for it.",
};

/** FRIDAY's own reading of mail and calendar for the morning and evening digest. */
const DIGEST = { id: DIGEST_CALLER.id, name: DIGEST_CALLER.name };

const SHOWN = 12;

export function UnattendedPanel({ service, onSaved }: { service: Connector; onSaved: () => void }) {
  const rule = service.unattended ?? { mode: "read", who: [] };
  const [items, setItems] = useState<CapabilityItem[] | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void listCapabilities().then(
      (all) => {
        if (live)
          setItems((all?.items ?? []).filter((item) => /^(?:workflows|plugins)\//.test(item.id)));
      },
      () => live && setItems([]),
    );
    return () => {
      live = false;
    };
  }, []);

  const save = async (next: UnattendedRule) => {
    setBusy(true);
    const result = await setConnectorUnattended(service.id, next);
    setBusy(false);
    if (result.ok) onSaved();
    else toast.error(result.error || "The change could not be saved.");
  };
  const tick = (id: string) =>
    void save({
      mode: "chosen",
      who: rule.who.includes(id) ? rule.who.filter((row) => row !== id) : [...rule.who, id],
    });

  // The ticked ones first, then the ones that are on; a search looks at every one.
  const rows = useMemo(() => {
    const all = [
      { ...DIGEST, on: true, kind: "FRIDAY" },
      ...(items ?? []).map((item) => ({
        id: item.id,
        name: item.name,
        on: item.enabled,
        kind: item.id.startsWith("plugins/") ? "Plugin" : "Workflow",
      })),
    ];
    const word = query.trim().toLowerCase();
    return all
      .filter((row) => !word || row.name.toLowerCase().includes(word))
      .sort(
        (a, b) =>
          Number(rule.who.includes(b.id)) - Number(rule.who.includes(a.id)) ||
          Number(b.on) - Number(a.on) ||
          a.name.localeCompare(b.name),
      );
  }, [items, query, rule.who]);

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        A run without you is one on a schedule or an event. What changes something here waits for
        your yes in every case. Agents reach a service only through a workflow or a tool.
      </p>
      <SegmentedControl
        label="What may use this service without you"
        value={rule.mode}
        options={MODES}
        className={busy ? "pointer-events-none opacity-60" : ""}
        onChange={(mode) => void save({ ...rule, mode })}
      />
      <p className="text-xs text-muted-foreground" role="status">
        {WORDS[rule.mode]}
      </p>
      {rule.mode === "chosen" ? (
        <div className="space-y-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search workflows and plugins…"
            aria-label="Search workflows and plugins"
            className="h-8 max-w-sm font-mono text-xs"
          />
          {rows.length ? (
            <ul className="divide-y divide-border/60">
              {rows.slice(0, SHOWN).map((row) => (
                <li key={row.id} className="flex items-center gap-2 py-1.5 text-xs">
                  <Checkbox
                    id={`alone-${row.id}`}
                    checked={rule.who.includes(row.id)}
                    disabled={busy}
                    onCheckedChange={() => tick(row.id)}
                  />
                  <label htmlFor={`alone-${row.id}`} className="min-w-0 flex-1 truncate">
                    {row.name}
                  </label>
                  <span className="text-muted-foreground">{row.kind}</span>
                  {row.on ? null : <StatusPill label="off" tone="muted" />}
                  {row.id === DIGEST.id ? null : (
                    <Link
                      {...(capabilityLink(row.id) as { to: "/workflows" })}
                      className="text-primary hover:underline"
                      aria-label={`Open ${row.name}`}
                    >
                      Open
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">No workflow or plugin has that name.</p>
          )}
          {rows.length > SHOWN ? (
            <p className="text-xs text-muted-foreground">
              {rows.length - SHOWN} more. Search for one by its name.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
