/**
 * The pages that have named sections, in one list: the palette opens a section from anywhere by reading it. A page that
 * gains sections adds its address here.
 */
import { AGENTS_ADDRESS } from "./agents-sections";
import { FOLDERS_ADDRESS } from "./folder-sections";
import { BROWSER_ADDRESS } from "./browser-sections";
import { HUB_ADDRESS } from "./hub-sections";
import { IMPORT_ADDRESS } from "./import-sections";
import { SANDBOX_ADDRESS } from "./sandbox-sections";
import { CONNECTORS_ADDRESS } from "./connectors-sections";
import { DEVICES_ADDRESS } from "./devices-sections";
import { DOCTOR_ADDRESS } from "./doctor-sections";
import { LOGS_ADDRESS } from "./logs-sections";
import { TERMINAL_ADDRESS } from "./terminal-sections";
import { AUTOMATIONS_ADDRESS } from "./automations-sections";
import { BRAIN_ADDRESS } from "./brain-sections";
import { HARDWARE_ADDRESS } from "./hardware-sections";
import { INSTALL_SECTIONS } from "./installer-sections";
import { MEMORY_ADDRESS } from "./memory-sections";
import { LIBRARY_ADDRESS } from "./library-sections";
import { MODEL_SECTIONS } from "./model-sections";
import { MODULES_ADDRESS } from "./modules-sections";
import type { NavPath } from "./navigation";
import { PLUGINS_ADDRESS } from "./plugins-sections";
import { PROJECTS_ADDRESS } from "./project-sections";
import type { SectionDef } from "./section-link";
import { SELF_ADDRESS } from "./self-management-sections";
import { SKILLS_ADDRESS } from "./skills-sections";
import { STATUS_ADDRESS } from "./status-sections";
import { TASKS_ADDRESS } from "./tasks-sections";
import { TOOLS_ADDRESS } from "./tool-sections";
import { N8N_ADDRESS } from "./n8n-sections";
import { WORKFLOWS_ADDRESS } from "./workflows-sections";

export const PAGE_ADDRESSES: readonly { path: NavPath; sections: readonly SectionDef[] }[] = [
  TOOLS_ADDRESS,
  PLUGINS_ADDRESS,
  SKILLS_ADDRESS,
  AGENTS_ADDRESS,
  MODULES_ADDRESS,
  WORKFLOWS_ADDRESS,
  AUTOMATIONS_ADDRESS,
  N8N_ADDRESS,
  HUB_ADDRESS,
  IMPORT_ADDRESS,
  SANDBOX_ADDRESS,
  LIBRARY_ADDRESS,
  FOLDERS_ADDRESS,
  PROJECTS_ADDRESS,
  CONNECTORS_ADDRESS,
  DEVICES_ADDRESS,
  BROWSER_ADDRESS,
  TASKS_ADDRESS,
  BRAIN_ADDRESS,
  MEMORY_ADDRESS,
  SELF_ADDRESS,
  STATUS_ADDRESS,
  HARDWARE_ADDRESS,
  DOCTOR_ADDRESS,
  TERMINAL_ADDRESS,
  LOGS_ADDRESS,
  { path: "/models", sections: MODEL_SECTIONS },
  { path: "/install-manager", sections: INSTALL_SECTIONS },
];

/** The address that opens one item of a capability tree on its page. Pure. */
export function capabilityLink(id: string): { to: NavPath; search: Record<string, string> } {
  const tree = id.split("/")[0] ?? "";
  return { to: `/${tree}` as NavPath, search: tree === "tools" ? { tool: id } : { item: id } };
}
