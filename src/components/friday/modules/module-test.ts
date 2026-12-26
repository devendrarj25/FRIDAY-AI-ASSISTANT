/**
 * "Test selected" under Create and test, for a module: with something filled in it runs the first thing the module does
 * on it; untouched it runs the module's own examples on sample files, so nothing fails only because no file was named.
 */
import { checkItem, checkText } from "@/components/friday/capability/check-item";
import type { InvokeItem } from "@/components/friday/capability/use-test-box";
import { desktopApi } from "@/lib/friday/desktop";
import { formsOf, type ModuleAnswer } from "./module-app-model";

const DESKTOP_ONLY = "Modules run in the desktop app.";

export const runModuleForTest: InvokeItem = async (id, input, options) => {
  const args = Object.fromEntries(
    Object.entries(input).filter(
      ([, value]) => value !== "" && value !== null && value !== undefined,
    ),
  );
  if (!Object.keys(args).length) {
    const checked = await checkItem(id, "modules");
    return checked.ok
      ? { ok: true, value: checkText(checked), ms: checked.ms }
      : { ok: false, error: checkText(checked), ms: checked.ms };
  }
  const api = desktopApi();
  const app = await api?.moduleReport?.(id);
  const first = app ? formsOf(app)[0] : undefined;
  if (!api?.invokeModulePack || !first) return { ok: false, error: app?.error || DESKTOP_ONLY };
  const act = first.preview ?? first.act;
  return (await api.invokeModulePack(id, { action: act.name, args }, options)) as ModuleAnswer;
};
