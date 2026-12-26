/** What advertises itself on this WiFi network, and playing a media address on what can. */
import { useState } from "react";
import { Loader2, Search, Tv, Wifi } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import { devices as store, type DevicesState } from "@/lib/friday/devices";
import { SMALL_BUTTON } from "../tools/tool-button";
import { DeviceNote } from "./DeviceNote";
import type { Guard } from "./use-guard";

export function WifiSection({ state, guard }: { state: DevicesState; guard: Guard }) {
  const [url, setUrl] = useState("");
  const media = url.trim();
  const playable = /^https?:\/\/\S+$/i.test(media);
  const players = state.network.some((device) => device.controlUrl);
  const looking = state.working === "network";
  return (
    <HudPanel
      title="On this WiFi network"
      hint="discovery only"
      icon={Wifi}
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={state.busy || !state.supported}
          onClick={() => void store.discoverNetwork()}
        >
          {looking ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
          Discover devices
        </Button>
      }
    >
      <DeviceNote text={state.networkNote} onRetry={() => void store.discoverNetwork()} />
      {players ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="Media URL to cast"
            aria-label="Media URL to cast"
            className="h-8 max-w-lg flex-1"
          />
          <p className="text-xs text-muted-foreground">
            The web address of a video, song or picture, then Cast on a device below.
          </p>
        </div>
      ) : null}
      {state.network.length ? (
        <DataTable
          pinLast
          rowKey={(index) => {
            const device = state.network[index]!;
            return `${device.kind}-${device.address}-${device.name}`;
          }}
          columns={["Device", "Kind", "Address", "Do"]}
          rows={state.network.map((device) => [
            <span key="name" className="block max-w-xs truncate text-foreground">
              {device.name}
            </span>,
            <span key="kind" className="text-note text-muted-foreground">
              {device.kind}
            </span>,
            <span key="address" className="font-mono text-note text-muted-foreground">
              {device.address}
            </span>,
            device.controlUrl ? (
              <Button
                key="do"
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                aria-label={`Cast to ${device.name}`}
                disabled={!playable || guard.busy !== null}
                title={playable ? undefined : "Give a media address that starts with http first"}
                onClick={() =>
                  void guard.guard(`cast:${device.address}`, `${device.name} plays it.`, () =>
                    store.cast(device.controlUrl!, media),
                  )
                }
              >
                {guard.busy === `cast:${device.address}` ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Tv className="size-3" />
                )}
                Cast
              </Button>
            ) : (
              <span key="do" className="text-note text-muted-foreground">
                only seen
              </span>
            ),
          ])}
        />
      ) : looking ? (
        <LoadingState label="Looking for devices on this network…" rows={2} />
      ) : state.networkNote ? null : (
        <EmptyState
          icon={Wifi}
          title={state.networkRead ? "Nothing answered on this network" : "Nothing discovered yet"}
          hint="FRIDAY only lists devices that advertise themselves. Press Discover devices to look; it takes a few seconds."
        />
      )}
    </HudPanel>
  );
}
