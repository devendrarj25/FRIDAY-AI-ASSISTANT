/** "Make a voice": describe it, hear three, keep one. Made on this PC by the optional voice designer kit. */
import { useEffect, useState, useSyncExternalStore } from "react";
import { Loader2, Sparkles, Volume2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { EditField } from "@/components/friday/settings/fields";
import { SegmentedControl } from "@/components/friday/ui";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { ownVoiceList } from "@/lib/friday/her-voice";
import { useAssistantSlice, useHearBlocked } from "@/lib/friday/use-assistant-mode";
import { useInstaller } from "@/lib/friday/use-installer";
import {
  VOICE_DESIGNER_KIT,
  voiceDesigner,
  type DesignedVoice,
  type DesignerWish,
} from "@/lib/friday/voice-designer";
import { adoptOwnVoice, playPreviewClip, speechBlockedReason } from "@/lib/friday/voice-library";

const CHOICES = [
  {
    key: "age",
    label: "Age",
    options: [
      { id: "20s", label: "20s" },
      { id: "30s", label: "30s" },
    ],
  },
  {
    key: "sound",
    label: "Voice",
    options: [
      { id: "soft", label: "Soft" },
      { id: "clear", label: "Clear" },
      { id: "lively", label: "Lively" },
      { id: "husky", label: "Husky" },
    ],
  },
  {
    key: "pitch",
    label: "Pitch",
    options: [
      { id: "high", label: "High" },
      { id: "medium", label: "Medium" },
      { id: "low", label: "Low" },
    ],
  },
  {
    key: "mood",
    label: "Manner",
    options: [
      { id: "playful", label: "Playful" },
      { id: "calm", label: "Calm" },
    ],
  },
] as const;

const FIRST_WISH: Required<DesignerWish> = {
  age: "20s",
  sound: "soft",
  pitch: "medium",
  mood: "playful",
  text: "",
};

const ACTIVE: ReadonlySet<string> = new Set([
  "Queued",
  "Resolving",
  "Downloading",
  "Verifying",
  "Installing",
  "Configuring",
]);

export function MakeVoiceDialog({ onMade }: { onMade: () => void }) {
  const [open, setOpen] = useState(false);
  const [wish, setWish] = useState(FIRST_WISH);
  const [picked, setPicked] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const state = useSyncExternalStore(
    voiceDesigner.subscribe,
    voiceDesigner.getSnapshot,
    voiceDesigner.getSnapshot,
  );
  const auto = useAssistantSlice((s) => s.mode === "auto");
  const hearBlocked = useHearBlocked();
  const job = useInstaller().jobs.find(
    (row) => row.pkg === VOICE_DESIGNER_KIT && ACTIVE.has(row.phase),
  );
  useEffect(() => {
    if (open) void voiceDesigner.refresh();
  }, [open]);

  const { status } = state;
  const working = state.phase === "loading" || state.phase === "making";
  const hear = (voice: DesignedVoice) => {
    const blocked = speechBlockedReason();
    if (blocked) {
      toast.error(blocked);
      return;
    }
    void playPreviewClip(voice.audioBase64 ?? "", voice.mime || "audio/wav").then((ok) => {
      if (!ok) toast.error("This clip could not be played");
    });
  };
  const keep = async () => {
    if (picked === null) return;
    setSaving(true);
    const made = await voiceDesigner.save(picked, name.trim());
    setSaving(false);
    if (!made.ok) {
      toast.error(made.reason);
      return;
    }
    adoptOwnVoice(made.voice);
    await ownVoiceList.refresh();
    toast.success(`She speaks as "${made.voice.label}" now`);
    setPicked(null);
    setName("");
    setOpen(false);
    onMade();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Leaving throws the voices away, so not while the kept one is being saved from them.
        if (!next && saving) return;
        setOpen(next);
        if (!next) setPicked(null);
        // The voices he did not keep go when he leaves; a job that still runs stays and can be looked at again.
        if (!next && !working) void voiceDesigner.drop();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Sparkles className="size-4" /> Make a voice
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Make a voice</DialogTitle>
          <DialogDescription>
            Say how she should sound. FRIDAY makes three new voices on this PC and you keep one. No
            real person's voice is used.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3" data-testid="make-voice">
          {state.offline ? (
            <p role="status" className="text-meta-sm text-muted-foreground">
              Making a voice needs the FRIDAY desktop app.
            </p>
          ) : null}
          {status && !status.fits ? (
            <p role="status" className="text-meta-sm text-warning">
              {status.reason}
            </p>
          ) : null}
          {status?.fits && !status.installed ? (
            <div className="hud-tile space-y-2 rounded-ctl p-3">
              <p className="text-meta-sm text-muted-foreground">
                This needs the voice designer, about {status.downloadGb} GB to download and{" "}
                {status.diskGb} GB free on the FRIDAY drive. It stays in the FRIDAY folder and runs
                only while a voice is made. The ready voices and Upload a voice work without it.
              </p>
              {job ? (
                <p role="status" className="text-meta-sm text-foreground">
                  {job.phase}: {job.detail}
                </p>
              ) : (
                <Button size="sm" onClick={() => void voiceDesigner.install()}>
                  Download the voice designer ({status.downloadGb} GB)
                </Button>
              )}
            </div>
          ) : null}

          {status?.fits && status.installed && state.phase === "idle" ? (
            <>
              {CHOICES.map((row) => (
                <div key={row.key} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="label-xs text-muted-foreground">{row.label}</span>
                  <SegmentedControl<string>
                    label={row.label}
                    value={wish[row.key]}
                    options={row.options}
                    onChange={(next) => setWish((now) => ({ ...now, [row.key]: next }))}
                  />
                </div>
              ))}
              <EditField
                label="Or say it in your words"
                value={wish.text}
                onChange={(text) => setWish((now) => ({ ...now, text: text.slice(0, 200) }))}
              />
              {status.roomNow ? null : (
                <p role="status" className="text-meta-sm text-warning">
                  Little memory is free now. FRIDAY makes room if she can; closing other programs
                  helps.
                </p>
              )}
            </>
          ) : null}

          {working ? (
            <p role="status" className="flex items-center gap-2 text-meta-sm text-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              {state.phase === "loading"
                ? "Getting ready. This takes a moment."
                : `Making voice ${state.at + 1} of 3. ${
                    status?.device === "card"
                      ? "Each takes some seconds."
                      : "Without a big graphics card each takes some minutes."
                  }`}
            </p>
          ) : null}

          {state.voices.length ? (
            <ul className="space-y-1.5" aria-label="New voices">
              {state.voices.map((voice) => (
                <li
                  key={voice.index}
                  className="flex items-center justify-between gap-2 rounded-ctl border border-border p-2"
                >
                  <label className="flex min-w-0 items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="new-voice"
                      checked={picked === voice.index}
                      onChange={() => setPicked(voice.index)}
                    />
                    New voice {voice.index + 1}
                  </label>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={hearBlocked !== ""}
                    title={hearBlocked || undefined}
                    aria-label={`Hear new voice ${voice.index + 1}`}
                    onClick={() => hear(voice)}
                  >
                    <Volume2 className="size-4" /> Hear
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {state.voices.length && !auto ? (
            <Button size="sm" variant="outline" onClick={() => assistantMode.setMode("auto")}>
              Turn on Auto to hear her
            </Button>
          ) : null}
          {state.phase === "ready" ? (
            <EditField label="Name of the voice" value={name} onChange={setName} />
          ) : null}
          {state.problem ? (
            <p role="alert" className="text-meta-sm text-destructive">
              {state.problem}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          {working ? (
            <Button variant="outline" onClick={() => void voiceDesigner.cancel()}>
              Cancel
            </Button>
          ) : null}
          {state.phase === "ready" ? (
            <>
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => {
                  setPicked(null);
                  void voiceDesigner.drop();
                }}
              >
                Try again
              </Button>
              <Button
                disabled={picked === null || !name.trim() || saving}
                title={
                  picked === null
                    ? "Pick one of the voices first"
                    : !name.trim()
                      ? "Give the voice a name first"
                      : undefined
                }
                onClick={() => void keep()}
              >
                {saving ? "Saving…" : "Keep this voice"}
              </Button>
            </>
          ) : null}
          {status?.fits && status.installed && state.phase === "idle" ? (
            <Button onClick={() => void voiceDesigner.design(wish)}>Make three voices</Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
