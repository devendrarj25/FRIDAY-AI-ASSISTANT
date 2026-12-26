/**
 * Agents. The page itself is the shared capability page; what stands here is what only agents have: their runs with the
 * plan, the questions and the report (Work), who does what and what each one remembers (Team & memory), and an agent's
 * own Run, Memory and Settings tabs. The parts are in components/friday/agents.
 */
import { createFileRoute } from "@tanstack/react-router";
import { Hammer, Users } from "lucide-react";
import {
  AgentMemoryTab,
  AgentOverview,
  AgentRunTab,
  AgentSettingsTab,
} from "@/components/friday/agents/AgentDetails";
import { AgentWorkCell } from "@/components/friday/agents/AgentWorkCell";
import { agentSettle, agentTiles, workSelect } from "@/components/friday/agents/agent-list";
import { runAgentForTest } from "@/components/friday/agents/agent-test";
import { TeamSection } from "@/components/friday/agents/TeamSection";
import { useAgentWork, type AgentWork } from "@/components/friday/agents/use-agent-work";
import { WorkSection } from "@/components/friday/agents/WorkSection";
import { CapabilityPage } from "@/components/friday/capability/CapabilityPage";
import { wordsOf, type CapabilityConfig } from "@/components/friday/capability/capability-config";
import { AGENTS_ADDRESS, parseAgentsSearch, type AgentsLink } from "@/lib/friday/agents-sections";

const config: CapabilityConfig<AgentWork> = {
  kind: "agents",
  words: wordsOf("agent"),
  icon: Users,
  title: "Agents",
  subtitle:
    "Workers with a goal of their own: they plan, look, ask you, do it, check it and report",
  listTitle: "All Agents",
  address: AGENTS_ADDRESS,
  pinnedField: "agentsPinned",
  searchPlaceholder: "Search agents, what you say to them, or old names…",
  desktopHint: "Open FRIDAY on your PC to see your agents and give them work.",
  examples: [
    "Find duplicate files in Downloads and tell me what I can delete",
    "Every Monday, list the project files I have not opened for a month",
  ],
  add: {
    drop: "Drop a zip, an agent folder or a manifest.json here",
    shape:
      "An agent is a folder with manifest.json: its goal, what it may use, its steps, and code only when it needs some.",
    rule: "After its test an agent that only looks turns on. One that changes files waits for your switch, and still asks you each time.",
    gitExample: "https://github.com/owner/agents-repo",
    samples: ["js"],
  },
  useExtra: useAgentWork,
  tiles: agentTiles,
  settle: agentSettle,
  selects: [workSelect],
  columns: [{ title: "Work", cell: (row, page) => <AgentWorkCell row={row} page={page} /> }],
  details: {
    overview: (row, page) => <AgentOverview row={row} page={page} />,
    tabs: [
      { key: "test", render: (row, page) => <AgentRunTab key={row.id} row={row} page={page} /> },
      { key: "memory", render: (row, page) => <AgentMemoryTab row={row} page={page} /> },
      {
        key: "settings",
        render: (row, page) => <AgentSettingsTab key={row.id} row={row} page={page} />,
      },
    ],
  },
  sections: {
    work: {
      icon: Hammer,
      badge: ({ extra }) => ({
        ...(extra.open ? { count: extra.open } : {}),
        ...(extra.counts.waiting ? { warning: `${extra.counts.waiting} wait for you` } : {}),
      }),
      render: (page) => <WorkSection page={page} />,
    },
    team: { icon: Users, render: (page) => <TeamSection page={page} /> },
  },
  invoke: runAgentForTest,
};

export const Route = createFileRoute("/agents")({
  head: () => ({
    meta: [
      { title: "Agents — FRIDAY Console" },
      {
        name: "description",
        content:
          "FRIDAY's agents: what each one is for, the work they do now, what waits for your yes, and the report of every run.",
      },
      { property: "og:title", content: "Agents — FRIDAY Console" },
      {
        property: "og:description",
        content: "Agents that plan, ask, act, check and report.",
      },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): AgentsLink => parseAgentsSearch(search),
  component: () => <CapabilityPage config={config} />,
});
