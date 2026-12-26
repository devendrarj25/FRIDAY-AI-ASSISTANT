/** The "Reacts to" column: the events a plugin hears in plain words, and what else it is for. */
import type { DesktopPlugin, PluginFacts } from "@/lib/friday/desktop";
import { eventWords } from "./plugin-model";

const SHOWN = 2;

export function PluginHearsCell({
  plugin,
  hooks,
  facts,
}: {
  plugin: DesktopPlugin | undefined;
  /** What the listing says, for the moment before the plugin itself was read. */
  hooks: readonly string[];
  facts: PluginFacts | null;
}) {
  const heard = plugin?.hooks ?? hooks;
  const words = heard.map((hook) =>
    hook === "on-schedule" ? "By the clock" : eventWords(facts, hook),
  );
  const doors = (plugin?.toolInfo?.length ?? 0) + (plugin?.commandInfo?.length ?? 0);
  return (
    <span className="flex max-w-[14rem] flex-col gap-0.5 whitespace-normal text-note text-muted-foreground 2xl:max-w-[20rem]">
      <span title={words.join("\n")} className="line-clamp-2">
        {words.length
          ? `${words.slice(0, SHOWN).join(", ")}${words.length > SHOWN ? ` and ${words.length - SHOWN} more` : ""}`
          : "No event; it works when asked"}
      </span>
      {doors ? <span className="text-foreground">{`${doors} to ask for`}</span> : null}
    </span>
  );
}
