/** "Upload a voice": a recording is checked on this PC, he says that he may use it, and it becomes a voice of FRIDAY. */
import { useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { Check, HardDriveDownload, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { ownVoiceList } from "@/lib/friday/her-voice";
import {
  checkOwnVoiceRecording,
  checkRows,
  makeOwnVoice,
  OWN_VOICE_ACCEPT,
  type OwnVoiceConsent,
  type RecordingCheck,
} from "@/lib/friday/own-voices";
import { adoptOwnVoice } from "@/lib/friday/voice-library";

export function UploadVoiceDialog({
  onMade,
  label = "Upload a voice",
}: {
  onMade: () => void;
  /** The library keeps the name its button always had. */
  label?: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const router = useRouter({ warn: false });
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<RecordingCheck | null>(null);
  const [busy, setBusy] = useState<"" | "checking" | "making">("");
  const [name, setName] = useState("");
  const [whose, setWhose] = useState<OwnVoiceConsent>("own-voice");
  const [agreed, setAgreed] = useState(false);
  const [problem, setProblem] = useState("");

  // The answer of a check belongs to the file that was asked about: another file, or a closed dialog, makes it old.
  const asked = useRef(0);

  const clear = () => {
    asked.current += 1;
    setBusy("");
    setFile(null);
    setCheck(null);
    setName("");
    setAgreed(false);
    setProblem("");
  };
  const take = async (next: File | undefined) => {
    if (!next || busy === "making") return;
    clear();
    const mine = asked.current;
    setFile(next);
    setName(next.name.replace(/\.[^.]+$/, "").slice(0, 60));
    setBusy("checking");
    const answer = await checkOwnVoiceRecording({ file: next });
    if (asked.current !== mine) return;
    setCheck(answer);
    setBusy("");
  };
  const make = async () => {
    if (!file) return;
    setBusy("making");
    setProblem("");
    const made = await makeOwnVoice({ file, label: name.trim(), consent: whose });
    setBusy("");
    if (!made.ok) {
      setProblem(made.reason);
      return;
    }
    adoptOwnVoice(made.voice, file.size);
    await ownVoiceList.refresh();
    toast.success(`She speaks as "${made.voice.label}" now`);
    setOpen(false);
    clear();
    onMade();
  };

  const good = check?.ok === true;
  const engineMissing = check?.engineReady === false;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // A voice that is being made is hers in some seconds: the dialog stays until that is said.
        if (!next && busy === "making") return;
        setOpen(next);
        if (!next) clear();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <HardDriveDownload className="size-4" /> {label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Upload a voice</DialogTitle>
          <DialogDescription>
            One person, 10 to 20 seconds of clear speech, no music. It is checked and made on this
            PC; nothing is sent anywhere.
          </DialogDescription>
        </DialogHeader>
        <div
          className="space-y-3"
          data-testid="upload-voice"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            void take(event.dataTransfer.files[0]);
          }}
        >
          <input
            ref={picker}
            type="file"
            className="hidden"
            accept={OWN_VOICE_ACCEPT}
            aria-label="Sound file of the voice"
            onChange={(event) => {
              void take(event.target.files?.[0]);
              event.currentTarget.value = "";
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== ""}
              onClick={() => picker.current?.click()}
            >
              Choose a sound file
            </Button>
            <span className="min-w-0 truncate text-meta-sm text-muted-foreground">
              {file ? file.name : "or drop it here: WAV, MP3, M4A, OGG or FLAC, up to 60 MB"}
            </span>
          </div>
          {busy ? (
            <p role="status" className="flex items-center gap-2 text-meta-sm text-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              {busy === "checking" ? "Checking the recording" : "Making the voice, some seconds"}
            </p>
          ) : null}
          {check ? (
            <ul aria-label="What was checked" className="space-y-1 text-meta-sm">
              {checkRows(check).map((row) => (
                <li key={row.label} className="flex items-center gap-2">
                  {row.ok ? (
                    <Check className="size-4 text-success" aria-hidden="true" />
                  ) : (
                    <X className="size-4 text-destructive" aria-hidden="true" />
                  )}
                  <span className="text-foreground">{row.label}</span>
                  <span className="sr-only">{row.ok ? "good" : "not good"}</span>
                  <span className="text-muted-foreground">{row.detail}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {check && !check.ok ? (
            <p role="alert" className="text-meta-sm text-warning">
              {check.reason}
            </p>
          ) : null}
          {engineMissing ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="alert" className="min-w-0 flex-1 text-meta-sm text-warning">
                FRIDAY Voice Live is not on this PC yet. Get it first, then come back.
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void router?.navigate({
                    to: "/models",
                    search: { section: "local", open: "get", kind: "voices" } as never,
                  })
                }
              >
                Get FRIDAY Voice Live
              </Button>
            </div>
          ) : null}
          {good && !engineMissing ? (
            <>
              <EditField label="Name of the voice" value={name} onChange={setName} />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="label-xs text-muted-foreground">Whose voice is it</span>
                <SegmentedControl
                  label="Whose voice is it"
                  value={whose}
                  options={[
                    { id: "own-voice", label: "Mine" },
                    { id: "permission", label: "Somebody else's" },
                  ]}
                  onChange={(next) => {
                    setWhose(next);
                    setAgreed(false);
                  }}
                />
              </div>
              <label className="flex items-start gap-2 text-meta-sm text-foreground">
                <Checkbox
                  checked={agreed}
                  onCheckedChange={(next) => setAgreed(next === true)}
                  aria-label="I may use this voice"
                />
                <span>
                  {whose === "own-voice"
                    ? "This is my own voice."
                    : "It is a made-up voice, or I have the person's clear permission. It is not a famous person."}
                </span>
              </label>
            </>
          ) : null}
          {problem ? (
            <p role="alert" className="text-meta-sm text-destructive">
              {problem}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            disabled={!good || engineMissing || !agreed || !name.trim() || busy !== ""}
            title={
              !good
                ? "Choose a recording that passes the check first"
                : !agreed
                  ? "Tick that you may use this voice first"
                  : undefined
            }
            onClick={() => void make()}
          >
            {busy === "making" ? "Importing…" : "Make this voice"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
