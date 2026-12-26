/** Every way to add an item that exists: the catalogue, GitHub, a file, a zip, a folder, a git address, or a drop. */
import { useState, type DragEvent, type ReactNode } from "react";
import {
  CheckCircle2,
  FileArchive,
  FileCode2,
  FolderUp,
  GitBranch,
  Loader2,
  PackagePlus,
  TriangleAlert,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HudPanel } from "@/components/friday/ui";
import { CapabilityImport } from "@/components/friday/CapabilityImport";
import { CapabilityMarket } from "@/components/friday/CapabilityMarket";
import { cn } from "@/lib/utils";
import type { CapabilityKind, CapabilityView } from "./capability-model";
import type { ImportReport, ImportBox } from "./use-import";
import { aWord, useWords } from "./words";

function Way({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="label-xs w-32 shrink-0 text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function Report({
  report,
  nameOf,
  onOpen,
  onClear,
}: {
  report: ImportReport;
  nameOf: (id: string) => string;
  onOpen: (id: string) => void;
  onClear: () => void;
}) {
  return (
    <div
      role="status"
      aria-label="What the import did"
      className="space-y-2 rounded-ctl border border-primary/20 p-3 text-meta"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="label-xs text-primary">Last import</h3>
        <Button size="sm" variant="ghost" className="h-7 px-2 text-note" onClick={() => onClear()}>
          <X className="size-3" />
          Dismiss
        </Button>
      </div>
      <ul className="space-y-1.5">
        {report.tools.map((t) => (
          <li key={t.id} className="flex flex-wrap items-start gap-2">
            {t.ok ? (
              <CheckCircle2 className="mt-0.5 size-3.5 text-accent" aria-hidden="true" />
            ) : (
              <TriangleAlert className="mt-0.5 size-3.5 text-warning" aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
              <span className="text-foreground">{nameOf(t.id)}</span>{" "}
              <span className="text-muted-foreground">{t.reason}</span>
            </span>
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-note"
              onClick={() => onOpen(t.id)}
            >
              {t.draft ? "Write its code" : "See what it may do"}
            </Button>
          </li>
        ))}
        {report.skipped.map((s, i) => (
          <li key={`${s.file}-${i}`} className="break-words text-note text-muted-foreground">
            Left out: <span className="font-mono">{s.file}</span> ({s.reason})
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the page says about its own packs: the marketplace, the files a pack is made of and the rule of its switches. */
export interface AddWords {
  /** What to drop: "Drop a zip, a tool folder or a tool.json here". */
  drop: string;
  /** What a pack is, in one sentence. */
  shape: string;
  /** What is on after the test, and what waits. */
  rule: string;
  /** An address shown in the empty git field. */
  gitExample: string;
  /** The languages a sample can be saved in; none hides the row. */
  samples: readonly ("js" | "python")[];
}

export function AddPanel({
  kind,
  say,
  supported,
  installedIds,
  toolkits,
  refresh,
  bring,
  nameOf,
  onOpen,
  children,
}: {
  kind: CapabilityKind;
  say: AddWords;
  supported: boolean;
  installedIds: string[];
  toolkits: CapabilityView[];
  refresh: () => Promise<unknown>;
  bring: ImportBox;
  nameOf: (id: string) => string;
  onOpen: (id: string) => void;
  /** "Write your own": the page's own form and its button. */
  children?: ReactNode;
}) {
  const words = useWords();
  const [over, setOver] = useState(false);
  const { busy, gitUrl, setGitUrl, addFrom, report, saving } = bring;
  const blocked = !supported || busy !== null;
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    if (!blocked) void bring.addDropped(Array.from(event.dataTransfer.files));
  };
  return (
    <HudPanel
      title={`Add ${aWord(words.one)}`}
      icon={PackagePlus}
      hint={`added ${words.many} stay off until FRIDAY's sandbox test passes`}
    >
      <div className="space-y-3">
        {!supported ? (
          <p className="text-note text-muted-foreground">
            Adding {aWord(words.one)} writes into your FRIDAY folder, so it needs the FRIDAY desktop
            app.
          </p>
        ) : null}
        <div
          role="group"
          aria-label={`Drop ${aWord(words.one)} here`}
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = blocked ? "none" : "copy";
            if (!blocked) setOver(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
          }}
          onDrop={onDrop}
          className={cn(
            "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-surface border border-dashed px-4 py-4 transition-colors",
            over ? "border-primary bg-primary/10" : "border-primary/30",
          )}
        >
          {busy === "drop" ? (
            <Loader2 className="size-5 animate-spin text-primary" aria-hidden="true" />
          ) : (
            <PackagePlus className="size-5 text-primary/70" aria-hidden="true" />
          )}
          <div className="min-w-[14rem] flex-1">
            <p className="text-sm text-foreground">
              {busy === "drop" ? "Adding and testing what you dropped…" : say.drop}
            </p>
            <p className="text-note text-muted-foreground">Or pick it. {say.shape}</p>
          </div>
          <span className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={blocked} onClick={() => addFrom("zip")}>
              {busy === "zip" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <FileArchive className="size-4" />
              )}
              Zip
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={blocked}
              onClick={() => addFrom("folder")}
            >
              {busy === "folder" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <FolderUp className="size-4" />
              )}
              Folder
            </Button>
          </span>
        </div>
        {report ? (
          <Report report={report} nameOf={nameOf} onOpen={onOpen} onClear={bring.clearReport} />
        ) : null}
        <Way label="From a catalogue">
          <CapabilityMarket
            tree={kind}
            installedIds={installedIds}
            onChanged={refresh}
            toolkits={toolkits}
          />
          <CapabilityImport tree={kind} installedIds={installedIds} onChanged={refresh} />
        </Way>
        <Way label="Git clone">
          <Input
            value={gitUrl}
            onChange={(event) => setGitUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void addFrom("git");
            }}
            placeholder={say.gitExample}
            aria-label="Git repository URL"
            className="h-8 min-w-[16rem] flex-1 font-mono text-xs"
            disabled={blocked}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={blocked || !gitUrl.trim()}
            title={gitUrl.trim() ? undefined : "Paste the address of a git repository first"}
            onClick={() => addFrom("git")}
          >
            {busy === "git" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <GitBranch className="size-4" />
            )}
            Clone repo
          </Button>
          {gitUrl ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-8 px-2"
              aria-label="Clear the repository URL"
              title="Clear the repository URL"
              disabled={busy === "git"}
              onClick={() => setGitUrl("")}
            >
              <X className="size-3.5" />
            </Button>
          ) : null}
        </Way>
        {children ? <Way label="Write your own">{children}</Way> : null}
        {say.samples.length ? (
          <Way label={`Save a sample ${words.one}`}>
            {say.samples.map((language) => (
              <Button
                key={language}
                size="sm"
                variant="outline"
                disabled={!supported || saving !== null}
                title={
                  language === "js"
                    ? `A small working ${words.one} in a folder you pick, to change and drop back here`
                    : "The same in Python; Python code always asks before it runs"
                }
                onClick={() => bring.saveSample(language)}
              >
                {saving === language ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <FileCode2 className="size-4" />
                )}
                {say.samples.length === 1
                  ? "Save a sample"
                  : language === "js"
                    ? "JavaScript sample"
                    : "Python sample"}
              </Button>
            ))}
          </Way>
        ) : null}
        <p className="text-note text-muted-foreground">{say.rule}</p>
      </div>
    </HudPanel>
  );
}
