/**
 * The pages that have named sections, in one list: the palette opens a section from anywhere by reading it. A page that
 * gains sections adds its address here.
 */
import { INSTALL_SECTIONS } from "./installer-sections";
import { MODEL_SECTIONS } from "./model-sections";
import type { NavPath } from "./navigation";
import type { SectionDef } from "./section-link";
import { TOOLS_ADDRESS } from "./tool-sections";

export const PAGE_ADDRESSES: readonly { path: NavPath; sections: readonly SectionDef[] }[] = [
  TOOLS_ADDRESS,
  { path: "/models", sections: MODEL_SECTIONS },
  { path: "/install-manager", sections: INSTALL_SECTIONS },
];

/** The address that opens one item of a capability tree on its page. Pure. */
export function capabilityLink(id: string): { to: NavPath; search: Record<string, string> } {
  const tree = id.split("/")[0] ?? "";
  return { to: `/${tree}` as NavPath, search: tree === "tools" ? { tool: id } : { item: id } };
}
