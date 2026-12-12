/**
 * Older Portable copies: listed only after the running Portable file started healthy, removed only after the owner
 * says yes in FRIDAY's own confirmation (it names every file). Nothing is removed by itself.
 */
import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import {
  githubPortableCopies,
  githubPortablePrune,
  type PortableCopies as Listing,
} from "@/lib/friday/github-updates";

const mb = (bytes: number) => `${Math.ceil(bytes / 1048576)} MB`;

export function PortableCopies({ busy }: { busy: boolean }) {
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [list, setList] = useState<Listing["copies"]>([]);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    githubPortableCopies()
      .then((got) => {
        if (!live) return;
        if (!got.ok) throw new Error("The copies could not be listed.");
        setList(got.copies);
        setState("ready");
      })
      .catch((e) => {
        if (!live) return;
        setError(e instanceof Error ? e.message : String(e));
        setState("error");
      });
    return () => {
      live = false;
    };
  }, [tick]);

  const load = () => {
    setState("loading");
    setTick((n) => n + 1);
  };

  const removeNow = async () => {
    setWorking(true);
    try {
      const got = await githubPortablePrune(list.map((c) => c.file));
      if (got.declined) return;
      if (!got.ok) toast.error(got.error || got.failed?.[0]?.error || "Nothing was removed.");
      else toast.success(`${got.removed?.length ?? 0} older Portable file(s) removed.`);
    } finally {
      setWorking(false);
      load();
    }
  };

  const remove = () => {
    void removeNow();
  };

  return (
    <HudPanel
      title="Older Portable copies"
      hint="Offered after the new Portable file started well. The file to go back to stays; you confirm before anything is removed."
    >
      {state === "loading" ? (
        <LoadingState label="Looking for older copies…" rows={1} />
      ) : state === "error" ? (
        <ErrorState
          title="The older copies could not be listed"
          error={error}
          onRetry={load}
        />
      ) : list.length ? (
        <div className="space-y-2 text-xs">
          <ul className="space-y-1">
            {list.map((copy) => (
              <li key={copy.file} className="break-all text-muted-foreground">
                {copy.file} · {mb(copy.bytes)}
              </li>
            ))}
          </ul>
          <Button size="sm" variant="outline" disabled={busy || working} onClick={remove}>
            <Trash2 className="size-4" /> Remove older copies
          </Button>
        </div>
      ) : (
        <EmptyState
          title="No older Portable copies"
          hint="Nothing is listed until an update has started well, and only copies other than the file to go back to."
        />
      )}
    </HudPanel>
  );
}
