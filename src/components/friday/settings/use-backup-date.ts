/** When memory was last saved: the copy of this window, or the one on the disk when the window has none (new root, reinstall). */
import { useEffect, useState } from "react";
import { memory } from "@/lib/friday/self/memory-engine";
import { useMemory } from "@/lib/friday/self/use-self";

export function useBackupDate(): number | null {
  // Drawn again after each write, so a snapshot taken anywhere shows here.
  useMemory();
  const here = memory.lastBackupAt();
  const [onDisk, setOnDisk] = useState<number | null>(null);
  useEffect(() => {
    if (here) return undefined;
    let live = true;
    void memory
      .lastBackupAtAnywhere()
      .then((at) => {
        if (live && at) setOnDisk(at);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [here]);
  return here ?? onDisk;
}
