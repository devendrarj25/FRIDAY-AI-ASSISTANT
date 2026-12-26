/**
 * What the Modules page knows beside the list: each module as an app (its name, icon, what it can do) and which app is
 * open. The page opens on the apps; a link with a status opens Manage, where the switches are.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSearch } from "@tanstack/react-router";
import type { CapabilityPageState } from "@/components/friday/capability/use-capability-page";
import { deferEffect } from "@/lib/friday/defer-effect";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import { parseModulesSearch } from "@/lib/friday/modules-sections";
import type { ModuleListing } from "./module-app-model";

export function useModuleApps(page: CapabilityPageState) {
  const { supported, rows, setSection } = page;
  const [listing, setListing] = useState<ReadonlyMap<string, ModuleListing>>(() => new Map());
  const load = useCallback(async () => {
    const answer = await safeCall("modules:list", () => desktopApi()?.listModulePacks?.(), {
      fallback: null,
    });
    // Without an answer the shared listing still names every module; only its icon and form titles are missing.
    if (answer?.modules)
      setListing(new Map((answer.modules as ModuleListing[]).map((item) => [item.id, item])));
  }, []);
  useEffect(() => {
    if (!supported || !rows.length) return undefined;
    return deferEffect(() => void load());
  }, [supported, rows, load]);

  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const link = parseModulesSearch(raw);
  const linked = link.app ?? "";
  const [open, setOpen] = useState(linked);
  const [seen, setSeen] = useState(linked);
  // Applied once, while rendering; the page then takes the link out of the address.
  if (linked !== seen) {
    setSeen(linked);
    if (linked) setOpen(linked);
  }
  // Before the first paint: the kit starts on its list, this page on its apps, unless the address says where.
  const named = useRef(Boolean(link.section));
  useLayoutEffect(() => {
    if (!named.current) setSection("apps");
    named.current = true;
  }, [setSection]);

  // An old id in a link opens the module that took its place.
  const row = open
    ? (page.byId.get(open) ?? rows.find((item) => item.aliases.includes(open)) ?? null)
    : null;
  /** The tile that was pressed gets the keyboard back when the app closes. */
  const from = useRef("");
  return {
    listing,
    nameOf: (id: string) => listing.get(id)?.title || page.nameOf(id),
    /** The open app: its row, or null; `lost` names one that is not on this PC. */
    row,
    lost: open && !row && supported && page.listRead ? open : "",
    openApp: (id: string) => {
      from.current = id;
      page.close();
      setOpen(id);
      setSection("apps");
    },
    closeApp: () => {
      setOpen("");
      const back = from.current;
      window.setTimeout(() => document.getElementById(`module-tile-${back}`)?.focus(), 0);
    },
  };
}

export type ModuleApps = ReturnType<typeof useModuleApps>;
export type ModulesPage = CapabilityPageState & { extra: ModuleApps };
