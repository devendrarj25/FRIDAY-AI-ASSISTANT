import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Download, FolderSync, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, ToggleRow } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { askConfirm } from "@/lib/friday/ask-owner";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useMemory } from "@/lib/friday/self/use-self";
import {
  confirmReset,
  cancelReset,
  decideEdit,
  decideImport,
  exportMarkdown,
  forgetVerified,
  importReview,
  mirrorEdits,
  mirrorStatus,
  pauseMemory,
  requestReset,
  restoreReset,
  setOffRecord,
  sourceGroups,
  syncMirror,
  whatDidYouUse,
  type ForgetReport,
  type MemoryUse,
  type MirrorEdit,
  type MirrorImport,
  type MirrorStatus,
  type ResetOffer,
  type SourceGroup,
} from "@/lib/friday/self/memory-controls";

/** The panels of one tab of the Memory page; Settings shows all of them. */
export type MemoryControlsPart = "all" | "privacy" | "files";

export type MemoryControlsViewProps = {
  part?: MemoryControlsPart;
  /** loading: first answer pending · ready · error: the load failed (Retry) · offline: the kernel did not answer. */
  phase: "loading" | "ready" | "error" | "offline";
  error?: string;
  paused: boolean;
  offRecord: boolean;
  mirrorOn: boolean;
  used: MemoryUse;
  sources: SourceGroup[];
  report: ForgetReport | null;
  busy: string | null;
  mirror: MirrorStatus | null;
  edits: MirrorEdit[];
  imports: MirrorImport[];
  reset: ResetOffer | null;
  onRetry: () => void;
  onPause: () => void;
  onOffRecord: () => void;
  onMirror: () => void;
  onForgetId: (id: string) => void;
  onForgetSource: (key: string) => void;
  onRebuild: () => void;
  onExport: () => void;
  onScan: () => void;
  onEdit: (edit: MirrorEdit, approve: boolean) => void;
  onImport: (entry: MirrorImport, approve: boolean) => void;
  onRequestReset: () => void;
  onConfirmReset: () => void;
  onCancelReset: () => void;
  onRestoreReset: () => void;
};

function ForgetTable({ report }: { report: ForgetReport }) {
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full text-left text-data" aria-label="Forget everywhere verification">
        <thead>
          <tr className="text-muted-foreground">
            <th className="py-1 pr-3 font-normal">Store</th>
            <th className="py-1 pr-3 font-normal">Copies found</th>
            <th className="py-1 font-normal">Note</th>
          </tr>
        </thead>
        <tbody>
          {report.stores.map((row) => (
            <tr key={row.store} className="border-t border-border/60">
              <td className="py-1 pr-3 text-foreground">{row.store}</td>
              <td className="py-1 pr-3 font-mono">{row.hits === null ? "n/a" : row.hits}</td>
              <td className="py-1 text-muted-foreground">{row.note ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-note text-muted-foreground" role="status">
        {report.ok
          ? `Verified: ${report.ids.length} item(s) are gone from every store that could be asked.`
          : "Some copies are still there. Run Forget again, or check the store named above."}
      </p>
    </div>
  );
}

/** The panels, drawn from plain props: the container below owns the state, so every page state can be rendered alone. */
export function MemoryControlsView(props: MemoryControlsViewProps) {
  const { phase, used, sources, report, busy, part = "all" } = props;
  // The switches and the rows of the Privacy tab are read on this PC: they never wait for the kernel's answer.
  if (phase === "loading" && part !== "privacy") {
    return (
      <HudPanel title="Memory controls">
        <LoadingState label="Loading memory controls…" />
      </HudPanel>
    );
  }
  if (phase === "error" && part !== "privacy") {
    return (
      <HudPanel title="Memory controls">
        <ErrorState
          title="Memory controls could not be loaded"
          error={props.error}
          onRetry={props.onRetry}
        />
      </HudPanel>
    );
  }
  const offline = phase === "offline" || phase === "error";
  const files = props.mirror?.files ?? {};
  return (
    <div className="space-y-4">
      {offline ? (
        <HudPanel title="Offline">
          <p className="text-xs text-muted-foreground" role="status">
            The kernel did not answer. The switches below still work; the mirror files, imports and
            the full verification need it.
          </p>
          <Button size="sm" variant="outline" className="mt-2" onClick={props.onRetry}>
            Retry
          </Button>
        </HudPanel>
      ) : null}

      {part === "files" ? null : (
        <div className={part === "privacy" ? "grid items-start gap-4 xl:grid-cols-2" : "space-y-4"}>
          <HudPanel title="Memory used in the last answer" hint={`${used.ids.length} item(s)`}>
            {used.used.length ? (
              <ul className="space-y-1">
                {used.used.map((row) => (
                  <li
                    key={row.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <span className="min-w-0 truncate text-foreground">
                      {row.title}{" "}
                      <span className="font-mono text-muted-foreground">[{row.id}]</span>
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => props.onForgetId(row.id)}
                    >
                      Forget this
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                title="Nothing was drawn from memory"
                hint="Ask something and the rows the answer used are listed here with their ids."
              />
            )}
            {used.withheld.length ? (
              <p className="mt-2 text-note text-muted-foreground">
                {used.withheld.length} item(s) were held back by the checks.
              </p>
            ) : null}
          </HudPanel>

          <HudPanel title="Off the record">
            <ToggleRow
              label="Off the record"
              hint="While on, nothing said is remembered anywhere: no memory row, episode, vector or mirror line."
              on={props.offRecord}
              onToggle={props.onOffRecord}
            />
            <ToggleRow
              label="Pause remembering chats"
              hint="Pause stops new chat memory. It changes no stored row. Reset below is a different thing."
              on={props.paused}
              onToggle={props.onPause}
            />
          </HudPanel>

          <HudPanel title="Forget everywhere">
            <p className="text-xs text-muted-foreground">
              Pick a row above or a source below. FRIDAY removes it from every store, then reads
              each store back and shows the count it still finds.
            </p>
            {busy === "forget" ? <LoadingState label="Forgetting and checking…" rows={1} /> : null}
            {report ? <ForgetTable report={report} /> : null}
          </HudPanel>

          <HudPanel title="By source" hint={`${sources.length} source(s)`}>
            {sources.length ? (
              <ul className="space-y-1">
                {sources.map((group) => (
                  <li
                    key={group.key}
                    className="flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <span className="text-foreground">
                      {group.label} <span className="text-muted-foreground">({group.count})</span>
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      aria-label={`Delete everything from ${group.label}`}
                      onClick={() => props.onForgetSource(group.key)}
                    >
                      <Trash2 className="size-4" /> Delete
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                title="No memory yet"
                hint="Rows appear here, grouped by where they came from."
              />
            )}
          </HudPanel>
        </div>
      )}

      {part === "privacy" ? null : (
        <HudPanel
          title="Mirror files and imports"
          hint={props.mirror?.rebuiltAt ? "mirror written" : "mirror not written yet"}
        >
          <ToggleRow
            label="Keep the Markdown mirror"
            hint="OWNER.md, MEMORY.md and daily notes in the memory folder. Sensitive rows are never written."
            on={props.mirrorOn}
            onToggle={props.onMirror}
          />
          <div className="flex flex-wrap gap-2 py-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null || offline}
              onClick={props.onRebuild}
            >
              <FolderSync className="size-4" /> Rebuild mirror
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null || offline}
              onClick={props.onExport}
            >
              <Download className="size-4" /> Export Markdown
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null || offline}
              onClick={props.onScan}
            >
              Check imports folder
            </Button>
          </div>
          <p className="text-note text-muted-foreground">
            {Object.entries(files)
              .map(([name, info]) => `${name}: ${info ? `${info.chars} chars` : "not written"}`)
              .join(" · ") || "No mirror files yet."}
          </p>
          {props.edits.length ? (
            <div className="mt-2 space-y-1">
              <p className="text-xs text-foreground">Hand edits waiting for your decision</p>
              {props.edits.map((edit) => (
                <div
                  key={edit.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="min-w-0 truncate text-muted-foreground">
                    {edit.file} · {edit.kind}: {edit.kind === "remove" ? edit.before : edit.text}
                  </span>
                  <span className="flex gap-1">
                    <Button size="sm" onClick={() => props.onEdit(edit, true)}>
                      Apply
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => props.onEdit(edit, false)}>
                      Discard
                    </Button>
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          {props.imports.filter((entry) => entry.status === "pending").length ? (
            <div className="mt-2 space-y-1">
              <p className="text-xs text-foreground">Files dropped into imports, not merged yet</p>
              {props.imports
                .filter((entry) => entry.status === "pending")
                .map((entry) => (
                  <div
                    key={entry.id}
                    className="space-y-1 rounded-ctl border border-border/60 p-2 text-xs"
                  >
                    <p className="text-foreground">
                      {entry.name}{" "}
                      <span className="text-muted-foreground">
                        ({entry.chars} chars, quoted data)
                      </span>
                    </p>
                    <p className="line-clamp-3 break-words text-muted-foreground">
                      {entry.preview}
                    </p>
                    <span className="flex gap-1">
                      <Button size="sm" onClick={() => props.onImport(entry, true)}>
                        Approve and store
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => props.onImport(entry, false)}
                      >
                        Reject
                      </Button>
                    </span>
                  </div>
                ))}
            </div>
          ) : null}
        </HudPanel>
      )}

      {part === "files" ? null : (
        <HudPanel title="Reset (separate from Pause)">
          <p className="text-xs text-muted-foreground">
            Reset removes all memory. A snapshot is taken first, and you confirm a second time.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {props.reset ? (
              <>
                <span className="self-center text-xs text-foreground" role="status">
                  Snapshot of {props.reset.rows} item(s) saved. Confirm to remove them.
                </span>
                <Button size="sm" variant="destructive" onClick={props.onConfirmReset}>
                  Confirm reset
                </Button>
                <Button size="sm" variant="outline" onClick={props.onCancelReset}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={props.onRequestReset}
              >
                <RotateCcw className="size-4" /> Reset memory…
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={props.onRestoreReset}>
              Restore last reset snapshot
            </Button>
          </div>
        </HudPanel>
      )}
    </div>
  );
}

type Loaded = { status: MirrorStatus | null; edits: MirrorEdit[]; imports: MirrorImport[] };

async function fetchAll(scan: boolean): Promise<Loaded> {
  const [status, edits, imports] = await Promise.all([
    mirrorStatus(),
    mirrorEdits(),
    importReview({ scan }),
  ]);
  return { status, edits: edits ?? [], imports: imports ?? [] };
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** On the Memory page (Privacy, and Backup & files) and, as a whole, in Memory settings. */
export function MemoryControls({ part = "all" }: { part?: MemoryControlsPart }) {
  const state = useMemory();
  const prefs = usePreferences();
  const [phase, setPhase] = useState<MemoryControlsViewProps["phase"]>("loading");
  const [error, setError] = useState<string | undefined>();
  const [mirror, setMirror] = useState<MirrorStatus | null>(null);
  const [edits, setEdits] = useState<MirrorEdit[]>([]);
  const [imports, setImports] = useState<MirrorImport[]>([]);
  const [report, setReport] = useState<ForgetReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reset, setReset] = useState<ResetOffer | null>(null);

  const apply = useCallback((answer: Loaded) => {
    setMirror(answer.status);
    setEdits(answer.edits);
    setImports(answer.imports);
    setError(undefined);
    setPhase(answer.status ? "ready" : "offline");
  }, []);
  const fail = useCallback((failure: unknown) => {
    setError(messageOf(failure));
    setPhase("error");
  }, []);
  const load = useCallback((scan = false) => fetchAll(scan).then(apply, fail), [apply, fail]);

  useEffect(() => {
    let live = true;
    void fetchAll(false).then(
      (answer) => live && apply(answer),
      (failure) => live && fail(failure),
    );
    return () => {
      live = false;
    };
  }, [apply, fail]);

  const used = whatDidYouUse();
  const sources = useMemo(() => sourceGroups(state.items), [state.items]);

  const run = async (name: string, work: () => Promise<void>) => {
    setBusy(name);
    try {
      await work();
    } catch (failure) {
      toast.error(`${name} failed: ${messageOf(failure)}`, {
        action: { label: "Retry", onClick: () => void run(name, work) },
      });
    } finally {
      setBusy(null);
    }
  };

  const forget = (target: Parameters<typeof forgetVerified>[0], label: string) =>
    run("forget", async () => {
      const yes = await askConfirm({
        title: `Forget ${label} everywhere?`,
        lines: ["It leaves every store, the index and the saved copies. This cannot be undone."],
        confirmLabel: "Forget",
        destructive: true,
      });
      if (!yes) return;
      const out = await forgetVerified(target);
      setReport(out);
      toast[out.ok ? "success" : "error"](
        out.ok ? "Forgotten and verified in every store" : "Forgotten, but a copy is still listed",
      );
      await load();
    });

  return (
    <MemoryControlsView
      part={part}
      phase={phase}
      {...(error ? { error } : {})}
      paused={prefs.toggles["rememberChats"] === false}
      offRecord={prefs.toggles["memIncognito"] === true}
      mirrorOn={prefs.toggles["memMirror"] !== false}
      used={used}
      sources={sources}
      report={report}
      busy={busy}
      mirror={mirror}
      edits={edits}
      imports={imports}
      reset={reset}
      onRetry={() => {
        setPhase("loading");
        void load();
      }}
      onPause={() => pauseMemory(prefs.toggles["rememberChats"] !== false)}
      onOffRecord={() => setOffRecord(prefs.toggles["memIncognito"] !== true)}
      onMirror={() => preferences.setToggle("memMirror", prefs.toggles["memMirror"] === false)}
      onForgetId={(id) => void forget({ id }, "this item")}
      onForgetSource={(key) =>
        void forget(
          { source: key },
          `everything from ${sources.find((group) => group.key === key)?.label ?? key}`,
        )
      }
      onRebuild={() =>
        void run("rebuild", async () => {
          const status = await syncMirror();
          toast[status ? "success" : "error"](
            status ? "Mirror rebuilt from memory" : "The kernel did not answer",
          );
          await load();
        })
      }
      onExport={() =>
        void run("export", async () => {
          const text = await exportMarkdown();
          if (text === null) {
            toast.error("The kernel did not answer");
            return;
          }
          const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
          const link = document.createElement("a");
          link.href = url;
          link.download = `friday-memory-${new Date().toISOString().slice(0, 10)}.md`;
          link.click();
          URL.revokeObjectURL(url);
          toast.success("Memory exported as Markdown (sensitive rows are left out)");
        })
      }
      onScan={() =>
        void run("scan", async () => {
          const answer = await fetchAll(true);
          apply(answer);
          const waiting = answer.imports.filter((entry) => entry.status === "pending").length;
          if (!answer.status) toast.error("The kernel did not answer");
          else
            toast[waiting ? "success" : "info"](
              waiting
                ? `${waiting} file(s) wait for your decision`
                : "No new file in the imports folder",
            );
        })
      }
      onEdit={(edit, approve) =>
        void run("edit", async () => {
          if (await decideEdit(edit, approve))
            toast.success(approve ? "The edit is applied to memory" : "The edit is discarded");
          else toast.error("The kernel did not take that decision. The edit still waits.");
          await load();
        })
      }
      onImport={(entry, approve) =>
        void run("import", async () => {
          const stored = await decideImport(entry, approve);
          toast.success(
            approve ? `${stored} line(s) stored from ${entry.name}` : `${entry.name} is rejected`,
          );
          await load();
        })
      }
      onRequestReset={() => setReset(requestReset())}
      onConfirmReset={() => {
        const out = reset ? confirmReset(reset.token) : { ok: false, reason: "no reset requested" };
        setReset(null);
        if (out.ok) toast.success("Memory reset. The snapshot is kept so it can be restored.");
        else toast.error(out.reason ?? "Reset did not run");
      }}
      onCancelReset={() => {
        cancelReset();
        setReset(null);
      }}
      onRestoreReset={() => {
        const restored = restoreReset();
        toast[restored ? "success" : "info"](
          restored ? `${restored} item(s) restored` : "No reset snapshot to restore",
        );
      }}
    />
  );
}
