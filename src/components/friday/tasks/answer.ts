import { toast } from "sonner";

/** Runs an answer; what goes wrong is said, never lost. */
export async function answer(
  run: (() => unknown) | undefined,
): Promise<{ ok: boolean; note?: string }> {
  if (!run) return { ok: false };
  try {
    const said = await run();
    return { ok: true, ...(typeof said === "string" ? { note: said } : {}) };
  } catch (failure) {
    toast.error(failure instanceof Error ? failure.message : "The answer did not go through.");
    return { ok: false };
  }
}
