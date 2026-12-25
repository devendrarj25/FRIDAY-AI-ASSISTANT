/**
 * FRIDAY · what the owner chose for n8n
 *
 * Every switch here is stored and read where it counts: `exposeTools` by the list of service actions chat, agents and
 * workflows may use (connectors.ts), the other three by n8n.ts. Whether a run asks first is not a switch of n8n: it is
 * the autonomy dial, as for every other action.
 */
import { readLocalState, writeState } from "./persist";

const KEY = "friday.n8n.settings.v1";

export type N8nSettings = {
  exposeTools: boolean;
  autoConnect: boolean;
  logRuns: boolean;
  retry: boolean;
};
const DEFAULTS: N8nSettings = {
  exposeTools: true,
  autoConnect: true,
  logRuns: true,
  retry: true,
};

export const N8N_SETTINGS: readonly { key: keyof N8nSettings; label: string; help: string }[] = [
  {
    key: "exposeTools",
    label: "Chat, agents and workflows may use n8n",
    help: "Off: only this page reaches it.",
  },
  {
    key: "autoConnect",
    label: "Check the connection when this page opens",
    help: "Off: only when you press Connect.",
  },
  { key: "logRuns", label: "Keep a list of the runs", help: "The last 50, on this PC." },
  {
    key: "retry",
    label: "Try a failed look again once",
    help: "Only for reading. A run is never sent twice.",
  },
];

export function n8nSettings(): N8nSettings {
  const stored = readLocalState<Partial<N8nSettings>>(KEY);
  const out = { ...DEFAULTS };
  for (const { key } of N8N_SETTINGS)
    if (typeof stored?.[key] === "boolean") out[key] = stored[key];
  return out;
}

export function setN8nSetting(key: keyof N8nSettings, value: boolean): N8nSettings {
  const next = { ...n8nSettings(), [key]: value };
  writeState(KEY, next);
  return next;
}
