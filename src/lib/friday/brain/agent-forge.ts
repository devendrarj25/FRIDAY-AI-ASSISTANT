/**
 * FRIDAY · agent forge
 *
 * Writing an agent is the one forge of every kind (tool-forge.ts, tool-forge-packs.ts). This file keeps the page's own
 * names for it.
 */
import { isDesktopApp } from "../desktop";
import {
  forgeNamed,
  forgeRunsOf,
  toolBridge,
  type ToolForgeOptions,
  type ToolForgeRun,
} from "./tool-forge";

export type AgentForgeRun = ToolForgeRun & { agentId: string | null };
export type AgentForgeOptions = Omit<ToolForgeOptions, "onProgress"> & {
  onProgress?: (run: AgentForgeRun) => void;
};

export const agentForgeAvailable = (): boolean =>
  Boolean(isDesktopApp() && toolBridge()?.writeToolPack && toolBridge()?.verifyToolPack);

export const forgeAgent = (goal: string, options: AgentForgeOptions = {}): Promise<AgentForgeRun> =>
  forgeNamed("agents", "agentId", goal, options);

/** The agents that were written, or are being written, since FRIDAY started. */
export const recentAgentGapDrafts = (limit = 10): ToolForgeRun[] =>
  forgeRunsOf("agents").slice(0, Math.max(1, limit));
