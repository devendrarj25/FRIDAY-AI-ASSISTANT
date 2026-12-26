/**
 * FRIDAY · capability marketplace dialog.
 *
 * One shared browser/installer used by the Skills, Tools, Agents, Modules,
 * Plugins and Workflows pages. Everything it does is real: installing writes
 * manifest folders into the selected FRIDAY workspace through the desktop
 * bridge, uninstalling deletes them, and a pack can also be imported from a
 * local `.json` pack file or a remote URL.
 */
import { useEffect, useMemo, useState } from "react";
import {
  ArrowUpCircle,
  Download,
  FileUp,
  Link2,
  Loader2,
  Power,
  Search,
  Store,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { deferEffect } from "@/lib/friday/defer-effect";
import { ScrollArea } from "@/components/ui/scroll-area";
import { reportRemoval, reportVerification } from "@/components/friday/capability-verification";
import { KEEPS_DATA, capabilityView } from "@/components/friday/capability/capability-model";
import { ConfirmDialog, type Confirm } from "@/components/friday/install/ConfirmDialog";
import {
  listCapabilities,
  setCapabilitiesEnabled,
  type CapabilityEnableChange,
  type CapabilityTree,
} from "@/lib/friday/capability-trees";
import {
  builtinPlan,
  permissionLines,
  type ToolkitView,
} from "@/components/friday/tools/tool-model";
import {
  capabilityId,
  categoriesForTree,
  installFromFile,
  installFromUrl,
  installPack,
  marketplaceSupported,
  searchPacks,
  uninstallPack,
  type CapabilityVerification,
  type MarketPack,
} from "@/lib/friday/marketplace";

/** The item that ships with FRIDAY (or one action of it, `…#<action>`) a marketplace entry stands for. */
const builtinTarget = (pack: MarketPack): string | null => pack.builtin?.trim() || null;

const newer = (offered: string, held: string): boolean =>
  Boolean(held) && offered.localeCompare(held, undefined, { numeric: true }) > 0;

const pageOf = (target: string): string => {
  const tree = target.split("/")[0] ?? "tools";
  return tree.charAt(0).toUpperCase() + tree.slice(1);
};

const riskTone: Record<string, string> = {
  safe: "text-success",
  write: "text-warning",
  exec: "text-destructive",
};

export interface CapabilityMarketProps {
  tree: CapabilityTree;
  /** Ids already present on disk (`tree/segment/slug`). */
  installedIds: string[];
  /** Re-read the capability index after an install/uninstall. */
  onChanged: () => unknown;
  label?: string;
  /** The items the page lists, so a built-in entry turns on exactly what the item's own switch would. */
  toolkits?: ToolkitView[];
}

export function CapabilityMarket({
  tree,
  installedIds,
  onChanged,
  label = "Marketplace",
  toolkits: listed,
}: CapabilityMarketProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [busy, setBusy] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [pending, setPending] = useState<Confirm | null>(null);

  const categories = useMemo(() => categoriesForTree(tree), [tree]);
  const packs = useMemo(() => searchPacks(tree, query, category), [tree, query, category]);
  const installed = useMemo(() => new Set(installedIds), [installedIds]);
  const supported = marketplaceSupported();

  // An entry may stand for something on another page (a plugin entry that one of FRIDAY's tools does): what is on there is
  // read when the dialog opens, and again after a switch.
  const [elsewhere, setElsewhere] = useState<ToolkitView[]>([]);
  const readsMore =
    open &&
    supported &&
    packs.some((pack) => {
      const kit = builtinTarget(pack)?.split("#")[0];
      return kit && !listed?.some((row) => row.id === kit);
    });
  const readElsewhere = async () => {
    const index = await listCapabilities();
    setElsewhere((index?.items ?? []).map(capabilityView));
  };
  useEffect(() => {
    if (readsMore) return deferEffect(() => void readElsewhere());
    return undefined;
  }, [readsMore]);
  const toolkits = useMemo(() => {
    const own = new Set(listed?.map((row) => row.id));
    const all = [...(listed ?? []), ...elsewhere.filter((row) => !own.has(row.id))];
    return all.length ? all : undefined;
  }, [listed, elsewhere]);
  const held = useMemo(
    () => new Map((toolkits ?? []).map((row) => [row.id, row.version])),
    [toolkits],
  );

  const finish = async (message: string) => {
    toast.success(message);
    await onChanged();
  };

  /** An install says what its sandbox test said, never a bare "installed" over a failed test. */
  const settled = async (result: unknown, message: string) => {
    const { verification } = result as {
      verification?: CapabilityVerification | CapabilityVerification[];
    };
    await onChanged();
    reportVerification(
      Array.isArray(verification) ? verification : verification ? [verification] : [],
      message,
      onChanged,
    );
  };

  const install = async (pack: MarketPack) => {
    setBusy(pack.slug);
    const result = await installPack(pack);
    setBusy(null);
    if (result.ok) await settled(result, `${pack.name} installed`);
    // The owner chose to keep the one he has: nothing failed.
    else if (result.exists) toast.message(result.error || `${pack.name} was kept as it is.`);
    else toast.error(result.error || "Install failed.");
  };

  /** What the pack asks for, in plain words, before it is written; one that asks for nothing goes straight on. */
  const askInstall = (pack: MarketPack) => {
    if (tree !== "tools" && pack.risk === "safe" && !pack.permissions?.length) {
      void install(pack);
      return;
    }
    setPending({
      title: `Install ${pack.name}?`,
      lines: [
        ...permissionLines({
          permissions: pack.permissions ?? [],
          actions: [{ name: pack.name, risk: pack.risk }],
        }),
        "It is tested in the sandbox first and stays off if that fails.",
      ],
      confirmLabel: "Install",
      run: () => void install(pack),
    });
  };

  /** A built-in toolkit: nothing is written, its switches are turned on (an off-by-default action is never). */
  const turnOn = async (pack: MarketPack, changes: CapabilityEnableChange[]) => {
    setBusy(pack.slug);
    try {
      const result = await setCapabilitiesEnabled(changes);
      if (result.applied.length) {
        await finish(`${pack.name} is on (built in to FRIDAY).`);
        if (elsewhere.length) await readElsewhere();
      } else if (result.refused.length) {
        toast.error(
          `${pack.name} is off by default. Turn it on from its Details on the ${pageOf(changes[0]!.id)} page.`,
          { description: result.refused[0]?.reason },
        );
      } else {
        toast.error(result.error || "The switch could not be saved. Nothing was changed.");
      }
    } finally {
      setBusy(null);
    }
  };

  const askTurnOn = (pack: MarketPack, target: string) => {
    const plan = builtinPlan(target, toolkits);
    if (plan && !plan.changes.length) {
      toast.info(
        plan.skipped.length
          ? `${pack.name} is off by default. Turn it on from its Details on the ${pageOf(target)} page.`
          : `${pack.name} is already on.`,
      );
      return;
    }
    const changes = plan ? plan.changes : [{ id: target, enabled: true }];
    // Without the list, only a single safe action goes straight on; a whole toolkit may hold write or exec actions.
    const gated = plan
      ? plan.confirm.map((g) => `${g.action} (${g.risk})${g.prompt ? ` — ${g.prompt}` : ""}`)
      : pack.risk === "safe" && target.includes("#")
        ? []
        : [`Risk: ${pack.risk}. It may include actions that write files or run programs.`];
    if (!gated.length) {
      void turnOn(pack, changes);
      return;
    }
    setPending({
      title: `Turn on ${pack.name}?`,
      lines: [
        `It is built in to FRIDAY as ${target}; nothing is downloaded.`,
        ...gated.slice(0, 10),
        ...(gated.length > 10 ? [`…and ${gated.length - 10} more.`] : []),
        ...(plan?.skipped.length
          ? [
              `${plan.skipped.length} off-by-default action(s) stay off; turn each on from its Details.`,
            ]
          : []),
        "FRIDAY still asks before each call unless autonomy is Full, and Stop everything halts it.",
      ],
      confirmLabel: "Turn on",
      run: () => void turnOn(pack, changes),
    });
  };

  const remove = async (pack: MarketPack, data?: "keep" | "remove") => {
    setBusy(pack.slug);
    const result = await uninstallPack(capabilityId(pack), data ? { data } : {});
    setBusy(null);
    if (!result.ok) {
      toast.error(result.error || "Uninstall failed.");
      return;
    }
    await onChanged();
    reportRemoval(result, pack.name, onChanged);
  };

  const askRemove = (pack: MarketPack) => {
    const data = KEEPS_DATA.has(tree);
    setPending({
      title: `Remove ${pack.name}?`,
      lines: [
        "It goes from your FRIDAY folder. Undo stands in the notice that follows.",
        ...(data ? ["What it saved for you can stay for when you add it again."] : []),
      ],
      confirmLabel: data ? "Remove, keep its data" : "Remove",
      destructive: true,
      run: () => void remove(pack, data ? "keep" : undefined),
      ...(data
        ? { also: { label: "Remove with its data", run: () => void remove(pack, "remove") } }
        : {}),
    });
  };

  const fromUrl = async () => {
    if (!url.trim()) return;
    setBusy("url");
    const result = await installFromUrl(url.trim(), tree);
    setBusy(null);
    if (result?.ok) {
      setUrl("");
      await settled(result, "Pack installed from URL");
    } else toast.error(result?.error || "Download failed.");
  };

  const fromFile = async () => {
    setBusy("file");
    const result = await installFromFile(tree);
    setBusy(null);
    if (result?.ok) await settled(result, "Pack imported");
    else if (result?.error !== "cancelled") toast.error(result?.error || "Import failed.");
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Store className="size-4" /> {label}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[min(90vh,40rem)] max-w-3xl overflow-y-auto"
        // Undo in a notice belongs to what was just done here: pressing it leaves the marketplace open.
        onInteractOutside={(event) => {
          const { target } = event.detail.originalEvent;
          if (target instanceof Element && target.closest("[data-sonner-toaster]"))
            event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="capitalize">{tree} marketplace</DialogTitle>
          <DialogDescription>
            Install real capability packs into your FRIDAY workspace, or bring your own from a pack
            file or URL.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${tree}…`}
              aria-label={`Search the ${tree} marketplace`}
              className="pl-8"
            />
          </div>
          <Button variant="outline" size="sm" onClick={() => fromFile()} disabled={!supported}>
            {busy === "file" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <FileUp className="size-4" />
            )}
            Upload pack
          </Button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={category === c}
              onClick={() => setCategory(c)}
              className={`label-xs rounded-full border px-2.5 py-1 transition ${
                category === c
                  ? "border-primary/60 bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {c}
            </button>
          ))}
        </div>

        <ScrollArea className="h-[46vh] pr-3">
          <ul className="space-y-2">
            {packs.map((pack) => {
              const id = capabilityId(pack);
              const isInstalled = installed.has(id);
              const builtin = builtinTarget(pack);
              const plan = builtin ? builtinPlan(builtin, toolkits) : null;
              const isOn = Boolean(plan && !plan.changes.length && !plan.skipped.length);
              const update = isInstalled && newer(pack.version, held.get(id) ?? "");
              return (
                <li
                  key={id}
                  className="flex items-start justify-between gap-3 rounded-lg border border-border bg-card/40 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-foreground">{pack.name}</span>
                      <Badge variant="outline" className="label-xs">
                        {pack.category}
                      </Badge>
                      <span className={`label-xs ${riskTone[pack.risk]}`}>{pack.risk}</span>
                      <span className="text-meta text-muted-foreground">v{pack.version}</span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{pack.description}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {pack.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded bg-muted px-1.5 py-0.5 text-meta-sm text-muted-foreground"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                  {builtin ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!supported || busy === pack.slug || isOn}
                      title={`Built in to FRIDAY as ${builtin}; nothing is downloaded`}
                      onClick={() => askTurnOn(pack, builtin)}
                    >
                      {busy === pack.slug ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Power className="size-4" />
                      )}
                      {isOn ? "Built in · On" : "Built in · Turn on"}
                    </Button>
                  ) : (
                    <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                      {update ? (
                        <Button
                          size="sm"
                          disabled={!supported || busy === pack.slug}
                          title={`You have v${held.get(id)}. FRIDAY asks whether to replace it or keep both`}
                          onClick={() => askInstall(pack)}
                        >
                          <ArrowUpCircle className="size-4" />
                          Update
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant={isInstalled ? "outline" : "default"}
                        disabled={!supported || busy === pack.slug}
                        onClick={() => (isInstalled ? askRemove(pack) : askInstall(pack))}
                      >
                        {busy === pack.slug ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : isInstalled ? (
                          <Trash2 className="size-4" />
                        ) : (
                          <Download className="size-4" />
                        )}
                        {isInstalled ? "Remove" : "Install"}
                      </Button>
                    </span>
                  )}
                </li>
              );
            })}
            {!packs.length && (
              <li className="py-8 text-center text-xs text-muted-foreground">
                Nothing matches “{query}”.
              </li>
            )}
          </ul>
        </ScrollArea>

        <div className="flex items-center gap-2 border-t border-border pt-3">
          <Link2 className="size-4 text-muted-foreground" />
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://…/pack.json"
            aria-label="Address of a pack (JSON)"
            className="flex-1"
          />
          <Button size="sm" onClick={() => fromUrl()} disabled={!supported || busy === "url"}>
            {busy === "url" ? <Loader2 className="size-4 animate-spin" /> : null}
            Install from URL
          </Button>
        </div>

        {!supported && (
          <p className="text-note text-muted-foreground">
            Installing writes real folders into your workspace — available in the FRIDAY desktop
            app.
          </p>
        )}
        <ConfirmDialog pending={pending} onClose={() => setPending(null)} />
      </DialogContent>
    </Dialog>
  );
}
