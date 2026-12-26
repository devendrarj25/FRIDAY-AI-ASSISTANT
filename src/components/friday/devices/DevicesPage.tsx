/** Devices: the phone on the cable, Bluetooth, the WiFi network, and FRIDAY on the phone. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Bluetooth, Cable, Loader2, RefreshCw, Smartphone, Wifi } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/friday/AppShell";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { EmptyState } from "@/components/friday/ui";
import { DEVICES_ADDRESS } from "@/lib/friday/devices-sections";
import { desktopApi, type CompanionRemoteState } from "@/lib/friday/desktop";
import { devices as store } from "@/lib/friday/devices";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { livePoller } from "@/lib/friday/live-poll";
import { useDevices } from "@/lib/friday/use-devices";
import { usePageSection } from "@/lib/friday/use-page-section";
import { SettleStrip } from "../capability/SettleStrip";
import { SummaryTiles } from "../capability/SummaryTiles";
import { BluetoothSection } from "./BluetoothSection";
import { CompanionSection } from "./CompanionSection";
import { PhoneSection } from "./PhoneSection";
import { useGuard } from "./use-guard";
import { WifiSection } from "./WifiSection";

const ICONS = { phone: Cable, bluetooth: Bluetooth, wifi: Wifi, companion: Smartphone };

export function DevicesPage() {
  const state = useDevices();
  const [section, setSection] = usePageSection(DEVICES_ADDRESS);
  const guard = useGuard();
  const [remote, setRemote] = useState<CompanionRemoteState | null | undefined>(() =>
    desktopApi()?.companionRemote ? undefined : null,
  );
  // A look takes seconds; one that began before his switch would show the state of before it.
  const switched = useRef(0);
  const onRemote = useCallback((next: CompanionRemoteState) => {
    switched.current += 1;
    setRemote(next);
  }, []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onVisibleSecond((at) => setNow((was) => (at - was >= 15_000 ? at : was))), []);

  // The phone link and its pairing change on their own, so this follows the shared poller instead of reading once.
  useEffect(() => {
    const api = desktopApi();
    if (!api?.companionRemote) return;
    let alive = true;
    const read = async () => {
      const began = switched.current;
      try {
        const probe = await api.companionRemote?.();
        if (alive && began === switched.current) setRemote(probe ?? null);
      } catch (error) {
        if (alive && began === switched.current) setRemote(null);
        throw error;
      }
    };
    // Shown at once; the poller's first turn may come later.
    void read().catch(() => undefined);
    const off = livePoller().subscribe(
      "devices.companion-remote",
      async () => {
        void store.refreshCompanion();
        await read();
      },
      15_000,
    );
    return () => {
      alive = false;
      off();
    };
  }, []);

  const read = state.supported && !(state.working === "refresh" && !state.android.length);
  const phones = state.companion?.phones?.length ?? 0;
  const connected = state.bluetooth.filter((device) => device.connected).length;
  const blocked = state.android.filter((device) => !device.authorized);

  return (
    <AppShell
      title="Devices"
      subtitle="Your phone by cable, Bluetooth and WiFi — plus FRIDAY on your phone"
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={state.busy || !state.supported}
          onClick={() => store.refresh()}
        >
          {state.working === "refresh" ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <RefreshCw className="size-4" />
          )}
          Refresh
        </Button>
      }
    >
      <div className="space-y-3">
        <SummaryTiles
          label="Devices at a glance"
          tiles={[
            {
              key: "phone",
              label: "Phone by cable",
              value: read ? state.android.length : null,
              state: blocked.length ? "waits for your OK" : "on the cable",
              tone: blocked.length ? "warning" : state.android.length ? "accent" : "muted",
              on: section === "phone",
              does: "Open Phone by cable",
              onPress: () => setSection("phone"),
            },
            {
              key: "bluetooth",
              label: "Bluetooth",
              value: read ? state.bluetooth.length : null,
              state: `${connected} connected`,
              tone: connected ? "accent" : "muted",
              on: section === "bluetooth",
              does: "Open Bluetooth",
              onPress: () => setSection("bluetooth"),
            },
            {
              key: "wifi",
              label: "On this WiFi",
              value: state.networkRead ? state.network.length : null,
              state: "found",
              tone: state.network.length ? "primary" : "muted",
              on: section === "wifi",
              does: "Open the WiFi list",
              onPress: () => setSection("wifi"),
            },
            {
              key: "companion",
              label: "FRIDAY on your phone",
              value: state.companion ? (state.companion.url ? "On" : "Off") : null,
              state: `${phones} paired`,
              tone: state.companion?.url ? "accent" : "muted",
              on: section === "companion",
              does: "Open the phone companion",
              onPress: () => setSection("companion"),
            },
          ]}
        />
        <SettleStrip
          items={[
            ...blocked.map((device) => ({
              id: device.serial,
              text: `${device.model}: ${device.hint || "allow USB debugging on the phone"}`,
              tone: "warning" as const,
              action: {
                label: "Look again",
                busy: state.working === "refresh",
                run: () => void store.refresh(),
              },
              why: () => setSection("phone"),
            })),
            ...(state.error
              ? [
                  {
                    id: "error",
                    text: `The local service did not answer: ${state.error}`,
                    tone: "destructive" as const,
                    action: { label: "Retry", run: () => void store.refresh() },
                  },
                ]
              : []),
          ]}
        />
        <SectionPageTabs
          address={DEVICES_ADDRESS}
          label="Device sections"
          value={section}
          onChange={setSection}
          icons={ICONS}
          badges={{
            ...(state.android.length ? { phone: { count: state.android.length } } : {}),
            ...(state.bluetooth.length ? { bluetooth: { count: state.bluetooth.length } } : {}),
            ...(state.network.length ? { wifi: { count: state.network.length } } : {}),
            ...(phones ? { companion: { count: phones } } : {}),
          }}
        />
        <SectionPanel address={DEVICES_ADDRESS} value={section}>
          {!state.supported ? (
            <EmptyState
              icon={Smartphone}
              title="Only in the desktop app"
              hint="Device control runs in the FRIDAY desktop app. Nothing is connected here, and FRIDAY will not invent devices that are not there."
            />
          ) : section === "phone" ? (
            <PhoneSection state={state} guard={guard} />
          ) : section === "bluetooth" ? (
            <BluetoothSection state={state} guard={guard} />
          ) : section === "wifi" ? (
            <WifiSection state={state} guard={guard} />
          ) : (
            <CompanionSection
              state={state}
              guard={guard}
              remote={remote}
              onRemote={onRemote}
              now={now}
            />
          )}
        </SectionPanel>
      </div>
    </AppShell>
  );
}
