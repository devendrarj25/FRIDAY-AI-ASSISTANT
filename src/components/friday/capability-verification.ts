import { toast } from "sonner";
import {
  describeVerification,
  undoUninstall,
  verifyCapability,
  type CapabilityRemoval,
  type CapabilityVerification,
} from "@/lib/friday/marketplace";

/** One passed check in the owner's words: green only when the item is on; one that waits for him is a plain message. */
function sayPassed(result: CapabilityVerification, name: string): void {
  const installed = result.installed?.length ? ` (installed ${result.installed.join(", ")})` : "";
  const text = `${name} — ${describeVerification(result)}${installed}`;
  if (result.waiting || result.enabled === false) toast.message(text, { duration: 12000 });
  else toast.success(text);
}

/**
 * Says the REAL test-before-enable outcome of an import, install or upload, whichever button started it. A pack that
 * failed its sandbox test stays installed but off, and the owner sees the actual error (or the manual dependency
 * steps) with a Retry that runs the same test again.
 */
export function reportVerification(
  list: CapabilityVerification[] | undefined,
  fallback: string,
  onChanged: () => unknown,
): void {
  const results = list ?? [];
  if (!results.length) {
    toast.success(fallback);
    return;
  }
  for (const result of results) {
    if (result.ok) {
      sayPassed(result, result.id ?? fallback);
      continue;
    }
    const id = result.id;
    toast.error(describeVerification(result), {
      duration: 20000,
      description: id ? `${id} stays disabled until this passes.` : undefined,
      action: id
        ? {
            label: "Retry",
            onClick: async () => {
              const retry = await verifyCapability(id);
              await onChanged();
              if (retry.ok) sayPassed(retry, id);
              else toast.error(describeVerification(retry), { duration: 20000 });
            },
          }
        : undefined,
    });
  }
}

/** Says that an item is gone, what became of what it had saved, and offers it back while the notice is open. */
export function reportRemoval(
  removal: CapabilityRemoval,
  name: string,
  onChanged: () => unknown,
): void {
  const { undo } = removal;
  toast.success(`${name} removed.`, {
    duration: 15000,
    description: removal.dataKept ? "What it saved is kept on this PC." : undefined,
    action: undo
      ? {
          label: "Undo",
          onClick: async () => {
            const back = await undoUninstall(undo);
            await onChanged();
            if (back.ok) toast.success(`${name} is back.`);
            else toast.error(back.error || `${name} could not be brought back.`);
          },
        }
      : undefined,
  });
}
