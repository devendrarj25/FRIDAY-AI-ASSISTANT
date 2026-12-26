/** The icon of each source, the one its own page has. */
import {
  AlarmClock,
  Bot,
  MonitorCog,
  Plug,
  Workflow,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { AutomationSource } from "@/lib/friday/automations";

export const SOURCE_ICON: Record<AutomationSource, LucideIcon> = {
  workflow: Workflow,
  agent: Bot,
  plugin: Plug,
  reminder: AlarmClock,
  upkeep: Wrench,
  windows: MonitorCog,
  n8n: Zap,
};
