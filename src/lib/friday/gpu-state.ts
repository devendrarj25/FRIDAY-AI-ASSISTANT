/**
 * The GPU state, renderer side: one read of electron/gpu-manager.cjs (the adapter FRIDAY computes on, whether the window
 * draws in hardware, the free video memory, and the one human reason for any fallback) and the two choices the owner
 * makes: Graphics acceleration (Auto, On, Off; applies from the next start) and Compute (Auto, GPU, CPU).
 * It never changes a Windows setting by itself: "Use the fast graphics card" runs only when the owner presses it.
 */
import { useCallback, useEffect, useState } from "react";
import { deferEffect } from "@/lib/friday/defer-effect";
import { desktopApi, isDesktopApp, restartApp } from "@/lib/friday/desktop";
import { preferences } from "@/lib/friday/preferences";

export type GraphicsMode = "auto" | "on" | "off";
export type ComputeMode = "auto" | "gpu" | "cpu";

export type GpuState = {
  adapters: Array<{
    name: string;
    vendor: string;
    integrated: boolean;
    vramGb: number | null;
    inUse: boolean;
  }>;
  compute: {
    adapter: string;
    vendor: string;
    discrete: boolean;
    onGpu: boolean;
    mode: ComputeMode;
  };
  rendering: { mode: GraphicsMode; software: boolean; reason: string };
  vram: { totalMb: number; usedMb: number; freeMb: number | null } | null;
  reasons: string[];
  /** The plain sentence for each reason that is a note about the card, not a fallback, keyed by its code. */
  notes?: Record<string, string>;
  fallback: { active: boolean; code: string; text: string };
  /** How the window draws on a hybrid PC (the graphics report); `discrete` names the fast card, or is empty. */
  window?: { integratedActive: boolean; discrete: string; forced: boolean };
  headline: string;
  needsOwner: boolean;
};

export type GpuView = {
  state: GpuState | null;
  saved: boolean;
  mode: { graphics: GraphicsMode; compute: ComputeMode };
  appliedGraphics: GraphicsMode;
};

type Bridge = {
  gpuState?: (options?: { fresh?: boolean }) => Promise<GpuView>;
  gpuSetMode?: (change: {
    graphics?: GraphicsMode;
    compute?: ComputeMode;
  }) => Promise<{ ok: boolean; mode: GpuView["mode"]; restartNeeded: boolean }>;
  gpuUseFastCard?: () => Promise<{ ok: boolean; message?: string }>;
};

const bridge = () => desktopApi() as unknown as Bridge | undefined;

export const GRAPHICS_OPTIONS: ReadonlyArray<{ id: GraphicsMode; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "on", label: "On" },
  { id: "off", label: "Off" },
];
export const COMPUTE_OPTIONS: ReadonlyArray<{ id: ComputeMode; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "gpu", label: "GPU" },
  { id: "cpu", label: "CPU" },
];

export type GpuStatus = "loading" | "ready" | "error" | "no-desktop";

/** The state with its loading, error and no-desktop (browser preview) states, the two setters and the owner's buttons. */
export function useGpuState() {
  const [view, setView] = useState<GpuView | null>(null);
  const [status, setStatus] = useState<GpuStatus>(isDesktopApp() ? "loading" : "no-desktop");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async (fresh = false) => {
    const api = bridge();
    if (!api?.gpuState) {
      setStatus("no-desktop");
      return "";
    }
    setStatus((current) => (current === "ready" ? current : "loading"));
    try {
      const next = await api.gpuState({ fresh });
      setView(next);
      setError("");
      setStatus("ready");
      // The old cosmetic toggle migrates once: a stored "off" becomes graphics Off when nothing is saved yet.
      if (!next.saved && preferences.getSnapshot().toggles["gpuRender"] === false) {
        const migrated = await api.gpuSetMode?.({ graphics: "off" });
        if (migrated?.ok) setView(await api.gpuState({ fresh: true }));
      }
      return "";
    } catch (failure) {
      const why = failure instanceof Error ? failure.message : String(failure);
      setError(why);
      setStatus("error");
      return why;
    }
  }, []);

  useEffect(() => {
    const cancel = deferEffect(() => void load());
    const onFocus = () => void load(true);
    window.addEventListener("focus", onFocus);
    return () => {
      cancel();
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  const setMode = useCallback(
    async (change: { graphics?: GraphicsMode; compute?: ComputeMode }) => {
      const out = await bridge()?.gpuSetMode?.(change);
      if (out?.ok && change.graphics) {
        // Keeps the window's own effects class in step (styles.css no-gpu) with the owner's choice.
        preferences.setToggle("gpuRender", change.graphics !== "off");
      }
      setMessage(
        out?.ok
          ? out.restartNeeded
            ? "Saved. Graphics acceleration applies from the next start."
            : "Saved."
          : "FRIDAY could not save this choice.",
      );
      await load(true);
      return out;
    },
    [load],
  );

  const pinFastCard = useCallback(async () => {
    const out = await bridge()?.gpuUseFastCard?.();
    setMessage(out?.message || (out?.ok ? "Done." : "Windows did not accept the change."));
    await load(true);
    return out;
  }, [load]);

  const restartNow = useCallback(() => restartApp("graphics-setting"), []);

  return {
    view,
    status,
    error,
    message,
    /** The owner asked: the answer is said, also when nothing changed. */
    reload: async () => {
      const failed = await load(true);
      setMessage(
        failed ? `The graphics card could not be read: ${failed}` : "Read again just now.",
      );
    },
    setMode,
    pinFastCard,
    restartNow,
  };
}
