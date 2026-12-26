/** What is done with a package of the Hub (approve, test, switch, open, remove), each with its result said. */
import { useState } from "react";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import { hub, type HubResource } from "@/lib/friday/hub-engine";
import { healthWord } from "./hub-words";

export function useResourceActions() {
  const [busy, setBusy] = useState("");
  const act = async (key: string, job: () => Promise<void>) => {
    setBusy(key);
    try {
      await job();
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "It did not work.");
    } finally {
      setBusy("");
    }
  };
  return {
    busy,
    approve: (resource: HubResource) =>
      act(`approve:${resource.id}`, async () => {
        const ok = await hub.approve(resource.id);
        const now = hub.get(resource.id);
        if (!ok)
          toast.error(`${resource.name} was not installed`, { description: now?.healthMessage });
        else if (now?.health === "ready")
          toast.success(`${resource.name} is installed`, { description: now.healthMessage });
        else
          toast.warning(`${resource.name} is installed, but its test did not pass`, {
            description: now?.healthMessage,
          });
      }),
    test: (resource: HubResource) =>
      act(`test:${resource.id}`, async () => {
        const health = await hub.healthTest(resource.id);
        const says = hub.get(resource.id)?.healthMessage;
        if (health === "ready") toast.success(`${resource.name} works`, { description: says });
        else toast.error(`${resource.name}: ${healthWord(health)}`, { description: says });
      }),
    turn: (resource: HubResource, on: boolean) =>
      act(`turn:${resource.id}`, async () => {
        const done = await hub.setActive(resource.id, on);
        if (done.ok) toast.success(`${resource.name} is ${on ? "on" : "off"}.`);
        else toast.error(`${resource.name} was not switched`, { description: done.error });
      }),
    reveal: async (resource: HubResource) => {
      if (!(await hub.reveal(resource.id).catch(() => false)))
        toast.error("Its folder was not found on this PC.");
    },
    /** True when it left the list. */
    remove: async (resource: HubResource): Promise<boolean> => {
      const installed = resource.status === "installed";
      const yes = await askConfirm({
        title: installed ? `Remove ${resource.name}?` : `Reject ${resource.name}?`,
        lines: installed
          ? resource.backup
            ? ["Its files are taken out and what they replaced is put back."]
            : [
                "It is taken off this list. No backup was kept, so its files stay: remove the item on its own page.",
              ]
          : ["Nothing of it was installed. Its staged copy is forgotten."],
        confirmLabel: installed ? "Remove" : "Reject",
        destructive: true,
      });
      if (!yes) return false;
      let gone = false;
      await act(`remove:${resource.id}`, async () => {
        const done = await hub.remove(resource.id);
        gone = done.ok;
        if (done.ok) toast.success(`${resource.name} is ${installed ? "removed" : "rejected"}.`);
        else toast.error(`${resource.name} was not removed`, { description: done.error });
      });
      return gone;
    },
  };
}

export type ResourceActions = ReturnType<typeof useResourceActions>;
