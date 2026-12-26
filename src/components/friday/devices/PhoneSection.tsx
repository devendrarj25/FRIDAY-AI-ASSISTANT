/** Android phones on a cable: what each one is, open an app on it, show its screen here. */
import { useState } from "react";
import { Cable, Loader2, MonitorSmartphone, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { devices as store, type AndroidDevice, type DevicesState } from "@/lib/friday/devices";
import { DeviceNote } from "./DeviceNote";
import type { Guard } from "./use-guard";

export function PhoneSection({ state, guard }: { state: DevicesState; guard: Guard }) {
  return (
    <HudPanel title="Phone by cable" hint="USB debugging" icon={Cable}>
      <p className="mb-3 text-xs text-muted-foreground">
        FRIDAY never asks for your phone&apos;s PIN or pattern. Unlock the phone yourself and
        approve “Allow USB debugging from this computer” — that trust is what grants access, and you
        can revoke it on the phone at any time.
      </p>
      <DeviceNote text={state.androidNote} onRetry={() => void store.refresh()} />
      {state.android.length ? (
        <ul className="space-y-3">
          {state.android.map((device) => (
            <Phone key={device.serial} device={device} guard={guard} />
          ))}
        </ul>
      ) : state.working === "refresh" ? (
        <LoadingState label="Looking for a phone on the cable…" rows={2} />
      ) : state.androidNote ? null : (
        <EmptyState
          icon={Smartphone}
          title="No phone connected by cable."
          hint="On the phone, turn on Developer options and USB debugging, plug it in, then press Refresh."
        />
      )}
    </HudPanel>
  );
}

function Phone({ device, guard: { busy, guard } }: { device: AndroidDevice; guard: Guard }) {
  // Each phone has its own field: with two of them, a name typed for one never opens on the other.
  const [app, setApp] = useState("");
  return (
    <li className="rounded-surface border border-border/60 p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
        <Smartphone className="size-4" aria-hidden="true" />
        {device.model}
        <StatusPill
          label={device.authorized ? "ready" : device.state}
          tone={device.authorized ? "accent" : "warning"}
        />
      </div>
      <p className="font-mono text-meta text-muted-foreground">{device.serial}</p>
      {device.hint ? <p className="mt-1 text-xs text-warning">{device.hint}</p> : null}
      {device.authorized ? (
        <form
          className="mt-3 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void guard(`open:${device.serial}`, `Opened ${app.trim()} on ${device.model}.`, () =>
              store.openApp(app.trim(), device.serial),
            );
          }}
        >
          <Input
            value={app}
            onChange={(event) => setApp(event.target.value)}
            placeholder="App name or package"
            aria-label={`App to open on ${device.model}`}
            className="h-8 w-52"
          />
          <Button
            size="sm"
            type="submit"
            variant="outline"
            disabled={!app.trim() || busy !== null}
            title={app.trim() ? undefined : "Type the name of an app first"}
          >
            {busy === `open:${device.serial}` ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Smartphone className="size-4" />
            )}
            Open
          </Button>
          <Button
            size="sm"
            type="button"
            variant="outline"
            disabled={busy !== null}
            onClick={() =>
              void guard(
                `mirror:${device.serial}`,
                `The screen of ${device.model} opens in its own window.`,
                () => store.mirror(device.serial),
              )
            }
          >
            {busy === `mirror:${device.serial}` ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <MonitorSmartphone className="size-4" />
            )}
            Mirror screen
          </Button>
        </form>
      ) : null}
    </li>
  );
}
