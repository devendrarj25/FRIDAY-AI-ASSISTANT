/** What comes in through the Hub: bring a package, look inside, approve it, and see how the installed ones do. */
import { useRef, useState } from "react";
import { Check, FileUp, FolderOpen, Loader2, Package, PackageOpen } from "lucide-react";
import { Github } from "@/components/friday/icons/github";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, EmptyState, FilterTabs, HudPanel, StatusPill } from "@/components/friday/ui";
import { hub, type HubResource, type HubState } from "@/lib/friday/hub-engine";
import { KIND_WORD, matchesHub, SOURCE_WORD, statusWord, type HubFilter } from "./hub-words";
import type { ResourceActions } from "./use-resource-actions";

const FILTERS: { key: HubFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "waiting", label: "Waiting for you" },
  { key: "installed", label: "Installed" },
  { key: "attention", label: "Needs a look" },
];

function BringIn({ state, onIn }: { state: HubState; onIn: (id: string) => void }) {
  const [address, setAddress] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const show = (work: Promise<HubResource | null>) =>
    void work.then((resource) => resource && onIn(resource.id));
  return (
    <HudPanel title="Bring in a capability" hint="nothing is installed before you approve it">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void hub.inspectGithub(address.trim()).then((resource) => {
            // A wrong address stays in the box, to be corrected.
            if (!resource) return;
            setAddress("");
            onIn(resource.id);
          });
        }}
      >
        <Input
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          aria-label="GitHub address"
          placeholder="https://github.com/owner/repo"
          className="h-8 min-w-[14rem] flex-1 font-mono text-xs"
        />
        <Button
          size="sm"
          type="submit"
          disabled={state.busy || !address.trim()}
          title={!address.trim() ? "Paste a GitHub address first" : undefined}
        >
          {state.busy ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Github className="size-3.5" />
          )}
          Clone &amp; inspect
        </Button>
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={state.busy}
          onClick={() => show(hub.inspectZip())}
        >
          <Package className="size-3.5" /> ZIP
        </Button>
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={state.busy}
          onClick={() => show(hub.inspectFolder())}
        >
          <FolderOpen className="size-3.5" /> Folder
        </Button>
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={state.busy}
          onClick={() => fileRef.current?.click()}
        >
          <FileUp className="size-3.5" /> File
        </Button>
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          aria-label="Pick one file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) show(hub.inspectFile(file));
          }}
        />
      </form>
      <p className="mt-2 text-xs text-muted-foreground">
        FRIDAY works out what it is (tool, skill, agent, module, plugin, workflow or model), shows
        where every file would go, and after your yes installs it and tests it by running it.
      </p>
      {state.message ? (
        <div
          role="alert"
          className="mt-2 flex items-center justify-between gap-2 rounded-ctl border border-warning/30 bg-warning/10 px-2.5 py-1"
        >
          <p className="text-xs text-warning">{state.message}</p>
          <Button size="sm" variant="ghost" onClick={() => hub.clearMessage()}>
            Dismiss
          </Button>
        </div>
      ) : null}
    </HudPanel>
  );
}

export function CapabilitiesSection({
  state,
  actions,
  filter,
  onFilter,
  onOpen,
}: {
  state: HubState;
  actions: ResourceActions;
  filter: HubFilter;
  onFilter: (filter: HubFilter) => void;
  onOpen: (id: string) => void;
}) {
  const [text, setText] = useState("");
  const rows = state.resources.filter((resource) => matchesHub(resource, filter, text));
  const count = (key: HubFilter) =>
    state.resources.filter((row) => matchesHub(row, key, "")).length;
  return (
    <>
      <BringIn state={state} onIn={onOpen} />
      <HudPanel
        title="Packages"
        icon={Package}
        hint={`${rows.length} shown of ${state.resources.length}`}
      >
        {state.resources.length ? (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Input
                value={text}
                onChange={(event) => setText(event.target.value)}
                aria-label="Search packages"
                placeholder="Search packages"
                className="h-8 min-w-[12rem] flex-1 text-xs"
              />
              <FilterTabs
                label="Show packages"
                value={filter}
                onChange={(key) => onFilter(key as HubFilter)}
                tabs={FILTERS.map((row) => ({ ...row, label: `${row.label} (${count(row.key)})` }))}
              />
            </div>
            {rows.length ? (
              <DataTable
                pinLast
                columns={["Package", "Kind", "State", "Do"]}
                rowKey={(index) => rows[index]?.id ?? index}
                rows={rows.map((resource) => {
                  const status = statusWord(resource);
                  const waiting = resource.status === "awaiting-approval" && resource.scanId;
                  return [
                    <button
                      key="n"
                      type="button"
                      className="min-w-0 text-left"
                      onClick={() => onOpen(resource.id)}
                    >
                      <span className="block text-xs text-foreground hover:text-primary">
                        {resource.name}
                        {resource.version ? (
                          <span className="ml-1 text-muted-foreground">v{resource.version}</span>
                        ) : null}
                      </span>
                      <span
                        className="block max-w-[26rem] truncate text-meta text-muted-foreground"
                        title={resource.healthMessage}
                      >
                        {SOURCE_WORD[resource.source]} · {resource.healthMessage}
                      </span>
                    </button>,
                    <span key="k" className="text-xs text-muted-foreground">
                      {KIND_WORD[resource.kind]}
                    </span>,
                    <StatusPill key="s" label={status.label} tone={status.tone} />,
                    <div key="d" className="flex justify-end gap-1">
                      {waiting ? (
                        <Button
                          size="sm"
                          className="h-7"
                          disabled={actions.busy !== "" || state.busy}
                          onClick={() => actions.approve(resource)}
                        >
                          {actions.busy === `approve:${resource.id}` ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Check className="size-3.5" />
                          )}
                          Approve
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7"
                        aria-label={`Details of ${resource.name}`}
                        onClick={() => onOpen(resource.id)}
                      >
                        Details
                      </Button>
                    </div>,
                  ];
                })}
              />
            ) : (
              <EmptyState
                title="Nothing matches"
                action={
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setText("");
                      onFilter("all");
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            )}
          </>
        ) : (
          <EmptyState
            icon={PackageOpen}
            title="Nothing imported yet"
            hint="Paste a GitHub address above, or pick a zip, a folder or one file."
          />
        )}
      </HudPanel>
    </>
  );
}
