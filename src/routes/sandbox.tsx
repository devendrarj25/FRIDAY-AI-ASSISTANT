/** Sandbox. The page is components/friday/sandbox/SandboxPage.tsx; the runtime is electron/sandbox-lab.cjs. */
import { createFileRoute } from "@tanstack/react-router";
import { SandboxPage } from "@/components/friday/sandbox/SandboxPage";
import { SANDBOX_ADDRESS } from "@/lib/friday/sandbox-sections";

export const Route = createFileRoute("/sandbox")({
  validateSearch: SANDBOX_ADDRESS.parse,
  head: () => ({
    meta: [
      { title: "Sandbox — FRIDAY" },
      {
        name: "description",
        content:
          "An isolated local development and testing runtime: real files, dependency installs, commands, builds, tests and an approval-gated apply into the FRIDAY source.",
      },
      { property: "og:title", content: "Sandbox — FRIDAY" },
      {
        property: "og:description",
        content: "Isolated development, testing and approval-gated upgrades.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SandboxPage,
});
