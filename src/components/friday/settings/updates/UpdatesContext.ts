import { createContext, useContext } from "react";
import type { UpdatesController } from "./useUpdatesController";

export type UpdatesTab = "overview" | "check" | "install" | "root" | "repository" | "history";

export type UpdatesView = UpdatesController & { goTab: (tab: UpdatesTab) => void };

const Context = createContext<UpdatesView | null>(null);

export const UpdatesProvider = Context.Provider;

/** The one controller of the Updates section, read by every tab. */
export function useUpdates(): UpdatesView {
  const value = useContext(Context);
  if (!value) throw new Error("useUpdates needs the UpdatesSection around it.");
  return value;
}
