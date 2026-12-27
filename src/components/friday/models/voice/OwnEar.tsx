import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { desktopApi, type OwnEarStatus } from "@/lib/friday/desktop";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useModelsJump } from "../use-models-jump";

/**
 * The buttons of an own Whisper folder: `Use as ear` lets it hear a test line first and only an ear that passed is
 * taken; `Back to her own ears` hands listening back to the plan of this PC.
 */
export function OwnEarButtons({ name, label }: { name: string; label: string }) {
  const used = usePreferences().voice.ownEar === name;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ error: boolean; text: string } | null>(null);
  const ask = desktopApi()?.ownEar;

  const test = async (use: boolean) => {
    if (!ask) return;
    setBusy(true);
    setNote(null);
    try {
      const out = await ask(name);
      if (!out.ok) {
        setNote({ error: true, text: `${label} did not pass the hearing test: ${out.error}.` });
        return;
      }
      if (use) preferences.setVoice({ ownEar: name });
      setNote({
        error: false,
        text: `${use ? `${label} hears you now. ` : ""}In the test it heard: "${out.text}"`,
      });
    } catch (error) {
      setNote({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1" data-own-ear={name}>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !ask}
          title={ask ? undefined : "This needs the FRIDAY desktop app"}
          onClick={() => {
            if (used) {
              preferences.setVoice({ ownEar: "" });
              setNote(null);
              toast.success("FRIDAY's own ears hear you again");
            } else void test(true);
          }}
        >
          {used ? "Back to her own ears" : busy ? "Testing" : "Use as ear"}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy || !ask} onClick={() => void test(false)}>
          Test hearing
        </Button>
      </div>
      {note ? (
        <p
          role={note.error ? "alert" : "status"}
          className={note.error ? "text-note text-destructive" : "text-note text-muted-foreground"}
        >
          {note.text}
        </p>
      ) : null}
    </div>
  );
}

const STATE_LINE: Record<OwnEarStatus["state"], string> = {
  none: "",
  ready: "hears every turn, in place of the ears below.",
  waiting: "is picked and hears your next words.",
  missing: "is picked, but its folder is not on this PC any more. The ears below hear you.",
  failed: "is picked, but it could not hear. The ears below hear you.",
};

/** Voice > Ears: the own ear that is picked, what became of it, and the way back. Nothing while none is picked. */
export function OwnEarLine() {
  const name = usePreferences().voice.ownEar;
  const jump = useModelsJump();
  const [status, setStatus] = useState<OwnEarStatus | null>(null);
  useEffect(() => {
    if (!name) return undefined;
    let live = true;
    void desktopApi()
      ?.ownEar?.()
      .catch(() => null)
      .then((found) => {
        if (live && found?.ok && found.state)
          setStatus({ name: found.name ?? "", state: found.state, note: found.note ?? "" });
      });
    return () => {
      live = false;
    };
  }, [name]);
  if (!name) return null;
  const state = status?.name === name ? status.state : "waiting";
  const bad = state === "missing" || state === "failed";
  return (
    <div className="hud-tile space-y-2 rounded-surface px-3 py-2.5" data-own-ear-line={state}>
      <p role="status" className={bad ? "text-sm text-warning" : "text-sm"}>
        <span className="font-medium">Your own ear {name}</span> {STATE_LINE[state]}
        {bad && status?.note ? ` Reason: ${status.note}.` : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => preferences.setVoice({ ownEar: "" })}>
          Back to her own ears
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => jump({ section: "local", open: "import" })}
        >
          Open Add your own
        </Button>
      </div>
    </div>
  );
}
