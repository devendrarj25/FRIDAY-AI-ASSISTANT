/**
 * FRIDAY's own part of a work setup: she keeps quiet, and one model answers, while the setup is in use. The toolkit that
 * opens the apps asks for it through the desk (desk-services.ts); closing the setup puts back what was there before.
 */
import { applySelectionMode, pinManualModel } from "./model-modes";
import { modelRegistry } from "./model-registry";
import { readLocalState, restoreFromDisk, writeState } from "./persist";
import { preferences } from "./preferences";

const KEY = "friday.work-setup-before.v1";
// The FRIDAY folder is the store and the browser copy its cache: a new browser profile (a reinstall) reads it back.
restoreFromDisk(KEY, () => undefined);
type RouteMode = ReturnType<typeof modelRegistry.getSnapshot>["routeMode"];
type Before = { name: string; quiet?: boolean; model?: { mode: RouteMode; selected: string[] } };
type Answer = { ok: boolean; error?: string; [key: string]: unknown };

export async function applySetupParts(input: Record<string, unknown>): Promise<Answer> {
  const name = String(input["name"] ?? "").trim();
  const quiet = typeof input["quiet"] === "boolean" ? input["quiet"] : null;
  const model = typeof input["model"] === "string" ? input["model"].trim() : "";
  if (!name || (quiet === null && !model)) return { ok: false, error: "Nothing to set." };
  // A second setup opened over the first keeps what was there before the first.
  const kept = readLocalState<Before>(KEY);
  const before: Before = { ...kept, name };
  const out: Answer = { ok: true };
  if (quiet !== null) {
    before.quiet ??= preferences.getSnapshot().toggles["doNotDisturb"] === true;
    preferences.setToggle("doNotDisturb", quiet);
    out["quiet"] = true;
  }
  if (model) {
    const now = modelRegistry.getSnapshot();
    if (model !== "auto" && !now.models.some((row) => row.id === model)) {
      out.ok = quiet !== null;
      out["model"] = false;
      out["modelError"] = "That model is not on this PC now, so FRIDAY's choice stays as it was.";
    } else {
      before.model ??= { mode: now.routeMode, selected: [...now.selected] };
      if (model === "auto") await applySelectionMode("auto");
      else await pinManualModel(model);
      out["model"] = true;
    }
  }
  if (before.quiet !== undefined || before.model) writeState(KEY, before);
  return out;
}

export async function restoreSetupParts(input: Record<string, unknown>): Promise<Answer> {
  const before = readLocalState<Before>(KEY);
  if (!before || before.name !== String(input["name"] ?? "").trim())
    return { ok: true, restored: [] };
  const restored: string[] = [];
  if (before.quiet !== undefined) {
    preferences.setToggle("doNotDisturb", before.quiet);
    restored.push("quiet");
  }
  if (before.model) {
    modelRegistry.setSelection(before.model.selected);
    await applySelectionMode(before.model.mode, {
      ...(before.model.selected[0] ? { pin: before.model.selected[0] } : {}),
    });
    restored.push("model");
  }
  writeState(KEY, null);
  return { ok: true, restored };
}
