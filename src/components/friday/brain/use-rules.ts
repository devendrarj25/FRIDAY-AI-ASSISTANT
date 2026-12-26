/** The rule book for a page: the live store, the open projects and the comparing part, loaded once. */
import { useEffect, useState, useSyncExternalStore } from "react";
import { identity, type IdentityState } from "@/lib/friday/brain/identity";
import { projectWorkspaces } from "@/lib/friday/project-workspace-engine";

export function useIdentity(): IdentityState {
  return useSyncExternalStore(identity.subscribe, identity.getSnapshot, identity.getSnapshot);
}

export function useOpenProjects(): { all: { id: string; name: string }[]; active: string } {
  const read = () => projectWorkspaces.activeId() ?? "";
  const active = useSyncExternalStore(projectWorkspaces.subscribe, read, read);
  return {
    all: projectWorkspaces
      .all()
      .filter((project) => !project.archived)
      .map(({ id, name }) => ({ id, name })),
    active,
  };
}

/** False until a sentence can be compared with the rules. */
export function useRulesReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void identity.rulesReady(true).then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, []);
  return ready;
}
