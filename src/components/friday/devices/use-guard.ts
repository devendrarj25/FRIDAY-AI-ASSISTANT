/** Runs one press of the Devices page: the button waits, and the owner hears how it went. */
import { useState } from "react";
import { toast } from "sonner";

export function useGuard() {
  const [busy, setBusy] = useState<string | null>(null);
  const guard = async (key: string, done: string, run: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await run();
      if (done) toast.success(done);
      return true;
    } catch (error) {
      toast.error((error as Error)?.message || "It did not work.");
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, guard };
}
export type Guard = ReturnType<typeof useGuard>;
