import { createContext, useContext } from "react";
import type { SettingsTab } from "@/lib/friday/settings-sections";
import type { UpdatesController } from "./useUpdatesController";

export type UpdatesTab = SettingsTab<"updates">;

export type UpdatesView = UpdatesController & { goTab: (tab: UpdatesTab) => void };

const Context = createContext<UpdatesView | null>(null);

export const UpdatesProvider = Context.Provider;

/** The one controller of the Updates section, read by every tab. */
export function useUpdates(): UpdatesView {
  const value = useContext(Context);
  if (!value) throw new Error("useUpdates needs the UpdatesSection around it.");
  return value;
}
