/** The calls of the owner's services in the one run log (`connectors/<service>`), for the page and for chat. */
import { toolRuns, type ToolRunRecord } from "./brain/tool-forge";

export type ConnectorRun = ToolRunRecord & { trigger?: string; via?: string; summary?: string };

const READ = 100;
const OURS = "connectors/";

/** The id of the service a run was of. */
export const serviceOfRun = (run: Pick<ConnectorRun, "id">): string =>
  run.id.startsWith(OURS) ? run.id.slice(OURS.length) : run.id;

/** The newest calls first. Throws with the plain reason when the log cannot be read. */
export async function readConnectorRuns(): Promise<ConnectorRun[]> {
  const own = (rows: ConnectorRun[]) => rows.filter((row) => row.id.startsWith(OURS));
  const named = own((await toolRuns("connectors", READ)) as ConnectorRun[]);
  // A log that does not know services as a kind of their own still holds their lines.
  return named.length ? named : own((await toolRuns("", READ)) as ConnectorRun[]);
}
