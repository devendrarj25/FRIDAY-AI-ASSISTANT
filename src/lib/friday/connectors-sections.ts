/** The sections of Connectors & MCP and its address: `/connectors?section=&item=&status=`. */
import { sectionLink } from "./section-link";

export const CONNECTORS_ADDRESS = sectionLink({
  path: "/connectors",
  sections: [
    { key: "services", label: "Services" },
    { key: "servers", label: "MCP servers" },
    { key: "friday", label: "FRIDAY as MCP server" },
    { key: "channels", label: "Channels" },
    { key: "activity", label: "Activity" },
  ],
  statuses: ["all", "connected", "attention", "open"],
});

export type ConnectorsSection = (typeof CONNECTORS_ADDRESS)["defaultSection"];
