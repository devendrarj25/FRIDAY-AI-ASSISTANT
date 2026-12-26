/** One package of the Hub, opened: what it is and how it did, its parts and files, its settings, what happened to it. */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Check,
  FolderOpen,
  Info,
  Loader2,
  Play,
  Puzzle,
  ScrollText,
  Settings2,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, StatusPill, ToggleRow } from "@/components/friday/ui";
import type { HubResource } from "@/lib/friday/hub-engine";
import { capabilityLink } from "@/lib/friday/page-addresses";
import { DetailsSheet, Trouble } from "../capability/DetailsSheet";
import { PackSettingsFields } from "../capability/PackSettingsFields";
import { WordsContext, wordsOf } from "../capability/words";
import { HubWorkbench } from "./HubWorkbench";
import { KIND_WORD, SOURCE_WORD, statusWord } from "./hub-words";
import type { ResourceActions } from "./use-resource-actions";

const TABS = [
  { key: "overview", label: "Overview", icon: Info },
  { key: "parts", label: "Parts & files", icon: Puzzle },
  { key: "settings", label: "Settings", icon: Settings2 },
  { key: "activity", label: "Activity", icon: ScrollText },
];

function Overview({ resource }: { resource: HubResource }) {
  const line = (label: string, value: React.ReactNode) => (
    <div className="flex gap-3 text-xs">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-foreground">{value}</dd>
    </div>
  );
  return (
    <div className="space-y-4">
      <dl className="space-y-1.5">
        {line("Kind", KIND_WORD[resource.kind])}
        {line(
          "From",
          resource.source === "file"
            ? "A file you picked"
            : `${SOURCE_WORD[resource.source]}: ${resource.origin}`,
        )}
        {resource.path ? line("Lives in", resource.path) : null}
        {resource.dependencies.length ? line("Needs", resource.dependencies.join(", ")) : null}
        {line(
          "Use",
          {
            open: "FRIDAY may use it",
            ask: "FRIDAY asks before she uses it",
            "owner-only": "Only you use it",
          }[resource.permission],
        )}
        {resource.restartRequired ? line("Restart", "FRIDAY must restart once to load it") : null}
      </dl>
      {resource.notes.length ? (
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
          {resource.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      {resource.plan.length ? (
        <div>
          <p className="label-xs mb-1 text-primary">Install plan: {resource.planFiles} file(s)</p>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {resource.plan.map((entry) => (
              <li key={entry.dir}>
                {entry.dir} <span className="text-foreground">{entry.files} file(s)</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {resource.ids?.length ? (
        <div>
          <p className="label-xs mb-1 text-primary">What it brought</p>
          <ul className="space-y-1">
            {resource.ids.map((id) => (
              <li key={id}>
                <Link
                  {...(capabilityLink(id) as object as { to: "/tools" })}
                  className="text-xs text-primary hover:underline"
                >
                  {id}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function ResourceDetails({
  resource,
  actions,
  onClose,
}: {
  resource: HubResource;
  actions: ResourceActions;
  onClose: () => void;
}) {
  const [tab, setTab] = useState("overview");
  const { busy } = actions;
  const installed = resource.status === "installed";
  const waiting = resource.status === "awaiting-approval" || resource.status === "failed";
  const working = busy !== "" || resource.status === "installing" || resource.health === "testing";
  const status = statusWord(resource);
  return (
    <DetailsSheet
      title={resource.name}
      {...(resource.version ? { version: resource.version } : {})}
      badges={<StatusPill label={status.label} tone={status.tone} />}
      summary={resource.healthMessage}
      tabs={TABS}
      value={tab}
      onTab={setTab}
      onClose={onClose}
      idPrefix="hub-item"
      header={
        <div className="space-y-2">
          {resource.status === "failed" ? <Trouble>{resource.healthMessage}</Trouble> : null}
          <div className="flex flex-wrap items-center gap-2">
            {waiting && resource.scanId ? (
              <Button size="sm" disabled={working} onClick={() => actions.approve(resource)}>
                {busy.startsWith("approve") || resource.status === "installing" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Check className="size-3.5" />
                )}
                {resource.status === "failed" ? "Try to install again" : "Approve & install"}
              </Button>
            ) : null}
            {installed ? (
              <Button
                size="sm"
                variant="outline"
                disabled={working}
                onClick={() => actions.test(resource)}
              >
                {resource.health === "testing" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Play className="size-3.5" />
                )}
                Health test
              </Button>
            ) : null}
            {installed && resource.path ? (
              <Button size="sm" variant="ghost" onClick={() => actions.reveal(resource)}>
                <FolderOpen className="size-3.5" /> Reveal
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={working}
              onClick={() => actions.remove(resource).then((gone) => gone && onClose())}
            >
              <Trash2 className="size-3.5" /> {installed ? "Remove" : "Reject"}
            </Button>
          </div>
          {installed && (resource.ids?.length || resource.kind === "plugin") ? (
            <ToggleRow
              label="On"
              hint={resource.active ? "FRIDAY can use it" : "FRIDAY leaves it alone"}
              on={resource.active}
              disabled={working}
              onToggle={() => void actions.turn(resource, !resource.active)}
            />
          ) : null}
        </div>
      }
    >
      {tab === "overview" ? (
        <Overview resource={resource} />
      ) : tab === "parts" ? (
        <HubWorkbench resource={resource} />
      ) : tab === "settings" ? (
        <div className="space-y-4">
          {resource.ids?.length ? (
            resource.ids.map((id) => (
              <div key={id}>
                <p className="label-xs mb-1 text-primary">{id}</p>
                <WordsContext.Provider value={wordsOf(id.split("/")[0]!.replace(/s$/, ""))}>
                  <PackSettingsFields id={id} name={id.split("/").pop() ?? id} />
                </WordsContext.Provider>
              </div>
            ))
          ) : (
            <EmptyState
              title="No settings"
              hint={
                installed
                  ? "It brought files only, no item with settings of its own."
                  : "Its settings are here once it is installed."
              }
            />
          )}
          {Object.keys(resource.config).length ? (
            <div className="text-xs text-muted-foreground">
              <p>Typed here in an earlier version, kept to read. Nothing uses these:</p>
              <ul className="mt-1 space-y-0.5 font-mono">
                {Object.entries(resource.config).map(([key, value]) => (
                  <li key={key}>
                    {key} = {value || "(empty)"}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : resource.log.length ? (
        <ul className="space-y-1">
          {[...resource.log].reverse().map((line, index) => (
            <li key={`${line.at}-${index}`} className="flex gap-3 text-xs">
              <time className="shrink-0 text-muted-foreground">
                {new Date(line.at).toLocaleString()}
              </time>
              <span
                className={
                  line.level === "error"
                    ? "text-destructive"
                    : line.level === "warn"
                      ? "text-warning"
                      : "text-foreground"
                }
              >
                {line.text}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title="Nothing happened to it yet" />
      )}
    </DetailsSheet>
  );
}
