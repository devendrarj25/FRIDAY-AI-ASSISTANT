/** The Hardware page's sections and its address: `/system?section=`. */
import { sectionLink } from "./section-link";

export const HARDWARE_ADDRESS = sectionLink({
  path: "/system",
  sections: [
    { key: "now", label: "Now" },
    { key: "pc", label: "This PC" },
    { key: "limits", label: "Limits" },
    { key: "security", label: "Security" },
  ],
});

export type HardwareSection = (typeof HARDWARE_ADDRESS)["defaultSection"];
