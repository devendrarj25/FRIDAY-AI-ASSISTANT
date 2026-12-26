/**
 * The doors of a run the owner starts on this page himself. An agent that is switched off may work for him here, as any
 * item may be tried from its page; what that agent uses keeps its own switches, and every change still asks.
 */
import type { AgentDoors } from "@/lib/friday/self/agent-host";

type Runtime = { appDoors: () => AgentDoors };

export function pageDoors({ appDoors }: Runtime, agentId: string): AgentDoors {
  const doors = appDoors();
  const own = (id: string) => (id === agentId ? { allowDisabled: true } : {});
  return {
    ...doors,
    plan: (id, input, options) => doors.plan(id, input, { ...options, ...own(id) }),
    run: (id, input, options) => doors.run(id, input, { ...options, ...own(id) }),
  };
}
