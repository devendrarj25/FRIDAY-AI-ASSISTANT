/** The moment a rule is asked for, read from the stores that own it: the open project and the window he was last in. */
import { projectWorkspaces } from "../project-workspace-engine";
import { lastWindow, type RuleMoment } from "./rule-scope";

export function ruleMoment(line: string, spoken = false): RuleMoment {
  const open = projectWorkspaces.active();
  const window = lastWindow();
  return {
    line,
    spoken,
    project: open ? { id: open.id, name: open.name } : null,
    ...(window ? { window } : {}),
  };
}
