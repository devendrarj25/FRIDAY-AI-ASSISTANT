import { Brain, FlaskConical, Loader2, RefreshCw, Search, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { askConfirm } from "@/lib/friday/ask-owner";
import { askVerified, canAsk } from "@/lib/friday/ask";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  hub,
  type HubAnalysis,
  type HubCandidate,
  type HubResource,
  type StagedFile,
} from "@/lib/friday/hub-engine";
import { SANDBOX_ADDRESS } from "@/lib/friday/sandbox-sections";
import { FileWorkbench } from "../files/FileWorkbench";
import { useFileEditor } from "../files/use-file-editor";

/**
 * Hub workbench.
 *
 * Everything here works on the *staged* copy of an import: browse it, read and
 * edit files, ask FRIDAY what it contains, run it in an isolated sandbox
 * project, and finally adopt only the capabilities the owner ticked. The live
 * FRIDAY tree is untouched until "Install selected".
 */
const STATUS_TONE: Record<HubCandidate["status"], "accent" | "warning" | "muted"> = {
  new: "accent",
  updated: "warning",
  identical: "muted",
};

const kb = (bytes: number) =>
  bytes > 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

export function HubWorkbench({ resource }: { resource: HubResource }) {
  const [analysis, setAnalysis] = useState<HubAnalysis | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [files, setFiles] = useState<StagedFile[]>([]);
  const navigate = useNavigate();
  const editor = useFileEditor(`hub:${resource.scanId}`, {
    read: (path) => hub.readStaged(resource, path),
    write: (path, text) => hub.writeStaged(resource, path, text),
  });
  const [busy, setBusy] = useState<string>("");
  const [advice, setAdvice] = useState("");

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch (error) {
      toast.error(label, {
        description: error instanceof Error ? error.message : "Unknown error",
      });
    } finally {
      setBusy("");
    }
  };

  const analyze = () =>
    run("Analyse", async () => {
      const result = await hub.analyze(resource);
      setAnalysis(result);
      if (!result.ok) {
        toast.error("Analysis failed", { description: result.error });
        return;
      }
      // Pre-tick everything FRIDAY does not have yet; identical files are left
      // alone so an adoption never rewrites the tree with the same bytes.
      setPicked(
        new Set((result.candidates ?? []).filter((c) => c.status !== "identical").map((c) => c.id)),
      );
      setFiles(await hub.stagedFiles(resource));
    });

  // The files stand here at once; the comparison with what FRIDAY has is one press.
  useEffect(
    () =>
      deferEffect(() => {
        hub
          .stagedFiles(resource)
          .then(setFiles)
          .catch(() => setFiles([]));
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one read per staged copy
    [resource.scanId],
  );

  const ask = () =>
    run("Ask FRIDAY", async () => {
      const list = (analysis?.candidates ?? [])
        .slice(0, 40)
        .map((c) => `${c.status.padEnd(9)} ${c.dest} (${c.kind}, ${c.files} files)`)
        .join("\n");
      const result = await askVerified(
        [
          `I imported "${resource.name}" (${resource.source}) into my Hub staging area.`,
          analysis?.mode ? `Detected package type: ${analysis.mode}.` : "",
          list ? `Capabilities found:\n${list}` : "",
          editor.file
            ? `Currently open file ${editor.file.path}:\n${editor.file.text.slice(0, 4000)}`
            : "",
          "In short bullets: what is this, which parts are worth adopting into FRIDAY, and what should I be careful about?",
        ]
          .filter(Boolean)
          .join("\n\n"),
        { system: "You are FRIDAY reviewing an import for your owner. Be concrete and brief." },
      );
      if (!result.answer) throw new Error(result.attempts.at(-1)?.error ?? "no model answered");
      setAdvice(result.answer);
    });

  const workbench = () =>
    run("Open sandbox", async () => {
      const result = await hub.openWorkbench(resource);
      if (!result.ok) {
        toast.error("Sandbox failed", { description: result.error });
        return;
      }
      toast.success("Sandbox project created", {
        description: `${result.project?.name}: run and test it there. FRIDAY herself is not touched.`,
        action: {
          label: "Open it",
          onClick: () =>
            void navigate(
              SANDBOX_ADDRESS.link({ section: "projects", item: result.project?.id }) as never,
            ),
        },
      });
    });

  const install = async () => {
    const yes = await askConfirm({
      title: `Install ${picked.size} selected part(s) into FRIDAY?`,
      lines: [
        ...[...picked].slice(0, 5),
        ...(picked.size > 5 ? [`and ${picked.size - 5} more`] : []),
        "What they replace is backed up first. Each new item stays off until it passes its own test.",
      ],
      confirmLabel: "Install",
    });
    if (!yes) return;
    await run("Install selected", async () => {
      const result = await hub.extract(resource, [...picked]);
      if (!result.ok) {
        toast.error("Install failed", { description: result.error });
        return;
      }
      const checks = ("verification" in result && result.verification) || [];
      const failed = checks.filter((check) => !check.ok).length;
      if (failed)
        toast.warning(`Installed, but ${failed} of ${checks.length} did not pass the test`, {
          description: "They stay off. Overview says why.",
        });
      else
        toast.success(`Installed ${result.applied ?? 0} file(s)`, {
          description: "Remove takes them out again and puts the old files back.",
        });
      setAnalysis(null);
      setPicked(new Set());
    });
  };

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const askable = canAsk();
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={Boolean(busy)} onClick={() => analyze()}>
          {busy === "Analyse" ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Search className="size-3.5" />
          )}
          Analyse contents
        </Button>
        <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => workbench()}>
          {busy === "Open sandbox" ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <FlaskConical className="size-3.5" />
          )}
          Open in sandbox
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={Boolean(busy) || !askable}
          title={askable ? undefined : "Connect a model first"}
          onClick={() => ask()}
        >
          {busy === "Ask FRIDAY" ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Brain className="size-3.5" />
          )}
          Ask FRIDAY
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={Boolean(busy) || !picked.size}
          title={picked.size ? undefined : "Analyse the contents and tick what you want"}
          onClick={() => install()}
        >
          {busy === "Install selected" ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Sparkles className="size-3.5" />
          )}
          Install selected ({picked.size})
        </Button>
      </div>

      {analysis && !analysis.ok ? (
        <ErrorState
          title="The package could not be analysed"
          error={analysis.error}
          onRetry={() => void analyze()}
        />
      ) : null}
      {analysis?.summary ? (
        <p className="text-xs text-muted-foreground">
          {analysis.summary.total} files · {analysis.summary.new} new · {analysis.summary.updated}{" "}
          updated · {analysis.summary.identical} identical
          {analysis.label ? ` · ${analysis.label}` : ""}
        </p>
      ) : null}
      {analysis?.candidates?.length ? (
        <ul className="max-h-64 space-y-1 overflow-auto pr-1">
          {analysis.candidates.map((candidate) => (
            <li
              key={candidate.id}
              className="flex items-start gap-2 rounded-ctl border border-border bg-surface px-2 py-1.5"
            >
              <input
                type="checkbox"
                className="mt-1 accent-primary"
                checked={picked.has(candidate.id)}
                disabled={candidate.status === "identical"}
                title={candidate.status === "identical" ? "FRIDAY has exactly this" : undefined}
                onChange={() => toggle(candidate.id)}
                aria-label={`Select ${candidate.dest}`}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-xs text-foreground">{candidate.name}</span>
                  <StatusPill label={candidate.kind} tone="muted" />
                  <StatusPill label={candidate.status} tone={STATUS_TONE[candidate.status]} />
                </div>
                <p className="truncate text-meta-sm text-muted-foreground" title={candidate.dest}>
                  {candidate.dest} · {candidate.files} files · {kb(candidate.bytes)}
                  {candidate.version ? ` · v${candidate.version}` : ""}
                </p>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {advice ? (
        <div>
          <p className="label-xs mb-1 text-primary">What FRIDAY says</p>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-ctl border border-primary/20 bg-surface p-2 text-data text-muted-foreground">
            {advice}
          </pre>
        </div>
      ) : null}

      {files.length ? (
        <FileWorkbench
          files={files}
          editor={editor}
          empty="No files."
          placeholder="Open a file from the staged import to preview or edit it."
          tools={
            <Button
              size="sm"
              variant="ghost"
              className="px-2"
              aria-label="Reload file list"
              title="Reload file list"
              disabled={Boolean(busy)}
              onClick={() => run("Reload", async () => setFiles(await hub.stagedFiles(resource)))}
            >
              <RefreshCw className="size-3.5" />
            </Button>
          }
        />
      ) : (
        <EmptyState
          title="No staged copy on this PC"
          hint="It was cleaned up after the import. Bring the package in again to look inside."
        />
      )}
    </div>
  );
}
