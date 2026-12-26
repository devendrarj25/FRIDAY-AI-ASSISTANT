import { createFileRoute } from "@tanstack/react-router";
import { TerminalPage } from "@/components/friday/terminal/TerminalPage";
import { TERMINAL_ADDRESS } from "@/lib/friday/terminal-sections";

export const Route = createFileRoute("/terminal")({
  head: () => ({
    meta: [
      { title: "Terminal — FRIDAY" },
      {
        name: "description",
        content:
          "A permission-gated console into cmd, PowerShell, WSL and the managed Python environment, driven by you or by FRIDAY.",
      },
      { property: "og:title", content: "Terminal — FRIDAY" },
      { property: "og:description", content: "Permission-gated local shell console with FRIDAY." },
    ],
  }),
  validateSearch: TERMINAL_ADDRESS.parse,
  component: TerminalPage,
});
