/** What Windows has paired by Bluetooth, a search for what is near, and the media keys. */
import {
  Bluetooth,
  Loader2,
  Pause,
  Play,
  Search,
  SkipBack,
  SkipForward,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { devices as store, type BluetoothDevice, type DevicesState } from "@/lib/friday/devices";
import { DeviceNote } from "./DeviceNote";
import type { Guard } from "./use-guard";

const MEDIA: { command: string; label: string; icon: LucideIcon }[] = [
  { command: "previous", label: "Previous", icon: SkipBack },
  { command: "play", label: "Play", icon: Play },
  { command: "pause", label: "Pause", icon: Pause },
  { command: "next", label: "Next", icon: SkipForward },
];

const stateOf = (device: BluetoothDevice) =>
  device.connected === null
    ? { label: "not known", tone: "muted" as const }
    : device.connected
      ? { label: "connected", tone: "accent" as const }
      : { label: "paired", tone: "muted" as const };

export function BluetoothSection({ state, guard }: { state: DevicesState; guard: Guard }) {
  const looking = state.working === "bluetooth";
  return (
    <div className="space-y-4">
      <HudPanel
        title="Bluetooth"
        hint="paired by Windows"
        icon={Bluetooth}
        actions={
          <Button
            size="sm"
            variant="outline"
            disabled={state.busy || !state.supported}
            onClick={() => void store.scanBluetooth()}
          >
            {looking ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
            Scan nearby
          </Button>
        }
      >
        <DeviceNote text={state.bluetoothNote} onRetry={() => void store.refresh()} />
        {state.bluetooth.length ? (
          <DataTable
            rowKey={(index) => state.bluetooth[index]!.address}
            columns={["Device", "Kind", "Address", "State"]}
            rows={state.bluetooth.map((device) => {
              const shown = stateOf(device);
              return [
                <span key="name" className="text-foreground">
                  {device.name || device.address}
                </span>,
                <span key="kind" className="text-note text-muted-foreground">
                  {device.kind || "—"}
                </span>,
                <span key="address" className="font-mono text-note text-muted-foreground">
                  {device.address}
                </span>,
                <StatusPill key="state" label={shown.label} tone={shown.tone} />,
              ];
            })}
          />
        ) : state.busy ? (
          <LoadingState label="Reading Bluetooth devices…" rows={2} />
        ) : state.bluetoothNote ? null : (
          <EmptyState
            icon={Bluetooth}
            title="No Bluetooth devices found yet."
            hint="Pair one in Windows, or press Scan nearby to look for what is close."
          />
        )}
      </HudPanel>
      <HudPanel title="Media keys" hint="what plays on this PC, headphones included" icon={Play}>
        <div className="flex flex-wrap gap-2">
          {MEDIA.map(({ command, label, icon: Icon }) => (
            <Button
              key={command}
              size="sm"
              variant="outline"
              disabled={guard.busy !== null || !state.supported}
              onClick={() =>
                void guard.guard(`media:${command}`, `${label} was pressed.`, () =>
                  store.media(command),
                )
              }
            >
              {guard.busy === `media:${command}` ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Icon className="size-4" />
              )}
              {label}
            </Button>
          ))}
        </div>
      </HudPanel>
    </div>
  );
}
