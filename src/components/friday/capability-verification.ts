import { toast } from "sonner";
import {
  describeVerification,
  verifyCapability,
  type CapabilityVerification,
} from "@/lib/friday/marketplace";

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
      toast.success(
        `${result.id ?? fallback} — ${describeVerification(result)}${
          result.installed?.length ? ` (installed ${result.installed.join(", ")})` : ""
        }`,
      );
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
              if (retry.ok) toast.success(`${id} — ${describeVerification(retry)}`);
              else toast.error(describeVerification(retry), { duration: 20000 });
            },
          }
        : undefined,
    });
  }
}
