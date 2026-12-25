/** What the owner's plugins warn about, for FRIDAY's own status answers. Small, so a turn never loads the plugin manager for it. */
import { pluginInsights, type PluginInsight } from "../desktop";

/** Warning-level plugin notes as plain lines, or "" when there are none. */
export async function pluginWarnings(
  insights: () => Promise<PluginInsight[]> = () => pluginInsights().catch(() => []),
): Promise<string> {
  const warn = (await insights()).filter((row) => row.enabled && row.level === "warn");
  if (!warn.length) return "";
  return `Plugin warnings (from the owner's plugins, newest data):\n${warn
    .slice(0, 5)
    .map((row) => `- ${row.name}: ${row.title}. ${row.text}`)
    .join("\n")}`;
}
