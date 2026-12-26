import { createFileRoute } from "@tanstack/react-router";
import { SettingsPage } from "@/components/friday/settings/SettingsPage";
import { SETTINGS_ADDRESS } from "@/lib/friday/settings-sections";

export const Route = createFileRoute("/settings")({
  validateSearch: SETTINGS_ADDRESS.parse,
  head: () => ({
    meta: [
      { title: "Settings — FRIDAY Console" },
      {
        name: "description",
        content:
          "Configure FRIDAY: appearance and accent colors, AI routing, memory limits, permissions, security, folders and backups.",
      },
      { property: "og:title", content: "Settings — FRIDAY Console" },
      {
        property: "og:description",
        content: "Appearance, AI, memory, permissions, security and folder settings.",
      },
    ],
  }),
  component: SettingsPage,
});
