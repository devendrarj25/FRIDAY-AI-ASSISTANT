import { useEffect, useState } from "react";
import { Wrench } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import { askConfirm } from "@/lib/friday/ask-owner";
import { projectLifecycle, rebuildProjection, tidyFabric } from "@/lib/friday/brain/memory-fabric";
import { peopleMemory } from "@/lib/friday/brain/people-memory";
import { MEMORY_ADDRESS } from "@/lib/friday/memory-sections";
import { forgetOwner, ownerSnapshot } from "@/lib/friday/owner-model";
import { preferences } from "@/lib/friday/preferences";
import { memory } from "@/lib/friday/self/memory-engine";
import { useMemory } from "@/lib/friday/self/use-self";
import { shouldRememberChats } from "@/lib/friday/settings-runtime";
import { usePreferences } from "@/lib/friday/use-preferences";

const page = (section: string) => ({ to: MEMORY_ADDRESS.path, search: { section } });

/**
 * How memory behaves, its upkeep, and what FRIDAY noticed. The memories themselves, their tiers, the private switches,
 * the snapshots and the files are on the Memory page, which this links to.
 */
export function MemorySettings() {
  const state = useMemory();
  const prefs = usePreferences();
  const [noticedTick, setNoticedTick] = useState(0);
  // Goals he states in chat or by voice land while this page is open, and the saved copy can arrive after it opens.
  useEffect(() => {
    const people = peopleMemory();
    void people.sync().catch(() => undefined);
    return people.subscribe(() => setNoticedTick((tick) => tick + 1));
  }, []);
  const isOn = (k: string) => prefs.toggles[k] === true;
  const flip = (k: string) => preferences.setToggle(k, !isOn(k));
  const goals = noticedTick >= 0 ? ownerSnapshot().goals : [];

  return (
    <div className="space-y-4">
      <HudPanel title="Memory Behaviour">
        <ToggleRow
          label="Memory optimization (compact and de-duplicate)"
          on={isOn("memOpt")}
          onToggle={() => flip("memOpt")}
        />
        <ToggleRow
          label="Auto clear expired working memory"
          on={isOn("autoClear")}
          onToggle={() => flip("autoClear")}
        />
        <ToggleRow
          label="Long term memory"
          on={isOn("longTerm")}
          onToggle={() => flip("longTerm")}
        />
        <ToggleRow
          label="Remember conversations automatically"
          on={shouldRememberChats()}
          onToggle={() => preferences.setToggle("rememberChats", !shouldRememberChats())}
        />
        <ToggleRow
          label="Snapshot memory before every self-update"
          on={isOn("memorySnapshot")}
          onToggle={() => flip("memorySnapshot")}
        />
        <ToggleRow
          label="Clear unpinned working memory when FRIDAY quits"
          on={isOn("clearWorkingOnQuit")}
          onToggle={() => flip("clearWorkingOnQuit")}
        />
        <SettingLinks
          lead="On the Memory page:"
          items={[
            { label: "Memories and tiers", ...page("memories") },
            { label: "Off the record, forget and sources", ...page("privacy") },
            { label: "Backup, export, import and mirror files", ...page("files") },
          ]}
        />
      </HudPanel>

      <HudPanel title="Upkeep" icon={Wrench} hint={`${state.items.length} item(s) stored`}>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            title="Look for records that contradict each other and settle verified episodic ones as knowledge"
            onClick={() => {
              const out = tidyFabric();
              const links = projectLifecycle(memory.getSnapshot().items);
              const many = (kind: string) => links.filter((row) => row.link === kind).length;
              const disagree = many("contradiction");
              const parts = [
                disagree ? `${disagree} pair(s) disagree` : "nothing disagrees",
                `${many("supersession")} replaced by a newer one`,
                `${out.promoted} settled as knowledge`,
              ];
              toast.success(`Memory checked: ${parts.join(", ")}.`);
            }}
          >
            Check memory health
          </Button>
          <Button
            size="sm"
            variant="outline"
            title="Rebuild the compiled lines and the link index from the stored records"
            onClick={() => {
              const rebuilt = rebuildProjection(memory.getSnapshot().items, Date.now());
              toast.success(
                `Index rebuilt from ${rebuilt.records.length} record(s), ${rebuilt.omitted.length} left out (forgotten, replaced or archived)`,
              );
            }}
          >
            Rebuild index
          </Button>
        </div>
        <SettingLinks
          lead="Compact and clear:"
          items={[{ label: "Memory, Backup & files", ...page("files") }]}
        />
      </HudPanel>
      <HudPanel title="What FRIDAY noticed">
        <p className="text-xs text-muted-foreground">
          Goals, habits, and names from this session. Local only.
        </p>
        <p className="mt-2 font-mono text-xs text-foreground">
          {goals.join(", ") || "No goals yet."}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="mt-2"
          onClick={async () => {
            const yes = await askConfirm({
              title: "Forget what FRIDAY noticed?",
              lines: ["The goals, habits and names of this session are forgotten."],
              confirmLabel: "Forget",
              destructive: true,
            });
            if (!yes) return;
            forgetOwner("all");
            setNoticedTick((tick) => tick + 1);
            toast.success("Forgotten");
          }}
        >
          Forget these notes
        </Button>
      </HudPanel>
    </div>
  );
}
