/**
 * Connectors & MCP: FRIDAY's real links to what is outside of her. Keys are kept by the main process in the encrypted
 * store, "Connected" is said only after the service itself accepted them, and what writes goes through the same approval
 * as the rest of FRIDAY.
 */
import { createFileRoute } from "@tanstack/react-router";
import { ConnectorsPage } from "@/components/friday/connectors/ConnectorsPage";
import { CONNECTORS_ADDRESS } from "@/lib/friday/connectors-sections";

export const Route = createFileRoute("/connectors")({
  validateSearch: CONNECTORS_ADDRESS.parse,
  head: () => ({
    meta: [
      { title: "Connectors & MCP — FRIDAY Console" },
      {
        name: "description",
        content:
          "Connect FRIDAY to your services and MCP servers, let programs use her, and talk with her from your phone.",
      },
      { property: "og:title", content: "Connectors & MCP — FRIDAY Console" },
      {
        property: "og:description",
        content: "Verified service connections, MCP servers and channels for FRIDAY.",
      },
    ],
  }),
  component: ConnectorsPage,
});
