import { useSyncExternalStore } from "react";
import { EMPTY_MODELS_PREFS, modelsPrefs, type ModelsPrefs } from "./models-prefs";

/** The Models page preferences (favourites, hidden, recent). Re-renders when they change. */
export function useModelsPrefs(): ModelsPrefs {
  return useSyncExternalStore(
    modelsPrefs.subscribe,
    modelsPrefs.getSnapshot,
    () => EMPTY_MODELS_PREFS,
  );
}
