/**
 * A toolkit's own settings in its Details: the home city and units Weather uses when no place is named, and the HTTP
 * client's "Allow local network addresses" switch. They live in main (`toolkitSettings` in settings.json), are read
 * with `toolpacks:toolkit-settings` and saved with `toolpacks:toolkit-settings-set`, which checks every value and takes
 * a change only from FRIDAY's own window. FRIDAY's own ports stay refused even with local addresses on.
 */
import { useCallback, useEffect, useState } from "react";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import { deferEffect } from "@/lib/friday/defer-effect";
import { TOOLKIT_SETTING_FIELDS, type ToolkitSettings } from "./tool-model";

type SettingsBridge = {
  toolkitSettings?: () => Promise<{ ok?: boolean; settings?: ToolkitSettings } | null>;
  setToolkitSettings?: (
    patch: ToolkitSettings,
  ) => Promise<{ ok?: boolean; settings?: ToolkitSettings; error?: string } | null>;
};

const bridge = () => desktopApi() as unknown as SettingsBridge | null;

export function ToolkitSettingsFields({ toolkitId, name }: { toolkitId: string; name: string }) {
  const fields = TOOLKIT_SETTING_FIELDS[toolkitId] ?? [];
  const [stored, setStored] = useState<ToolkitSettings | null>(null);
  const [city, setCity] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const api = bridge();
    if (!api?.toolkitSettings) {
      setError("Toolkit settings are kept by the FRIDAY desktop app.");
      return;
    }
    const result = await safeCall("toolpacks:toolkit-settings", () => api.toolkitSettings?.(), {
      fallback: null,
    });
    if (!result?.ok) {
      setError("The toolkit settings could not be read.");
      return;
    }
    setError(null);
    setStored(result.settings ?? {});
    setCity(result.settings?.homeCity ?? "");
  }, []);

  useEffect(
    () => (fields.length ? deferEffect(() => void load()) : undefined),
    [load, fields.length],
  );

  const save = async (patch: ToolkitSettings, done: string) => {
    const api = bridge();
    if (!api?.setToolkitSettings) return;
    setSaving(true);
    try {
      const result = await safeCall(
        "toolpacks:toolkit-settings-set",
        () => api.setToolkitSettings?.(patch),
        { fallback: null },
      );
      if (!result?.ok) {
        toast.error(result?.error || "The setting could not be saved. Nothing was changed.");
        return;
      }
      setStored(result.settings ?? {});
      setCity(result.settings?.homeCity ?? "");
      toast.success(`${name}: ${done}`);
    } finally {
      setSaving(false);
    }
  };

  if (!fields.length) return null;
  if (error)
    return (
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">Settings — </span>
        <span className="text-destructive">{error}</span>
        <Button size="sm" variant="ghost" className="h-7 px-2 text-note" onClick={() => load()}>
          Retry
        </Button>
      </p>
    );
  if (!stored)
    return (
      <p className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="size-3 animate-spin" /> Reading settings…
      </p>
    );
  return (
    <div className="space-y-1.5" aria-label={`Settings of ${name}`}>
      {fields.includes("homeCity") ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">Home city — </span>
          <Input
            aria-label="Home city"
            value={city}
            maxLength={80}
            placeholder="Used when you name no place"
            onChange={(event) => setCity(event.target.value)}
            className="h-7 w-56 text-meta"
          />
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 text-note"
            disabled={saving || city.trim() === (stored.homeCity ?? "")}
            title={city.trim() === (stored.homeCity ?? "") ? "Nothing was changed yet" : undefined}
            onClick={() =>
              save(
                { homeCity: city },
                city.trim() ? `home city is ${city.trim()}.` : "home city cleared.",
              )
            }
          >
            <Save className="size-3" />
            Save
          </Button>
        </div>
      ) : null}
      {fields.includes("units") ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">Units — </span>
          <select
            aria-label="Units"
            value={stored.units ?? "metric"}
            disabled={saving}
            onChange={(event) =>
              void save(
                { units: event.target.value as "metric" | "imperial" },
                `units are ${event.target.value}.`,
              )
            }
            className="h-7 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
          >
            <option value="metric">Metric</option>
            <option value="imperial">Imperial</option>
          </select>
        </div>
      ) : null}
      {fields.includes("httpAllowLocal") ? (
        <label className="flex flex-wrap items-center gap-2">
          <Switch
            aria-label="Allow local network addresses"
            checked={stored.httpAllowLocal === true}
            disabled={saving}
            onCheckedChange={(next) =>
              void save(
                { httpAllowLocal: next },
                next ? "local network addresses allowed." : "local network addresses blocked.",
              )
            }
          />
          <span>Allow local network addresses</span>
          <span className="text-note text-muted-foreground">
            Off keeps requests to the internet only. FRIDAY's own ports stay blocked either way.
          </span>
        </label>
      ) : null}
    </div>
  );
}
