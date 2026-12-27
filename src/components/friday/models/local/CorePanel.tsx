import { useEffect, useState } from "react";
import { HardDriveDownload } from "lucide-react";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { desktopApi, type CoreStatus } from "@/lib/friday/desktop";
import { coreLine } from "@/lib/friday/models-local";
import { preferences } from "@/lib/friday/preferences";
import { useLivePoll } from "@/lib/friday/use-live-poll";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useRunnerFlow } from "./use-runner-flow";

const CORE = {
  id: "friday-core",
  name: "FRIDAY Core",
  pkg: "friday-core",
  officialPage: "",
  stopHint: "",
};

/**
 * FRIDAY Core, the local brain engine that is off until the owner turns it on: the one switch, its real state and its
 * install. The state is the read-only `brainCoreStatus` call (never a key, port or endpoint), on the shared poller while
 * this panel is open and again when the switch changes. Install asks for a second click like every engine here.
 */
export function CorePanel() {
  const on = usePreferences().toggles["brainCoreEnabled"] === true;
  const desktop = desktopApi() !== null;
  const flow = useRunnerFlow();
  const [status, setStatus] = useState<CoreStatus | null>(null);
  const { error, refresh } = useLivePoll(
    "brain.core-status",
    async () => {
      const read = desktopApi()?.brainCoreStatus;
      if (!read) throw new Error("Core status is not available in this build");
      setStatus(await read());
    },
    8_000,
    desktop,
  );
  useEffect(() => {
    if (desktop) void refresh();
  }, [on, desktop, refresh]);
  const note = flow.notes[CORE.id];

  return (
    <HudPanel title="FRIDAY Core" hint="her own brain engine on this PC">
      <ToggleRow
        label="FRIDAY Core (local brain engine)"
        hint="Off by default"
        on={on}
        onToggle={() => preferences.setToggle("brainCoreEnabled", !on)}
      />
      <p role="status" className="mt-2 text-note text-muted-foreground">
        {coreLine({ desktop, error, status, on })}
      </p>
      <p className="mt-1 text-meta-sm text-muted-foreground">
        This is FRIDAY&apos;s own trained brain. Ordinary models run on llama.cpp without it.
      </p>
      {note ? <p className="mt-1 text-note text-muted-foreground">{note}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {status?.installed ? null : (
          <Button
            size="sm"
            variant="outline"
            disabled={!desktop}
            onClick={() => flow.install(CORE)}
          >
            <HardDriveDownload className="size-4" aria-hidden="true" />
            {flow.confirmingInstall(CORE.id) ? "Confirm install" : "Install FRIDAY Core"}
          </Button>
        )}
        {desktop && error ? (
          <Button size="sm" variant="outline" onClick={() => refresh()}>
            Retry
          </Button>
        ) : null}
      </div>
    </HudPanel>
  );
}
