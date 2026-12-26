/**
 * FRIDAY · desktop companion — settings panel.
 *
 * Everything here is live: each control writes straight through the character
 * IPC bridge to the real overlay window, and the health readout is the actual
 * asset/GPU probe reported by electron/character/runtime.cjs. In the browser
 * preview (no bridge) the panel explains that the companion is desktop-only
 * instead of pretending to work.
 */
import { livePoller } from "@/lib/friday/live-poll";
import { useCallback, useEffect, useState } from "react";
import { Download, Loader2, RotateCw, Trash2, Wrench } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HudPanel, StatusPill, ToggleRow, toneForStatus } from "@/components/friday/ui";
import { Slider } from "@/components/ui/slider";
import { Link } from "@tanstack/react-router";
import { characterBridge } from "@/lib/friday/character/bridge";
import { ErrorState } from "@/components/friday/PageStates";
import { SettingLinks } from "@/components/friday/settings/SettingLinks";
import type {
  CharacterHealth,
  CharacterPlacement,
  CharacterSettings,
} from "@/lib/friday/character/types";
import { cn } from "@/lib/utils";

const PLACEMENTS: { id: CharacterPlacement; label: string }[] = [
  { id: "free", label: "Free (drag)" },
  { id: "corner", label: "Screen corner" },
  { id: "active-window", label: "Follow active window" },
  { id: "title-bar", label: "On FRIDAY title bar" },
  { id: "mouse", label: "Near mouse" },
];

const CORNERS: CharacterSettings["corner"][] = [
  "bottom-right",
  "bottom-left",
  "top-right",
  "top-left",
];

const QUALITIES: CharacterSettings["quality"][] = ["high", "balanced", "battery"];

export function CompanionSettings() {
  const bridge = characterBridge();
  const [settings, setSettings] = useState<CharacterSettings | null>(null);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<{ lastError: string | null; recovered: number } | null>(
    null,
  );
  const [trackerSupported, setTrackerSupported] = useState(false);
  const [health, setHealth] = useState<CharacterHealth | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState("");
  const [asked, setAsked] = useState(0);

  const loadHealth = useCallback(async () => {
    if (!bridge) return;
    try {
      setHealth(await bridge.characterHealth());
    } catch {
      /* the runtime reports its own errors through health components */
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    void (async () => {
      try {
        const payload = await bridge.characterGet();
        if (!alive) return;
        setSettings(payload.settings);
        setRunning(payload.running);
        setStatus(payload.status);
        setTrackerSupported(payload.trackerSupported);
        setFailed("");
      } catch (error) {
        if (alive) setFailed(String((error as Error)?.message ?? error) || "no answer");
        return;
      }
      await loadHealth();
    })();
    // The overlay reports its own probe a moment after it starts.
    const off = livePoller().subscribe(
      "companion.health",
      () => loadHealth(),
      15_000,
      undefined,
      false,
    );
    return () => {
      alive = false;
      off();
    };
  }, [bridge, loadHealth, asked]);

  const patch = async (next: Partial<CharacterSettings>) => {
    if (!bridge) return;
    setSettings((prev) => (prev ? { ...prev, ...next } : prev));
    try {
      const payload = await bridge.characterSet(next);
      setSettings(payload.settings);
      setRunning(payload.running);
      setStatus(payload.status);
    } catch (error) {
      toast.error(`Could not apply — ${String((error as Error).message ?? error)}`);
    }
  };

  const maintenance = async (
    id: string,
    label: string,
    action: () => Promise<{ ok?: boolean; error?: string; health?: CharacterHealth }>,
  ) => {
    if (busy) return;
    setBusy(id);
    try {
      const result = await action();
      if (result?.health) setHealth(result.health);
      else await loadHealth();
      if (result && result.ok === false)
        toast.error(`${label} failed — ${result.error ?? "unknown"}`);
      else toast.success(`${label} complete`);
    } catch (error) {
      toast.error(`${label} failed — ${String((error as Error).message ?? error)}`);
    } finally {
      setBusy(null);
    }
  };

  if (!bridge) {
    return (
      <HudPanel title="Desktop Companion" hint="desktop only">
        <p className="text-sm text-muted-foreground">
          The 2D companion is a Windows desktop overlay. Open FRIDAY's installed app to enable it —
          it cannot run inside the browser preview.
        </p>
        <p className="mt-3 text-sm text-muted-foreground">
          The overlay itself renders the{" "}
          <Link to="/character" className="text-primary underline underline-offset-4">
            companion stage
          </Link>
          , which you can open here to preview her look and animations.
        </p>
      </HudPanel>
    );
  }

  if (!settings && failed) {
    return (
      <HudPanel title="Desktop Companion">
        <ErrorState
          title="The companion did not answer"
          error={failed}
          onRetry={() => {
            setFailed("");
            setAsked((n) => n + 1);
          }}
        />
      </HudPanel>
    );
  }

  if (!settings) {
    return (
      <HudPanel title="Desktop Companion">
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Reading companion state…
        </p>
      </HudPanel>
    );
  }

  return (
    <div className="space-y-4">
      <HudPanel
        title="Desktop Companion"
        hint={running ? "overlay running" : "overlay stopped"}
        actions={
          <div className="flex items-center gap-2">
            <StatusPill
              label={running ? "LIVE" : settings.enabled ? "STARTING" : "OFF"}
              tone={running ? "accent" : settings.enabled ? "warning" : "muted"}
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                maintenance("restart", "Restart", async () => {
                  await bridge.characterRestart();
                  return { ok: true };
                })
              }
              disabled={busy !== null || !settings.enabled}
              title={settings.enabled ? undefined : "Turn the companion on first"}
            >
              <RotateCw className="size-4" /> Restart
            </Button>
          </div>
        }
      >
        <ToggleRow
          label="Enable the 2D companion"
          hint="a transparent, always-on-top character driven by real FRIDAY state"
          on={settings.enabled}
          onToggle={() => {
            const next = !settings.enabled;
            void (next ? bridge.characterStart() : bridge.characterStop())
              .then(() => {
                setSettings((prev) => (prev ? { ...prev, enabled: next } : prev));
                setRunning(next);
                void loadHealth();
              })
              .catch((error: unknown) =>
                toast.error(
                  `The companion did not ${next ? "start" : "stop"}: ${String((error as Error)?.message ?? error)}`,
                ),
              );
          }}
        />
        <ToggleRow
          label="Start with FRIDAY"
          hint="show the companion as soon as the app boots"
          on={settings.autoStart}
          onToggle={() => void patch({ autoStart: !settings.autoStart })}
        />
        <ToggleRow
          label="Always on top"
          on={settings.alwaysOnTop}
          onToggle={() => void patch({ alwaysOnTop: !settings.alwaysOnTop })}
        />
        <ToggleRow
          label="Click-through when idle"
          hint="mouse events pass to the app underneath until you hover the character"
          on={settings.clickThrough}
          onToggle={() => void patch({ clickThrough: !settings.clickThrough })}
        />
        <ToggleRow
          label="Eye + head gaze tracking"
          hint={
            trackerSupported
              ? "follows the real cursor"
              : "cursor tracking unavailable on this system"
          }
          on={settings.gaze}
          onToggle={() => void patch({ gaze: !settings.gaze })}
        />
        <ToggleRow
          label="Speech bubble"
          hint="shows the line FRIDAY is actually speaking"
          on={settings.speechBubble}
          onToggle={() => void patch({ speechBubble: !settings.speechBubble })}
        />
        <ToggleRow
          label="Mini chat on the overlay"
          hint="typed there, requests run through the same brain as the main window"
          on={settings.miniChat}
          onToggle={() => void patch({ miniChat: !settings.miniChat })}
        />
        <ToggleRow
          label="Reduce motion"
          hint="calmer idle animation, lighter on the GPU. Only the companion; the app has its own switch in Appearance"
          on={settings.reduceMotion}
          onToggle={() => void patch({ reduceMotion: !settings.reduceMotion })}
        />
        <ToggleRow
          label="Hide over fullscreen apps"
          on={settings.hideOnFullscreen}
          onToggle={() => void patch({ hideOnFullscreen: !settings.hideOnFullscreen })}
        />
        <ToggleRow
          label="Hide when FRIDAY is idle"
          on={settings.hideWhenIdle}
          onToggle={() => void patch({ hideWhenIdle: !settings.hideWhenIdle })}
        />
        <ToggleRow
          label="Greet on start"
          on={settings.greeting}
          onToggle={() => void patch({ greeting: !settings.greeting })}
        />
        <SettingLinks
          lead="In their own place:"
          items={[
            {
              label: "Speak replies in Auto mode",
              section: "voice",
              tab: "overview",
              setting: "Speak FRIDAY's replies out loud in auto mode",
            },
            { label: "Reduce motion in the app", section: "appearance", setting: "Reduce motion" },
          ]}
        />

        {status?.lastError ? (
          <p className="mt-3 rounded-ctl border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-meta text-destructive">
            {status.lastError}
            {status.recovered ? ` · recovered ${status.recovered}×` : ""}
          </p>
        ) : null}
      </HudPanel>

      <HudPanel title="Placement & Rendering">
        <p className="label-xs text-muted-foreground">Placement</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {PLACEMENTS.map((p) => (
            <Chip
              key={p.id}
              label={p.label}
              active={settings.placement === p.id}
              onClick={() => patch({ placement: p.id })}
            />
          ))}
        </div>

        {settings.placement === "corner" ? (
          <>
            <p className="label-xs mt-3 text-muted-foreground">Corner</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {CORNERS.map((c) => (
                <Chip
                  key={c}
                  label={c.replace("-", " ")}
                  active={settings.corner === c}
                  onClick={() => patch({ corner: c })}
                />
              ))}
            </div>
          </>
        ) : null}

        <p className="label-xs mt-3 text-muted-foreground">Quality</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {QUALITIES.map((q) => (
            <Chip
              key={q}
              label={q}
              active={settings.quality === q}
              onClick={() => patch({ quality: q })}
            />
          ))}
        </div>

        <div className="mt-4 space-y-3">
          <SliderRow
            label="Size"
            detail={`${settings.width} px`}
            value={settings.width}
            min={120}
            max={520}
            step={10}
            onChange={(v) => void patch({ width: v })}
          />
          <SliderRow
            label="Opacity"
            detail={`${Math.round(settings.opacity * 100)}%`}
            value={Math.round(settings.opacity * 100)}
            min={20}
            max={100}
            step={5}
            onChange={(v) => void patch({ opacity: v / 100 })}
          />
          <SliderRow
            label="Follow speed"
            detail={settings.followSpeed.toFixed(2)}
            value={Math.round(settings.followSpeed * 100)}
            min={5}
            max={100}
            step={5}
            onChange={(v) => void patch({ followSpeed: v / 100 })}
          />
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              bridge
                .characterResetPosition()
                .then(() => toast.success("She is back at her first place"))
                .catch((error: unknown) =>
                  toast.error(`That did not work: ${String((error as Error)?.message ?? error)}`),
                )
            }
          >
            Reset position
          </Button>
        </div>
      </HudPanel>

      <HudPanel
        title="Companion Assets & Health"
        hint={health ? `asset ${health.assetVersion}` : "probing"}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => maintenance("install", "Install", () => bridge.characterInstall())}
              disabled={busy !== null}
            >
              {busy === "install" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Download className="size-4" />
              )}
              Install
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => maintenance("repair", "Repair", () => bridge.characterRepair())}
              disabled={busy !== null}
            >
              {busy === "repair" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Wrench className="size-4" />
              )}
              Repair
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => maintenance("update", "Update", () => bridge.characterUpdate())}
              disabled={busy !== null}
            >
              {busy === "update" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RotateCw className="size-4" />
              )}
              Update
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => maintenance("remove", "Remove", () => bridge.characterRemove())}
              disabled={busy !== null}
            >
              {busy === "remove" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Trash2 className="size-4" />
              )}
              Remove
            </Button>
          </div>
        }
      >
        {health ? (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Fact k="Installed" v={health.installedVersion ?? "not installed"} />
              <Fact k="Up to date" v={health.outdated ? "update available" : "yes"} />
              <Fact k="GPU acceleration" v={health.gpu.accelerated ? "on" : "software"} />
              <Fact k="WebGL2" v={health.gpu.webgl2 || "unknown"} />
              <Fact
                k="Last probe"
                v={
                  health.probe
                    ? `${health.probe.fps} fps · ${health.probe.frameMs.toFixed(1)} ms · ${health.probe.api}`
                    : "waiting for overlay"
                }
              />
              <Fact k="Assets folder" v={health.root ?? "—"} />
            </div>
            <div className="space-y-1.5">
              {health.components.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between gap-3 border-b border-border/60 pb-1.5 last:border-0"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm text-foreground">{c.label}</p>
                    <p className="truncate text-meta-sm text-muted-foreground">
                      {c.detail || c.location}
                    </p>
                  </div>
                  <StatusPill label={c.status.toUpperCase()} tone={toneForStatus(c.status)} />
                </div>
              ))}
            </div>
            {health.probe?.error ? (
              <p className="text-meta text-destructive">{health.probe.error}</p>
            ) : null}
          </div>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Reading companion health…
          </p>
        )}
      </HudPanel>
    </div>
  );
}

function Chip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "rounded-ctl border px-2.5 py-1 text-meta capitalize transition-colors",
        active
          ? "border-primary/50 bg-primary/12 text-primary"
          : "border-primary/20 text-muted-foreground hover:border-primary/40 hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
}

function SliderRow({
  label,
  detail,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  detail: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <p className="label-xs text-muted-foreground">{label}</p>
        <span className="text-meta text-primary">{detail}</span>
      </div>
      <Slider
        aria-label={label}
        value={[value]}
        min={min}
        max={max}
        step={step}
        onValueChange={(next) => onChange(Number(next[0] ?? value))}
      />
    </div>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <p className="label-xs text-muted-foreground">{k}</p>
      <div className="hud-tile mt-1 truncate rounded-ctl px-2.5 py-1.5 font-mono text-xs text-foreground">
        {v}
      </div>
    </div>
  );
}
