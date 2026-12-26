import { createFileRoute } from "@tanstack/react-router";
import { DevicesPage } from "@/components/friday/devices/DevicesPage";
import { DEVICES_ADDRESS } from "@/lib/friday/devices-sections";

export const Route = createFileRoute("/devices")({
  validateSearch: DEVICES_ADDRESS.parse,
  head: () => ({
    meta: [
      { title: "Devices & Phone Companion — FRIDAY" },
      {
        name: "description",
        content:
          "Control your phone over a cable, your paired Bluetooth devices and anything on this WiFi network, and pair a phone as a FRIDAY companion on your local network.",
      },
      { property: "og:title", content: "Devices & Phone Companion — FRIDAY" },
      {
        property: "og:description",
        content: "Cable, Bluetooth and WiFi device control plus a local-network phone companion.",
      },
    ],
  }),
  component: DevicesPage,
});
