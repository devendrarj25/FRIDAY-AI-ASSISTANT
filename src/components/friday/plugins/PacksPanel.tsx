/**
 * Packs: skills, agents, plugins, tools, workflows and modules that belong together, behind one switch. The list says
 * what each one is for and how much of it is on; the sheet shows everything inside and what each thing asks before the
 * switch is pressed.
 */
import { useState } from "react";
import { useSearch } from "@tanstack/react-router";
import { Boxes, FileDown, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Page } from "@/components/friday/capability/capability-config";
import { ErrorState } from "@/components/friday/PageStates";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { countsOf } from "@/lib/friday/capability-packs";
import { PackSheet, type PackTab } from "./PackSheet";
import { packState, usePacks } from "./use-packs";
import type { PluginsLive } from "./use-plugins-live";

export function PacksPanel({ page }: { page: Page<PluginsLive> }) {
  const live = usePacks();
  const { packs, error } = live;
  const [open, setOpen] = useState<{ id: string; tab: PackTab } | null>(null);
  const [making, setMaking] = useState(false);

  // A link (?pack=) is applied while rendering; the page then takes it out of the address.
  const linked =
    ((useSearch({ strict: false, shouldThrow: false }) ?? {}) as { pack?: string }).pack ?? "";
  const [applied, setApplied] = useState("");
  if (applied !== linked) {
    setApplied(linked);
    if (linked) setOpen({ id: linked, tab: "inside" });
  }

  if (!page.supported)
    return (
      <HudPanel title="Packs" icon={Boxes}>
        <EmptyState
          icon={Boxes}
          title="Packs work in the desktop app"
          hint="Open FRIDAY on your PC to switch a whole set on or off."
        />
      </HudPanel>
    );
  const row = open ? (packs?.find((pack) => pack.id === open.id) ?? null) : null;

  return (
    <HudPanel
      title="Packs"
      icon={Boxes}
      hint={
        packs
          ? `${packs.length} packs, ${packs.filter((pack) => pack.on).length} on`
          : "sets behind one switch"
      }
      actions={
        <span className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            className={SMALL_BUTTON}
            disabled={!packs}
            onClick={() => setMaking(true)}
          >
            <Plus className="size-3.5" />
            New pack
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={!packs || live.working("import")}
            title="A pack file from another FRIDAY"
            onClick={() =>
              void live.importFile().then((id) => {
                if (id) setOpen({ id, tab: "inside" });
              })
            }
          >
            {live.working("import") ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <FileDown className="size-3.5" />
            )}
            Import a pack
          </Button>
        </span>
      }
    >
      {!packs ? (
        error ? (
          <ErrorState
            title="The packs could not be read"
            error={error}
            onRetry={() => void live.reload()}
          />
        ) : (
          <LoadingState label="Reading the packs…" rows={5} />
        )
      ) : (
        <>
          {error ? (
            <p role="alert" className="mb-2 text-xs text-warning">
              This is the last list that was read: {error}
            </p>
          ) : null}
          <DataTable
            pinLast
            rowKey={(index) => packs[index]?.id ?? index}
            columns={["Pack", "Inside", "State", "Do"]}
            rows={packs.map((pack) => {
              const busy = live.working(pack.id);
              const waiting = pack.on ? pack.items.filter((item) => item.needsGrant).length : 0;
              return [
                <span
                  key="n"
                  className="flex min-w-[13rem] max-w-[26rem] flex-col gap-0.5 whitespace-normal 2xl:max-w-[40rem]"
                >
                  <span className="flex flex-wrap items-center gap-2 text-foreground">
                    <Boxes className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                    <span className="min-w-0 break-words font-medium">{pack.name}</span>
                    {pack.origin === "mine" ? <StatusPill label="yours" tone="accent" /> : null}
                  </span>
                  <span className="break-words text-note text-muted-foreground">
                    {pack.about || "Your own pack."}
                  </span>
                </span>,
                <span
                  key="i"
                  className="block max-w-[20rem] whitespace-normal text-note text-muted-foreground"
                >
                  {countsOf(pack.items) || "nothing that is installed here"}
                </span>,
                <span key="s" className="flex flex-col items-start gap-0.5">
                  <StatusPill {...packState(pack)} />
                  <span className="text-note text-muted-foreground">
                    {waiting
                      ? `${waiting} ${waiting === 1 ? "waits" : "wait"} for your yes`
                      : `${pack.onCount} of ${pack.total} on`}
                  </span>
                </span>,
                <span key="do" className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    disabled={busy || !pack.total}
                    aria-label={`${pack.on ? "Turn off" : "Turn on"} ${pack.name}`}
                    onClick={() => void (pack.on ? live.turnOff(pack) : live.turnOn(pack))}
                  >
                    {busy ? <Loader2 className="size-3 animate-spin" /> : null}
                    {pack.on ? "Turn off" : "Turn on"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-haspopup="dialog"
                    aria-label={`Details: ${pack.name}`}
                    onClick={() => setOpen({ id: pack.id, tab: "inside" })}
                  >
                    Details
                  </Button>
                </span>,
              ];
            })}
          />
        </>
      )}
      {open && !row && packs ? (
        <p role="alert" className="mt-2 text-xs text-warning">
          That pack is not there any more.
        </p>
      ) : null}
      {row && open ? (
        <PackSheet
          key={row.id}
          pack={row}
          tab={open.tab}
          onTab={(tab) => setOpen({ id: row.id, tab })}
          live={live}
          allow={page.extra.allow}
          onOpen={(id, tab = "inside") => setOpen({ id, tab })}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {making ? (
        <PackSheet
          pack={null}
          tab="edit"
          onTab={() => undefined}
          live={live}
          allow={page.extra.allow}
          onOpen={(id) => {
            setMaking(false);
            setOpen({ id, tab: "inside" });
          }}
          onClose={() => setMaking(false)}
        />
      ) : null}
    </HudPanel>
  );
}
