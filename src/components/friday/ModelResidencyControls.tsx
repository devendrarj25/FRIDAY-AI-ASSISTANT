import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FilterTabs } from "@/components/friday/ui";
import { IDLE_PRESETS, idlePresetFor, useKeepLoaded } from "@/lib/friday/capability-runtime";
import { desktopApi } from "@/lib/friday/desktop";

/** "Keep loaded" for one local model: pinned models are never released by the idle timer. Hidden outside the desktop app. */
export function KeepLoadedButton({
  modelId,
  name,
  labelled = false,
}: {
  modelId: string;
  name: string;
  /** Say "Keep loaded" in words next to the pin (the Live Runtime rows); the icon alone is for tight rows. */
  labelled?: boolean;
}) {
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
      {labelled ? (pinned ? "Kept loaded" : "Keep loaded") : null}
    </Button>
  );
}

/**
 * The "release after idle" choice: Short, Normal or Long, with the minutes it means. The value is the main process's own
 * setting (`modelIdleMinutes`), read once and written on a click. Hidden outside the desktop app, where nothing is
 * released by a timer.
 */
export function IdleReleaseTabs() {
  const [minutes, setMinutes] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState("");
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

  if (!api?.setModelIdleMinutes) {
    return (
      <span className="text-meta text-muted-foreground">
        The release time is set in the FRIDAY desktop app.
      </span>
    );
  }
  const choose = async (key: string) => {
    const preset = IDLE_PRESETS.find((item) => item.id === key);
    if (!preset) return;
    const before = minutes;
    setMinutes(preset.minutes);
    setSaving(true);
    setFailed("");
    try {
      const saved = await api.setModelIdleMinutes?.(preset.minutes);
      if (saved?.minutes) setMinutes(saved.minutes);
    } catch {
      setMinutes(before);
      setFailed("Could not change the release time");
      toast.error("Could not change the release time");
    } finally {
      setSaving(false);
    }
  };
  const current = idlePresetFor(minutes ?? -1)?.id ?? "";
  return (
    <div className="flex flex-wrap items-center gap-2" aria-busy={saving}>
      <span className="text-meta text-muted-foreground" role="status">
        {failed || (minutes ? `Release after ${minutes} min` : "Reading the release time…")}
      </span>
      <FilterTabs
        tabs={IDLE_PRESETS.map((preset) => ({ key: preset.id, label: preset.label }))}
        value={current}
        onChange={(key) => void choose(key)}
      />
    </div>
  );
}
