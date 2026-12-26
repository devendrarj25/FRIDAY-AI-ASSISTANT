/** The sections of Terminal and its address: `/terminal?section=`. */
import { sectionLink } from "./section-link";

export const TERMINAL_ADDRESS = sectionLink({
  path: "/terminal",
  sections: [
    { key: "console", label: "Console" },
    { key: "commands", label: "Ready commands" },
    { key: "history", label: "History" },
    { key: "shells", label: "Shells" },
  ],
});
export type TerminalSection = (typeof TERMINAL_ADDRESS.sections)[number]["key"];
