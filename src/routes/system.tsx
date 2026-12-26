/** Hardware. The page is components/friday/hardware/HardwarePage.tsx; the readings come from the one shared sampler. */
import { createFileRoute } from "@tanstack/react-router";
import { HardwarePage } from "@/components/friday/hardware/HardwarePage";
import { HARDWARE_ADDRESS } from "@/lib/friday/hardware-sections";

export const Route = createFileRoute("/system")({
  head: () => ({
    meta: [
      { title: "Hardware — FRIDAY Console" },
      {
        name: "description",
        content:
          "Hardware overview for the machine FRIDAY runs on: CPU, GPU, memory, storage, temperatures and network throughput.",
      },
      { property: "og:title", content: "Hardware — FRIDAY Console" },
      { property: "og:description", content: "Live hardware and network telemetry for your PC." },
    ],
  }),
  validateSearch: HARDWARE_ADDRESS.parse,
  component: HardwarePage,
});
