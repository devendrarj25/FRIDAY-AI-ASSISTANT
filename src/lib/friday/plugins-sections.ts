/** The sections of the Plugins page and its address: `/plugins?section=&item=&action=&status=`. */
import { sectionLink } from "./section-link";

export const PLUGINS_ADDRESS = sectionLink({
  path: "/plugins",
  tree: "plugins",
  sections: [
    { key: "plugins", label: "Plugins" },
    { key: "notes", label: "Notes and cards" },
    { key: "events", label: "Events and permissions" },
    { key: "create", label: "Add & create" },
    { key: "activity", label: "Activity" },
  ],
});
