import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  IDLE_PRESETS,
  idlePresetFor,
  loadedNowLine,
  routeLineOf,
  useKeepLoaded,
  useRuntimeStatus,
} from "@/lib/friday/capability-runtime";
import { desktopApi } from "@/lib/friday/desktop";

/** "Keep loaded" for one local model: pinned models are never released by the idle timer. Hidden outside the desktop app. */
export function KeepLoadedButton({ modelId, name }: { modelId: string; name: string }) {
  const keep = useKeepLoaded();
  if (!keep.supported) return null;
  const pinned = keep.ids.includes(modelId);
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-pressed={pinned}
      aria-label={`${pinned ? "Release" : "Keep loaded"}: ${name}`}
      title={pinned ? "Kept loaded: press to release after idle" : "Keep loaded between requests"}
      onClick={() =>
        keep.toggle(modelId).then((ok) => {
          if (!ok) toast.error(`Could not change keep loaded for ${name}`);
        })
      }
    >
      <Pin className={pinned ? "size-3.5 text-primary" : "size-3.5"} />
    </Button>
  );
}

/**
 * What is loaded now and how long an idle model stays: the status line from the governor, the last route, and the
 * Short / Normal / Long release choice. Loading, error with Retry and offline states are shown, never a blank.
 */
export function ResidencyStatus() {
  const { phase, status, error, refresh } = useRuntimeStatus();
  const [minutes, setMinutes] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const api = desktopApi();

  useEffect(() => {
    let live = true;
    void api
      ?.modelIdleMinutes?.()
      .then((answer) => live && setMinutes(Number(answer?.minutes) || 10))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api]);

  if (phase === "offline") {
    return (
      <p className="text-note text-muted-foreground">
        What is loaded is reported by the FRIDAY desktop app.
      </p>
    );
  }
  if (phase === "loading") {
    return (
      <p role="status" className="text-note text-muted-foreground">
        Reading what is loaded…
      </p>
    );
  }
  const choose = async (next: number) => {
    const before = minutes;
    setMinutes(next);
    setSaving(true);
    try {
      const saved = await api?.setModelIdleMinutes?.(next);
      if (saved?.minutes) setMinutes(saved.minutes);
    } catch {
      setMinutes(before);
      toast.error("Could not change the release time");
    } finally {
      setSaving(false);
    }
  };
  const route = routeLineOf(status?.route);
  return (
    <div className="space-y-2">
      {phase === "error" ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="text-note text-destructive">{error}</p>
          <Button size="sm" variant="outline" onClick={() => refresh()}>
            Retry
          </Button>
        </div>
      ) : null}
      <p className="text-note text-muted-foreground" role="status">
        Loaded now: {loadedNowLine(status)}
        {route ? ` · Last route: ${route}` : ""}
      </p>
      {api?.setModelIdleMinutes ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="label-xs text-muted-foreground" id="idle-release-label">
            Release after idle
          </span>
          <div role="group" aria-labelledby="idle-release-label" className="flex flex-wrap gap-2">
            {IDLE_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                size="sm"
                variant={idlePresetFor(minutes ?? -1)?.id === preset.id ? "default" : "outline"}
                className="h-7 px-3 text-xs"
                aria-pressed={idlePresetFor(minutes ?? -1)?.id === preset.id}
                disabled={saving}
                onClick={() => choose(preset.minutes)}
              >
                {preset.label} ({preset.minutes} min)
              </Button>
            ))}
          </div>
          <span className="text-meta-sm text-muted-foreground">
            Kept-loaded models are never released.
          </span>
        </div>
      ) : null}
    </div>
  );
}
