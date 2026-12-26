/**
 * The sections of the Plugins page and its address: `/plugins?section=&item=&action=&status=`, one pack
 * (`&pack=`), or one part of Events and permissions (`&part=yes|events|permissions`).
 */
import { sectionLink, withOwn } from "./section-link";

const address = sectionLink({
  path: "/plugins",
  tree: "plugins",
  sections: [
    { key: "plugins", label: "Plugins" },
    { key: "packs", label: "Packs" },
    { key: "notes", label: "Notes and cards" },
    { key: "events", label: "Events and permissions" },
    { key: "create", label: "Add & create" },
    { key: "activity", label: "Activity" },
  ],
});

export const PLUGINS_ADDRESS = withOwn(address, ["pack", "part"]);
