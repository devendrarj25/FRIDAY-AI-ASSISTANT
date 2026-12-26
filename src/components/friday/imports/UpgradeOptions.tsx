/** How the next upgrade run works, and the button that starts it. The three switches keep what the owner chose. */
import { Loader2, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import type { ImportItem } from "@/lib/friday/import-engine";
import { SELECT_CLASS } from "../tools/tool-args";
import type { UpgradeDesk } from "./use-upgrade-desk";

export function UpgradeOptions({
  desk,
  items,
  picked,
  onPick,
}: {
  desk: UpgradeDesk;
  items: readonly ImportItem[];
  picked: ImportItem | undefined;
  onPick: (id: string) => void;
}) {
  const { options, setOption } = desk;
  return (
    <HudPanel title="Upgrade options" hint="for the next run">
      <ToggleRow
        label="Auto-debug and fix issues"
        hint="Repairs what needs no guess, in the staged copy"
        on={options.autoFix}
        onToggle={() => setOption("autoFix", !options.autoFix)}
      />
      <ToggleRow
        label="Run tests before applying"
        hint="FRIDAY's typecheck, lint and tests, when it changes her own code"
        on={options.runTests}
        onToggle={() => setOption("runTests", !options.runTests)}
      />
      <ToggleRow
        label="Keep rollback snapshot"
        hint="The files it replaces are backed up, so you can go back"
        on={options.keepBackup}
        onToggle={() => setOption("keepBackup", !options.keepBackup)}
      />
      <label className="label-xs mt-3 block text-muted-foreground" htmlFor="ver">
        Next version
      </label>
      <Input
        id="ver"
        value={options.version}
        onChange={(e) => setOption("version", e.target.value)}
        className="mt-1 h-8 border-primary/25 bg-surface font-mono text-xs"
      />
      <p className="mt-1 text-meta text-muted-foreground">
        Your name for this run. FRIDAY&apos;s own version only changes with a release.
      </p>
      <label className="label-xs mt-3 block text-muted-foreground" htmlFor="src">
        Source to upgrade from
      </label>
      <select
        id="src"
        value={picked?.id ?? ""}
        disabled={!items.length}
        onChange={(e) => onPick(e.target.value)}
        className={`${SELECT_CLASS} mt-1 w-full`}
      >
        {items.length ? (
          items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} · {item.fileCount} files
            </option>
          ))
        ) : (
          <option value="">No imports yet</option>
        )}
      </select>
      <Button
        className="mt-3 w-full"
        disabled={!picked || desk.running}
        title={!picked ? "Import something first" : desk.running ? "A run is going on" : undefined}
        onClick={() => picked && desk.start(picked)}
      >
        {desk.running ? <Loader2 className="size-4 animate-spin" /> : <Wand2 className="size-4" />}
        Analyse, test & stage upgrade
      </Button>
    </HudPanel>
  );
}
