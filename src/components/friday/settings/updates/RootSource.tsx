/**
 * The choices of the folder update that come before the buttons: where the newest FRIDAY comes from (GitHub, or a zip the
 * owner picked in the native dialog; a Git checkout keeps its own remote), what happens to the owner's own edits (the same
 * three outcomes as the CLI), the branch, and the access row for a private repository. Pure presentation: RootTab owns the state.
 */
import { FileArchive, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { StatusPill } from "@/components/friday/ui";
import { ROOT_POLICIES, type RootPolicy } from "@/lib/friday/root-update";
import { useUpdates } from "./UpdatesContext";

export type FolderSource = "github" | "local";

const SOURCES: ReadonlyArray<{ id: FolderSource; label: string; hint: string }> = [
  { id: "github", label: "GitHub", hint: "Download the newest commit of the connected branch now." },
  { id: "local", label: "A zip I downloaded", hint: "Use a source zip from github.com that is already on this PC." },
];

const bytesText = (n?: number) => (n ? `${(n / (1024 * 1024)).toFixed(1)} MB` : "");

/** Where the newest FRIDAY comes from. A Git checkout shows its fixed, read-only source instead of a choice. */
export function SourceChooser({
  isCheckout,
  source,
  onSource,
  zipName,
  zipBytes,
  onPickZip,
  remote,
  disabled,
  describedBy,
}: {
  isCheckout: boolean;
  source: FolderSource;
  onSource: (next: FolderSource) => void;
  zipName?: string | undefined;
  zipBytes?: number | undefined;
  onPickZip: () => void;
  remote?: string | undefined;
  disabled: boolean;
  describedBy?: string | undefined;
}) {
  if (isCheckout) {
    return (
      <div className="mt-3 text-xs">
        <p className="text-muted-foreground">Where the newest FRIDAY comes from</p>
        <p className="text-foreground">Git (this checkout){remote ? `: ${remote}` : ""}</p>
      </div>
    );
  }
  return (
    <fieldset className="mt-3 space-y-2 text-xs">
      <legend className="text-muted-foreground" id="root-source-label">
        Where the newest FRIDAY comes from
      </legend>
      <RadioGroup
        aria-labelledby="root-source-label"
        value={source}
        onValueChange={(next) => onSource(next as FolderSource)}
        className="gap-1.5"
      >
        {SOURCES.map((item) => (
          <div key={item.id} className="flex items-start gap-2">
            <RadioGroupItem value={item.id} id={`root-source-${item.id}`} disabled={disabled} className="mt-0.5" />
            <Label htmlFor={`root-source-${item.id}`} className="cursor-pointer text-xs font-normal">
              <span className="text-foreground">{item.label}</span>
              <span className="block text-meta-sm text-muted-foreground">{item.hint}</span>
            </Label>
          </div>
        ))}
      </RadioGroup>
      {source === "local" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={disabled}
            aria-describedby={describedBy}
            onClick={onPickZip}
          >
            <FileArchive className="size-4" /> {zipName ? "Choose a different zip" : "Choose a zip"}
          </Button>
          <span className="break-all text-muted-foreground" aria-live="polite">
            {zipName ? `${zipName} ${bytesText(zipBytes)}`.trim() : "No zip chosen yet."}
          </span>
        </div>
      ) : null}
    </fieldset>
  );
}

/** What happens to the owner's own edits when the update touches the same files: the three outcomes the CLI has. */
export function PolicyChooser({
  policy,
  onPolicy,
  disabled,
}: {
  policy: RootPolicy;
  onPolicy: (next: RootPolicy) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="mt-3 space-y-2 text-xs">
      <legend className="text-muted-foreground" id="root-policy-label">
        If an update touches a file you edited
      </legend>
      <RadioGroup
        aria-labelledby="root-policy-label"
        value={policy}
        onValueChange={(next) => onPolicy(next as RootPolicy)}
        className="gap-1.5"
      >
        {ROOT_POLICIES.map((item) => (
          <div key={item.id} className="flex items-start gap-2">
            <RadioGroupItem value={item.id} id={`root-policy-${item.id}`} disabled={disabled} className="mt-0.5" />
            <Label htmlFor={`root-policy-${item.id}`} className="cursor-pointer text-xs font-normal">
              <span className="text-foreground">{item.label}</span>
              <span className="block text-meta-sm text-muted-foreground">{item.hint}</span>
            </Label>
          </div>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

/** The private-repository path: is a token saved, did it test well. The token itself is never here. */
export function AccessRow({ needsToken }: { needsToken: boolean }) {
  const c = useUpdates();
  const saved = Boolean(c.config?.hasUpdateToken);
  const test = c.tokenTest;
  return (
    <div className="mt-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">Access to a private repository</span>
        <StatusPill
          label={saved ? "token saved, encrypted" : "no token"}
          tone={saved ? "primary" : needsToken ? "warning" : "muted"}
        />
        {test ? (
          <span className={test.ok && test.valid !== false ? "text-primary" : "text-warning"}>
            {test.message || (test.ok ? "The token is accepted." : test.error || "The token was not accepted.")}
          </span>
        ) : null}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <Button variant="outline" disabled={!saved || c.locked} title={!saved ? "Save a token first" : undefined} onClick={() => c.testToken?.()}>
          <KeyRound className="size-4" /> Test the token
        </Button>
        <Button variant="ghost" onClick={() => c.goTab("repository")}>
          {saved ? "Open Repository and token" : "Save a token"}
        </Button>
      </div>
      {needsToken && !saved ? (
        <p className="mt-1 text-warning" role="alert">
          This repository needs a read-only token. Save one, then press Retry.
        </p>
      ) : null}
    </div>
  );
}
