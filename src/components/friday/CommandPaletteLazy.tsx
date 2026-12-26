/** The Ctrl+K palette, loaded the first time it opens; the shell holds only its key and its open state. */
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { palette } from "@/lib/friday/palette";

const CommandPalette = lazy(() => import("@/components/friday/CommandPalette"));

export function CommandPaletteLazy({ onLife }: { onLife: (mode: "restart" | "shutdown") => void }) {
  const open = useSyncExternalStore(palette.subscribe, palette.isOpen, () => false);
  const [everOpened, setEverOpened] = useState(false);
  if (open && !everOpened) setEverOpened(true);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey)) return;
      if (event.shiftKey || event.altKey || event.isComposing) return;
      event.preventDefault();
      palette.toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (!everOpened) return null;
  return (
    <Suspense fallback={null}>
      <CommandPalette open={open} onLife={onLife} />
    </Suspense>
  );
}
