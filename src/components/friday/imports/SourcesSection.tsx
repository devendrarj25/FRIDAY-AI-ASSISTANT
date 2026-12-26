/** What was brought in and is not installed yet: what it is, where it goes, how it tested, and what to do with it. */
import {
  Boxes,
  Download,
  FlaskConical,
  Loader2,
  MoreHorizontal,
  PackageCheck,
  ShieldCheck,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import type { Tone } from "@/components/friday/tones";
import { formatBytes, imports, type ImportItem } from "@/lib/friday/import-engine";
import type { ImportDesk } from "./use-import-desk";
import type { UpgradeDesk } from "./use-upgrade-desk";

const STATE: Record<ImportItem["status"], { label: string; tone: Tone }> = {
  importing: { label: "being read", tone: "primary" },
  ready: { label: "ready", tone: "accent" },
  installed: { label: "installed", tone: "accent" },
  error: { label: "failed", tone: "destructive" },
};

function SourceRow({
  item,
  desk,
  upgrade,
}: {
  item: ImportItem;
  desk: ImportDesk;
  upgrade: UpgradeDesk;
}) {
  const state = item.approval
    ? { label: "waits for your yes", tone: "warning" as const }
    : STATE[item.status];
  const working =
    item.status === "importing" ||
    item.verified === "pending" ||
    desk.busyWith(`install:${item.id}`) ||
    desk.busyWith(`verify:${item.id}`) ||
    desk.busyWith(`packs:${item.id}`);
  const staged = Boolean(item.scanId);
  const archive = imports.archiveUrl(item);
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 rounded-ctl border border-border bg-surface px-3 py-2">
      <div className="min-w-[14rem] flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
          <span className="min-w-0 break-words">{item.name}</span>
          <StatusPill label={state.label} tone={state.tone} />
          {working ? <Loader2 className="size-3.5 animate-spin text-primary" /> : null}
        </p>
        <p className="truncate text-meta text-muted-foreground" title={item.origin}>
          {[
            item.kind ?? item.target,
            `${item.fileCount} files`,
            formatBytes(item.bytes),
            item.branch,
            item.license && item.license !== "none" ? item.license : "",
            ...item.stack,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {item.message ? (
          <p
            className={
              item.status === "error" ? "text-xs text-destructive" : "text-xs text-muted-foreground"
            }
          >
            {item.message}
          </p>
        ) : null}
        {item.destinations?.length ? (
          <p
            className="truncate text-meta text-primary"
            title={item.destinations.map((d) => `${d.dir} (${d.files})`).join("\n")}
          >
            →{" "}
            {item.destinations
              .slice(0, 4)
              .map((d) => `${d.dir} (${d.files})`)
              .join(", ")}
            {item.destinations.length > 4 ? ` and ${item.destinations.length - 4} more` : ""}
          </p>
        ) : null}
        {item.verifyMessage ? (
          <p
            className={
              item.verified === "failed"
                ? "text-xs text-destructive"
                : "text-xs text-muted-foreground"
            }
          >
            Test: {item.verifyMessage}
          </p>
        ) : null}
        {item.packVerify?.packs.length ? (
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {item.packVerify.packs.map((pack) => (
              <li key={`${pack.kind}:${pack.id}`} title={pack.detail}>
                <StatusPill
                  label={`${pack.id}: ${pack.ok ? "passed" : pack.skipped ? "not run" : "failed"}`}
                  tone={pack.ok ? "accent" : pack.skipped ? "muted" : "destructive"}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          disabled={working || !staged || Boolean(item.approval)}
          title={
            item.approval
              ? "It waits for your yes at the top of this page"
              : staged
                ? "Tests its packs, asks you, then puts each file where it belongs"
                : "It has no copy on this PC: import it again in the desktop app"
          }
          onClick={() => desk.install(item)}
        >
          <PackageCheck className="size-4" /> Install
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={working || !staged || upgrade.running}
          title={
            upgrade.running ? "A run is going on" : "Look for faults, repair and test it first"
          }
          onClick={() => upgrade.start(item)}
        >
          <Wand2 className="size-4" /> Upgrade
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" aria-label={`More for ${item.name}`}>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={working || !staged}
              onSelect={() => void desk.verifyPacks(item)}
            >
              <ShieldCheck className="size-4" /> Verify packs
            </DropdownMenuItem>
            <DropdownMenuItem disabled={working || !staged} onSelect={() => void desk.verify(item)}>
              <FlaskConical className="size-4" /> Verify with FRIDAY&apos;s own tests
            </DropdownMenuItem>
            {archive ? (
              <DropdownMenuItem asChild>
                <a href={archive} aria-label="Download archive">
                  <Download className="size-4" /> Download archive
                </a>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              disabled={item.status === "importing" || Boolean(item.approval)}
              onSelect={() => void desk.remove(item)}
            >
              <Trash2 className="size-4" /> Remove import
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

export function SourcesSection({
  desk,
  upgrade,
  onImport,
}: {
  desk: ImportDesk;
  upgrade: UpgradeDesk;
  onImport: () => void;
}) {
  return (
    <HudPanel title="Imported sources" hint={`${desk.items.length} not installed yet`}>
      {desk.items.length ? (
        <ul className="space-y-2">
          {desk.items.map((item) => (
            <SourceRow key={item.id} item={item} desk={desk} upgrade={upgrade} />
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={Boxes}
          title="Nothing imported yet"
          hint="Files, a folder, an address or a pasted text. Nothing is installed before you say so."
          action={
            <Button size="sm" onClick={onImport}>
              <Upload className="size-4" /> Import something
            </Button>
          }
        />
      )}
    </HudPanel>
  );
}
