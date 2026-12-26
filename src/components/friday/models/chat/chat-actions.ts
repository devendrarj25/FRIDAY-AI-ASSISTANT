import { toast } from "sonner";
import {
  applySelectionMode,
  pinManualModel,
  useAutomatic as handBackToAutomatic,
} from "@/lib/friday/model-modes";
import type { RouteMode, RouteSurface } from "@/lib/friday/model-registry";
import { modelRegistry } from "@/lib/friday/model-registry";
import { modelsPrefs, RECENT_ANY } from "@/lib/friday/models-prefs";

/**
 * The writes the Chat tab makes, each through the one registry path (model-modes.ts). They write a preference the router
 * reads; the router still applies both firewalls, so a pick never bypasses privacy or billing.
 */

/** Pin one model for chat (switches to Manual) and remember it as recent. */
export async function pinChatModel(id: string, name: string): Promise<void> {
  await pinManualModel(id);
  modelsPrefs.noteUsed(RECENT_ANY, id);
  toast.success(`${name} answers chat. Privacy and billing rules still apply.`);
}

/** Pin one model for spoken turns: voice gets its own choice, chat keeps what it had. */
export async function pinVoiceModel(id: string, name: string): Promise<void> {
  await pinManualModel(id, { surface: "voice" });
  modelsPrefs.noteUsed(RECENT_ANY, id);
  toast.success(`${name} answers in voice. Privacy and billing rules still apply.`);
}

/** Hand the choice back to FRIDAY: Auto, no picks. */
export async function chooseAutomatic(surface: RouteSurface = "chat"): Promise<void> {
  await handBackToAutomatic({ surface });
  toast.success("Automatic: FRIDAY picks the model for each turn.");
}

/** Switch the routing mode; the registry trims or clears the picks the new mode cannot use. */
export async function chooseMode(mode: RouteMode, surface: RouteSurface = "chat"): Promise<void> {
  await applySelectionMode(mode, { surface });
}

/** Drop the picks without changing the mode (Auto and Hybrid ignore picks, so a left-over pick only misleads). */
export function clearPicks(surface: RouteSurface = "chat"): void {
  if (surface === "voice") void modelRegistry.setVoiceRoute({ ids: [] });
  else modelRegistry.clearSelection();
}
