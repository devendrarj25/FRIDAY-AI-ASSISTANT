/** What can be tried of a plugin, and one try of it: an event runs apart, a tool or command runs through the gate. */
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { outputText, type TestResult } from "@/components/friday/capability/use-test-box";
import type { ToolActionView } from "@/components/friday/tools/tool-model";
import { dispatchPluginHooks } from "@/lib/friday/brain/plugin-forge";
import { invokeToolPack } from "@/lib/friday/brain/tool-forge";
import type { DesktopPlugin, PluginFacts, PluginInsight, PluginRisk } from "@/lib/friday/desktop";
import { answerWords } from "./plugin-model";

/** One thing to try: an event, a tool or a command. */
export interface Try {
  key: string;
  label: string;
  summary: string;
  risk: PluginRisk;
  event: boolean;
  private: boolean;
  action: ToolActionView;
}

const typeOf = (value: unknown): string =>
  typeof value === "number"
    ? "number"
    : typeof value === "boolean"
      ? "boolean"
      : value !== null && typeof value === "object"
        ? "object"
        : "string";

/** Everything of a plugin that can be tried, its own tools first. Pure. */
export function triesOf(
  row: CapabilityView,
  plugin: DesktopPlugin,
  facts: PluginFacts | null,
): Try[] {
  const base = row.actions[0]!;
  const doors = [...(plugin.toolInfo ?? []), ...(plugin.commandInfo ?? [])].map((door) => ({
    key: door.name,
    label: door.label,
    summary: door.summary,
    risk: door.risk,
    event: false,
    private: door.private,
    action: {
      ...base,
      key: `${row.id}#${door.name}`,
      name: door.name,
      params: door.params as ToolActionView["params"],
      example: door.example ?? null,
    },
  }));
  const events = plugin.hooks.map((hook) => {
    const event = facts?.events.find((one) => one.hook === hook);
    const sample = event?.sample ?? {};
    return {
      key: hook,
      label: event?.summary ?? hook,
      summary: "Runs apart with this made-up event: its real notes and counters stay as they are.",
      risk: "safe" as const,
      event: true,
      private: false,
      action: {
        ...base,
        key: `${row.id}#${hook}`,
        name: hook,
        params: {
          type: "object" as const,
          properties: Object.fromEntries(
            Object.entries(event?.fields ?? {}).map(([name, description]) => [
              name,
              { type: typeOf(sample[name]), description },
            ]),
          ),
        },
        example: sample,
      },
    };
  });
  return [...doors, ...events];
}

type Outcome = { ok: boolean; output: string; ms?: number | undefined; onlyYou?: boolean };

/** A run apart: the plugin's real notes and counters stay as they are. */
async function tryEvent(
  id: string,
  hook: string,
  payload: Record<string, unknown>,
): Promise<Outcome> {
  const answer = await dispatchPluginHooks(hook, payload, {
    allowDisabled: true,
    pluginId: id,
    test: true,
  });
  const [one] = (answer.fired ?? []) as {
    ok?: boolean;
    error?: string;
    result?: unknown;
    insight?: PluginInsight | null;
  }[];
  if (!one?.ok)
    return { ok: false, output: one?.error || answer.error || "The plugin gave no answer." };
  const card = one.insight;
  const said = [
    card ? `Its note: ${card.title}\n${card.text}` : "It ran and left no note.",
    one.result ? outputText(one.result) : "",
  ];
  return { ok: true, output: said.filter(Boolean).join("\n\n") };
}

async function tryDoor(id: string, name: string, args: Record<string, unknown>): Promise<Outcome> {
  const answer = (await invokeToolPack(`${id}#${name}`, args, { allowDisabled: true })) as {
    ok?: boolean;
    value?: unknown;
    error?: string;
    ms?: number;
    private?: boolean;
  };
  const rest = { ms: answer.ms, onlyYou: answer.private === true };
  if (!answer.ok) return { ok: false, output: answer.error || "The test failed.", ...rest };
  const lead = answerWords(answer.value);
  const all = outputText(answer.value);
  return {
    ok: true,
    output: (lead && lead !== all ? `${lead}\n\n${all}` : all) || "(no output)",
    ...rest,
  };
}

/** Runs one try and says how it went; a failure is an answer too. */
export async function runTry(
  row: CapabilityView,
  what: Try,
  args: Record<string, unknown>,
): Promise<TestResult> {
  const started = Date.now();
  const done: Outcome = await (what.event ? tryEvent : tryDoor)(row.id, what.key, args).catch(
    (failure: unknown) => ({
      ok: false,
      output: failure instanceof Error ? failure.message : "The test failed.",
    }),
  );
  return {
    toolId: row.id,
    label: `${row.name} · ${what.label}`,
    action: what.key,
    ok: done.ok,
    at: Date.now(),
    ms: done.ms ?? Date.now() - started,
    output: done.output,
    onlyYou: what.private || done.onlyYou === true,
  };
}
