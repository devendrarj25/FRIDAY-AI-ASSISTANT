/** The roles FRIDAY gives a request to (not the agents of the Agents page), and the jobs of her own schedule. */
import { Link } from "@tanstack/react-router";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, HudPanel, StatusPill, ToggleRow } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { agentSpecs, type AgentId } from "@/lib/friday/brain-catalog";
import { brain } from "@/lib/friday/brain-engine";
import { useBrain } from "@/lib/friday/use-brain";

export function RolesSection() {
  const state = useBrain();
  const active = agentSpecs.filter((role) => state.agentsEnabled[role.id]).length;
  return (
    <>
      <HudPanel
        title="Task scheduler"
        hint="what FRIDAY does by the clock"
        actions={
          <Button size="sm" variant="outline" asChild>
            <Link to="/automations">Open Automations</Link>
          </Button>
        }
      >
        <div className="grid gap-x-6 md:grid-cols-2">
          {state.schedule.map((job) => (
            <ToggleRow
              key={job.id}
              label={job.title}
              hint={`${job.when} · ${job.agent} · last ${job.lastRun}`}
              on={job.enabled}
              onToggle={() => brain.toggleJob(job.id)}
            />
          ))}
        </div>
      </HudPanel>
      <HudPanel
        title="Brain roles"
        icon={Users}
        hint={`${active} of ${agentSpecs.length} on`}
        actions={
          <Button size="sm" variant="outline" asChild>
            <Link to="/agents">Open Agents</Link>
          </Button>
        }
      >
        <p className="mb-2 text-xs text-muted-foreground">
          The parts of FRIDAY herself a request is given to. A paused role is not chosen. Agents you
          install or make are on the Agents page.
        </p>
        <DataTable
          pinLast
          columns={["Role", "Duty", "Routed task", "Tools", "Risk", "Do"]}
          rowKey={(index) => agentSpecs[index]!.id}
          rows={agentSpecs.map((role) => {
            const on = state.agentsEnabled[role.id];
            return [
              <span key="n" className="text-foreground">
                {role.name}
              </span>,
              <span
                key="d"
                className="block max-w-[22rem] whitespace-normal text-xs text-muted-foreground"
              >
                {role.duty}
              </span>,
              <span key="t" className="text-meta text-primary">
                {role.task}
              </span>,
              <span
                key="o"
                className="block max-w-[16rem] whitespace-normal text-meta-sm text-muted-foreground"
              >
                {role.tools.join(", ")}
              </span>,
              <StatusPill
                key="r"
                label={role.risk}
                tone={
                  role.risk === "safe"
                    ? "accent"
                    : role.risk === "write"
                      ? "warning"
                      : "destructive"
                }
              />,
              <Button
                key="s"
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                aria-label={`${on ? "Pause" : "Activate"} ${role.name}`}
                onClick={() => brain.toggleAgent(role.id as AgentId)}
              >
                {on ? "Pause" : "Activate"}
              </Button>,
            ];
          })}
        />
      </HudPanel>
    </>
  );
}
