/** The n8n page's sections and its address: `/n8n?section=`. */
import { sectionLink } from "./section-link";

export const N8N_ADDRESS = sectionLink({
  path: "/n8n",
  sections: [
    { key: "connection", label: "Connection" },
    { key: "workflows", label: "Workflows" },
    { key: "runs", label: "Runs" },
    { key: "templates", label: "Templates & import" },
    { key: "settings", label: "Settings" },
  ],
});

export type N8nSection = (typeof N8N_ADDRESS)["defaultSection"];
