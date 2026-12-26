/**
 * FRIDAY · Settings -> Updates -> Repair and remove.
 *
 * The in-app way to the real uninstaller. FRIDAY asks in a native dialog, closes, and the uninstaller runs
 * (electron/app-uninstall.cjs). Keep my data leaves the data folder, installations and downloads where they are, so a
 * reinstall continues from them; Erase all data removes the folder when FRIDAY made it, and asks about files she did not make. To repair or reinstall,
 * install the full installer again from Download and install: it keeps your data. The portable build has no uninstaller.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  uninstallApp,
  uninstallInfo,
  type UninstallInfo,
  type UninstallMode,
} from "@/lib/friday/desktop";

type Load = "loading" | "ready" | "error";

export function RepairAndRemove() {
  const [info, setInfo] = useState<UninstallInfo | null>(null);
  const [load, setLoad] = useState<Load>("loading");
  const [busy, setBusy] = useState<UninstallMode | null>(null);
  const [error, setError] = useState("");

  const read = useCallback(async () => {
    setLoad("loading");
    try {
      const next = await uninstallInfo();
      setInfo(next);
      setLoad(next ? "ready" : "error");
    } catch {
      setInfo(null);
      setLoad("error");
    }
  }, []);

  useEffect(() => deferEffect(() => void read()), [read]);

  const run = async (mode: UninstallMode) => {
    setBusy(mode);
    setError("");
    try {
      const result = await uninstallApp(mode);
      if (result.ok) {
        toast.success(
          mode === "erase"
            ? "FRIDAY is closing and will erase all her data."
            : "FRIDAY is closing and will uninstall. Your data stays.",
        );
      } else if (!result.declined) {
        setError(result.error ?? "The uninstaller did not start.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "The uninstaller did not start.");
    } finally {
      setBusy(null);
    }
  };

  const unavailable = load === "ready" && info && !info.supported;
  return (
    <HudPanel
      title="Repair and remove"
      icon={Trash2}
      hint="Uninstall from inside FRIDAY. To repair or reinstall, install the full installer again from Download and install: your data stays."
      actions={
        <StatusPill
          label={
            load === "loading"
              ? "checking"
              : load === "error"
                ? "unavailable"
                : info?.supported
                  ? "installed"
                  : "not installed"
          }
          tone={info?.supported ? "primary" : "muted"}
        />
      }
    >
      <div className="space-y-3 text-xs" aria-live="polite">
        {load === "loading" ? (
          <p className="text-muted-foreground">Checking how FRIDAY is installed...</p>
        ) : null}
        {load === "error" ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-warning">
              FRIDAY could not read how she is installed. Use Windows Settings, Apps, to remove her.
            </p>
            <Button size="sm" variant="outline" onClick={() => read()}>
              Retry
            </Button>
          </div>
        ) : null}
        {unavailable ? <p className="text-muted-foreground">{info?.reason}</p> : null}
        {load === "ready" && info?.supported ? (
          <>
            <p className="text-muted-foreground">
              Your data folder is <span className="text-foreground">{info.root}</span>. The
              uninstaller is the same one Windows Apps and the Start menu run.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => run("keep")}
              >
                {busy === "keep" ? "Starting..." : "Uninstall, keep my data"}
              </Button>
              {info.eraseAvailable ? (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy !== null}
                  onClick={() => run("erase")}
                >
                  {busy === "erase" ? "Starting..." : "Uninstall and erase all data"}
                </Button>
              ) : null}
            </div>
            <p className="text-muted-foreground">
              {(info.wholeFolder ?? info.owned)
                ? info.source
                  ? "Erase all data removes everything of FRIDAY's from this folder. It is also her source folder: she asks whether the source code goes too."
                  : "Erase all data removes everything of FRIDAY's and the folder itself."
                : "FRIDAY did not make this folder, so erase removes only her own data folders and keeps your other files."}{" "}
              Files FRIDAY did not make are named and go only after a yes of their own. FRIDAY asks
              before anything happens.
            </p>
          </>
        ) : null}
        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive">
            <span>{error}</span>
            <Button size="sm" variant="outline" onClick={() => read()}>
              Retry
            </Button>
          </div>
        ) : null}
      </div>
    </HudPanel>
  );
}
