/** Everything the Sandbox page knows and does: the projects, the open one, its runs, the engines and the programs. */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { askConfirm, askText } from "@/lib/friday/ask-owner";
import { deferEffect } from "@/lib/friday/defer-effect";
import { devQueueChangeSet } from "@/lib/friday/dev-workflow";
import { fileDrafts } from "@/lib/friday/file-drafts";
import {
  publishSandboxSession,
  registerSandboxAsk,
  registerSandboxRunner,
} from "@/lib/friday/sandbox-awareness";
import { summarizeSandboxOutput } from "@/lib/friday/sandbox-command";
import {
  applyApproved,
  cancelRun,
  createProject,
  deleteFile,
  detectRuntime,
  diffToSource,
  execCommand,
  importFolder,
  installEngine,
  installRuntime,
  launchEngineSession,
  listEngines,
  listFiles,
  loadSummary,
  onApplyProgress,
  onOutput,
  onRuntimeEvent,
  planChecks,
  readLog,
  removeProject,
  reveal,
  rollbackApply,
  sandboxAvailable,
  setProjectEngine,
  startEngineService,
  writeFile,
  type SandboxApply,
  type SandboxChange,
  type SandboxEngineReport,
  type SandboxFile,
  type SandboxProject,
  type SandboxRunResult,
  type SandboxRuntime,
  type SandboxSummary,
} from "@/lib/friday/sandbox-lab";
import { brain } from "@/lib/friday/brain-engine";
import { formatSandboxExtra } from "@/lib/friday/sandbox-awareness";

/** The last finished command of a project, as the lab reported it. */
export type RunEnd = {
  command: string;
  ok: boolean;
  code: number | null;
  ms: number;
  isolated?: boolean;
  stopped?: boolean;
};
export type CheckRow = {
  id: string;
  label: string;
  state: "waiting" | "running" | "ok" | "failed" | "stopped";
};

const OUTPUT_LIMIT = 120_000;
const why = (failure: unknown, or: string) =>
  failure instanceof Error && failure.message ? failure.message : or;
/** The unsaved text of a project's files stands under this name. */
export const draftsOf = (projectId: string) => `sandbox:${projectId}`;

export function useSandbox(
  wanted: string | undefined,
  open: (projectId: string | undefined) => void,
) {
  const desktop = sandboxAvailable();
  const [summary, setSummary] = useState<SandboxSummary | null>(null);
  const [error, setError] = useState("");
  const [runtime, setRuntime] = useState<SandboxRuntime | null>(null);
  const [engines, setEngines] = useState<SandboxEngineReport | null>(null);
  const [work, setWork] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<{ id: string; text: string } | null>(null);
  const [files, setFiles] = useState<SandboxFile[]>([]);
  const [filesError, setFilesError] = useState("");
  const [log, setLog] = useState("");
  const [outputs, setOutputs] = useState<Readonly<Record<string, string>>>({});
  const [running, setRunning] = useState<Readonly<Record<string, string>>>({});
  const [ends, setEnds] = useState<Readonly<Record<string, RunEnd>>>({});
  const [checks, setChecks] = useState<CheckRow[]>([]);
  const [command, setCommand] = useState("npm test");
  const [changes, setChanges] = useState<SandboxChange[] | null>(null);
  const [approved, setApproved] = useState<ReadonlySet<string>>(new Set());
  const [applyStep, setApplyStep] = useState("");
  /** A press of Stop ends the whole row of checks, not only the one that runs. */
  const stopChecks = useRef(false);
  /** Runs started here: their command line is written at the press, before the engine is up. */
  const own = useRef(new Set<string>());
  /** Runs the owner stopped: they did not fail. */
  const stopped = useRef(new Set<string>());

  const projects = summary?.projects ?? [];
  const project: SandboxProject | null =
    projects.find((row) => row.id === wanted) ?? projects[0] ?? null;
  const activeId = project?.id ?? null;
  const runId = activeId ? (running[activeId] ?? null) : null;
  const output = activeId ? (outputs[activeId] ?? "") : "";
  const end = activeId ? (ends[activeId] ?? null) : null;

  const busy = (key: string) => work.has(key);
  const act = useCallback(async (key: string, job: () => Promise<void>) => {
    setWork((now) => new Set(now).add(key));
    try {
      await job();
    } catch (failure) {
      toast.error(why(failure, "It did not work."));
    } finally {
      setWork((now) => {
        const next = new Set(now);
        next.delete(key);
        return next;
      });
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await loadSummary();
      setSummary(next);
      setError(next.ok ? "" : next.error || "The sandbox folder could not be read.");
      return next.ok;
    } catch (failure) {
      setError(why(failure, "The sandbox folder could not be read."));
      return false;
    }
  }, []);
  const readRuntime = useCallback(async () => setRuntime(await detectRuntime()), []);
  const readEngines = useCallback(async () => setEngines(await listEngines()), []);
  const readFiles = useCallback(async (id: string) => {
    const result = await listFiles(id);
    setFiles(result.files ?? []);
    setFilesError(result.ok ? "" : result.error || "The files could not be read.");
  }, []);

  useEffect(() => {
    if (!desktop) return;
    return deferEffect(() => {
      void refresh();
      // Neither is needed to work in a project: its tab says when it could not be read.
      readRuntime().catch(() => setRuntime({ ok: false, tools: [] }));
      readEngines().catch(() => setEngines({ ok: false, engines: [], usable: [] }));
    });
  }, [desktop, refresh, readRuntime, readEngines]);

  useEffect(
    () =>
      onRuntimeEvent((event) =>
        setProgress({ id: event.id, text: `${event.phase}: ${event.line ?? ""}`.trim() }),
      ),
    [],
  );
  useEffect(() => onApplyProgress((event) => setApplyStep(event.step)), []);

  // Every project keeps its own output: a run goes on, and stays readable, while another project is open.
  useEffect(
    () =>
      onOutput((event) => {
        const id = event.projectId;
        const add = (text: string) =>
          setOutputs((all) => ({ ...all, [id]: ((all[id] ?? "") + text).slice(-OUTPUT_LIMIT) }));
        if (event.phase === "start") {
          setRunning((all) => ({ ...all, [id]: event.runId }));
          if (!own.current.has(event.runId)) add(`$ ${event.command ?? ""}\n`);
        } else if (event.phase === "output") {
          // A run that began before this page opened is known from its next line, so Stop works on it.
          setRunning((all) => (all[id] ? all : { ...all, [id]: event.runId }));
          add(event.line ?? "");
        } else {
          add(`\n[exit ${event.code ?? "?"} · ${event.ms ?? 0}ms]\n`);
          setRunning(({ [id]: _done, ...rest }) => rest);
        }
      }),
    [],
  );

  const [seen, setSeen] = useState(activeId);
  if (seen !== activeId) {
    setSeen(activeId);
    setChanges(null);
    setApproved(new Set());
    setChecks([]);
    setFiles([]);
    setFilesError("");
    setLog("");
  }
  useEffect(() => {
    if (!activeId) return;
    return deferEffect(() => {
      readFiles(activeId).catch((failure) =>
        setFilesError(why(failure, "The files could not be read.")),
      );
      readLog(activeId)
        .then(setLog)
        .catch(() => undefined);
    });
  }, [activeId, readFiles]);

  /** Runs one command in a project and keeps how it ended. The page and FRIDAY's own runs both go through here. */
  const exec = useCallback(
    async (id: string, line: string): Promise<SandboxRunResult> => {
      const key = `run-${Date.now().toString(36)}`;
      own.current.add(key);
      setRunning((all) => ({ ...all, [id]: key }));
      setOutputs((all) => ({ ...all, [id]: `${all[id] ?? ""}$ ${line}\n` }));
      let result: SandboxRunResult;
      try {
        result = await execCommand({ id, command: line, runId: key });
      } catch (failure) {
        result = { ok: false, error: why(failure, "The command could not be started.") };
      }
      setRunning(({ [id]: _done, ...rest }) => rest);
      if (!result.ok && result.error)
        setOutputs((all) => ({
          ...all,
          [id]: `${all[id] ?? ""}\n${result.error}\n`.slice(-OUTPUT_LIMIT),
        }));
      const finished: RunEnd = {
        command: line,
        ok: result.ok,
        code: result.code ?? null,
        ms: result.ms ?? 0,
        ...(result.isolated !== undefined ? { isolated: result.isolated } : {}),
        ...(stopped.current.has(key) ? { stopped: true } : {}),
      };
      setEnds((all) => ({ ...all, [id]: finished }));
      publishSandboxSession({ lastExitOk: result.ok, lastExitCode: result.code ?? null });
      readLog(id)
        .then(setLog)
        .catch(() => undefined);
      readFiles(id).catch(() => undefined);
      void refresh();
      return result;
    },
    [readFiles, refresh],
  );

  const execRef = useRef(exec);
  useEffect(() => {
    execRef.current = exec;
  }, [exec]);
  useEffect(() => {
    registerSandboxAsk((prompt) => {
      const result = brain.send(prompt, { extra: formatSandboxExtra(), promptOrigin: "typed" });
      if (!result.accepted) toast.error(result.message || "FRIDAY is busy.");
    });
    registerSandboxRunner(async (line, options) => {
      const id = options.projectId || activeId;
      if (!id) return { ok: false, error: "Open a sandbox project first." };
      return execRef.current(id, line);
    });
    return () => {
      registerSandboxAsk(null);
      registerSandboxRunner(null);
    };
  }, [activeId]);

  const engineName = engines?.selected?.id ?? null;
  useEffect(() => {
    publishSandboxSession({
      projectId: project?.id ?? null,
      projectName: project?.name ?? null,
      engine: project?.engine ?? engineName,
      template: project?.template ?? null,
      dir: project?.dir ?? null,
      running: Boolean(runId),
      lastCommand: end?.command ?? null,
      desktop,
      output,
      lastErrors: summarizeSandboxOutput(output),
    });
  }, [project, engineName, runId, end, desktop, output]);

  const run = async (line?: string) => {
    if (!activeId) {
      toast.error("Open a sandbox project first.");
      return;
    }
    const cmd = (line ?? command).trim();
    if (!cmd) {
      toast.error("Type a command first.");
      return;
    }
    if (line) setCommand(line);
    setChecks([]);
    setOutputs((all) => ({ ...all, [activeId]: "" }));
    await exec(activeId, cmd);
  };

  return {
    desktop,
    summary,
    projects,
    project,
    error,
    runtime,
    engines,
    progress,
    busy,
    files,
    filesError,
    log,
    output,
    runId,
    running,
    end,
    checks,
    command,
    setCommand,
    changes,
    approved,
    applyStep,
    refresh,
    /** The Refresh button: everything on the page is read again. */
    reload: () =>
      act("reload", async () => {
        const [read] = await Promise.all([refresh(), readRuntime(), readEngines()]);
        if (activeId) {
          await readFiles(activeId);
          setLog(await readLog(activeId));
        }
        if (read) toast.success("Projects, engines and runtimes read again.");
      }),
    detectRuntimes: () =>
      act("runtimes", async () => {
        await readRuntime();
        toast.success("Runtimes read again.");
      }),
    detectEngines: () =>
      act("engines", async () => {
        await readEngines();
        toast.success("Isolation engines read again.");
      }),
    readFiles: () => (activeId ? act("files", () => readFiles(activeId)) : Promise.resolve()),
    reloadLog: () =>
      activeId ? act("log", async () => setLog(await readLog(activeId))) : Promise.resolve(),
    clearOutput: () => activeId && setOutputs((all) => ({ ...all, [activeId]: "" })),

    create: (name: string, template: string) =>
      new Promise<boolean>((done) => {
        void act("create", async () => {
          const result = await createProject(name.trim(), template);
          if (!result.ok || !result.project) {
            toast.error(result.error ?? "Could not create the project.");
            done(false);
            return;
          }
          await refresh();
          open(result.project.id);
          toast.success(`${result.project.name} is ready.`);
          done(true);
        }).finally(() => done(false));
      }),
    remove: async (row: SandboxProject) => {
      const yes = await askConfirm({
        title: `Delete the sandbox project "${row.name}"?`,
        lines: ["Its folder and every file in it are deleted from this PC.", row.dir],
        confirmLabel: "Delete",
        destructive: true,
      });
      if (!yes) return;
      await act(`remove:${row.id}`, async () => {
        const result = await removeProject(row.id);
        if (!result.ok) toast.error(result.error ?? "It could not be deleted.");
        else {
          fileDrafts.clear(draftsOf(row.id));
          if (row.id === activeId) open(undefined);
          if (result.left)
            toast.warning(`${row.name} is off the list, but some files stayed`, {
              description: `A program still uses them: ${row.dir}`,
            });
          else toast.success(`${row.name} was deleted.`);
        }
        await refresh();
      });
    },
    reveal: async (target: string) => {
      const answer = await reveal(target).catch(() => null);
      if (!answer?.ok) toast.error("The folder could not be opened.", { description: target });
    },

    newFile: async (): Promise<string | null> => {
      if (!activeId) return null;
      const taken = new Set(files.map((file) => file.path));
      const name = await askText({
        title: "New file",
        label: "Path inside the project",
        value: "src/new-file.ts",
        confirmLabel: "Create",
        check: (value) => {
          const path = value.trim().replace(/\\/g, "/");
          if (taken.has(path)) return "This file is already there.";
          if (/^\/|^[a-z]:|(^|\/)\.\.(\/|$)/i.test(path)) return "Use a path inside the project.";
          return path.endsWith("/") ? "Add a file name." : "";
        },
      });
      if (name === null) return null;
      const path = name.trim().replace(/\\/g, "/");
      const result = await writeFile(activeId, path, "");
      if (!result.ok) {
        toast.error(result.error ?? "Could not create the file.");
        return null;
      }
      await readFiles(activeId);
      return path;
    },
    deleteFile: async (path: string): Promise<boolean> => {
      if (!activeId) return false;
      const yes = await askConfirm({
        title: `Delete ${path}?`,
        lines: ["It is deleted from the sandbox project only."],
        confirmLabel: "Delete",
        destructive: true,
      });
      if (!yes) return false;
      const result = await deleteFile(activeId, path);
      if (!result.ok) toast.error(result.error ?? "It could not be deleted.");
      else toast.success(`${path} was deleted.`);
      await readFiles(activeId);
      return result.ok;
    },
    importFolder: () =>
      activeId
        ? act("import", async () => {
            const result = await importFolder(activeId);
            if (result.ok) {
              toast.success(`Imported ${result.files ?? 0} file(s).`);
              await readFiles(activeId);
            } else if (!result.cancelled) toast.error(result.error ?? "Import failed.");
          })
        : Promise.resolve(),

    run,
    stop: async () => {
      if (!activeId || !runId) return;
      stopChecks.current = true;
      stopped.current.add(runId);
      const result = await cancelRun(runId);
      if (result.ok) {
        toast.success("Stopped.");
        return;
      }
      // The lab has no such run any more: the page follows it.
      setRunning(({ [activeId]: _done, ...rest }) => rest);
      toast.info(result.error ?? "It could not be stopped.");
    },
    runChecks: async () => {
      if (!activeId) return;
      const planned = await planChecks(activeId);
      if (!planned.ok) {
        toast.error(planned.error ?? "Could not plan checks.");
        return;
      }
      if (!planned.checks.length) {
        toast.error("There is nothing to check in this project yet.", {
          description: "Checks come from its files: package.json, tests, go.mod and the like.",
        });
        return;
      }
      stopChecks.current = false;
      setOutputs((all) => ({ ...all, [activeId]: "" }));
      let rows: CheckRow[] = planned.checks.map(({ id, label }) => ({
        id,
        label,
        state: "waiting",
      }));
      const mark = (id: string, state: CheckRow["state"]) => {
        rows = rows.map((row) => (row.id === id ? { ...row, state } : row));
        setChecks(rows);
      };
      setChecks(rows);
      for (const check of planned.checks) {
        if (stopChecks.current) {
          mark(check.id, "stopped");
          continue;
        }
        mark(check.id, "running");
        const result = await exec(activeId, check.command);
        mark(check.id, stopChecks.current ? "stopped" : result.ok ? "ok" : "failed");
      }
      const failed = rows.filter((row) => row.state === "failed").length;
      if (stopChecks.current) toast.info("The checks were stopped.");
      else if (failed) toast.error(`${failed} of ${rows.length} checks failed.`);
      else
        toast.success(
          rows.length === 1 ? `${rows[0]!.label} passed.` : `All ${rows.length} checks passed.`,
        );
    },

    compare: () =>
      activeId
        ? act("diff", async () => {
            const result = await diffToSource(activeId);
            if (!result.ok) {
              toast.error(result.error ?? "Could not compare with the FRIDAY source.");
              return;
            }
            const found = result.changes ?? [];
            setChanges(found);
            setApproved(new Set());
            if (!found.length) toast.success("No differences from FRIDAY's source.");
          })
        : Promise.resolve(),
    approve: (paths: readonly string[], on: boolean) =>
      setApproved((now) => {
        const next = new Set(now);
        for (const path of paths) {
          if (on) next.add(path);
          else next.delete(path);
        }
        return next;
      }),
    apply: async () => {
      if (!activeId || !changes) return;
      const chosen = [...approved];
      const yes = await askConfirm({
        title: `Apply ${chosen.length} file(s) to FRIDAY's own source?`,
        lines: [
          "The files are backed up first. Then FRIDAY's typecheck, lint and tests run, which takes minutes.",
          "When a check fails, every file is put back by itself.",
        ],
        confirmLabel: "Apply",
      });
      if (!yes) return;
      await act("apply", async () => {
        setApplyStep("Applying approved changes");
        try {
          const reviewed = Object.fromEntries(changes.map((c) => [c.path, c.sourceHash]));
          const result = await applyApproved(activeId, chosen, `sandbox ${activeId}`, reviewed);
          if (result.ok) {
            toast.success("Applied and verified: every check passed.");
            setChanges(null);
            setApproved(new Set());
          } else {
            const regression = "regression" in result ? result.regression : undefined;
            const failed = (regression?.checks ?? [])
              .filter((check) => !check.ok)
              .map((check) => check.label);
            toast.error(
              "rolledBack" in result && result.rolledBack
                ? "A check failed, so the changes were rolled back."
                : (result.error ?? "Apply failed."),
              failed.length ? { description: `Failed: ${failed.join(", ")}` } : {},
            );
          }
        } finally {
          setApplyStep("");
        }
        await refresh();
      });
    },
    rollback: async (row: SandboxApply) => {
      const yes = await askConfirm({
        title: "Put the old files back?",
        lines: [
          `${row.files?.length ?? 0} file(s) of FRIDAY's source go back to what they were before this upgrade.`,
          "Later changes to the same files are lost.",
        ],
        confirmLabel: "Roll back",
        destructive: true,
      });
      if (!yes) return;
      await act(`rollback:${row.applyId}`, async () => {
        const result = await rollbackApply(row.applyId);
        if (result.ok) toast.success(`Rolled back ${result.restored?.length ?? 0} file(s).`);
        else toast.error(result.error ?? "Rollback failed.");
        await refresh();
      });
    },
    /** An applied upgrade becomes a change set of the Hub, where it gets a branch and a pull request. */
    toHub: (row: SandboxApply) =>
      new Promise<boolean>((done) => {
        void act(`hub:${row.applyId}`, async () => {
          const name = projects.find((p) => p.id === row.projectId)?.name ?? row.projectId;
          const result = await devQueueChangeSet({
            title: `Sandbox upgrade: ${name}`,
            summary: `Applied to FRIDAY's source from the sandbox project "${name}" (${row.applyId}); her checks passed.`,
            origin: "sandbox",
            kind: "upgrade",
            files: row.files,
            tested: true,
          });
          if (!result.ok) toast.error(result.error ?? "It could not be handed over.");
          done(result.ok);
        }).finally(() => done(false));
      }),

    installRuntime: (id: string, label: string) =>
      act(`runtime:${id}`, async () => {
        const result = await installRuntime(id);
        await readRuntime();
        setProgress(null);
        if (result.ok) toast.success(`${label} is installed and verified.`);
        else toast.error(result.error ?? `${label} could not be installed.`);
      }),
    installEngine: async (id: string) => {
      const engine = engines?.engines.find((row) => row.id === id);
      const label = engine?.label ?? id;
      if (engine?.needsElevation) {
        // Never elevated silently: what happens and why is said first.
        const yes = await askConfirm({
          title: `Turn on ${label}?`,
          lines: [
            "It is a Windows feature, which only an administrator can switch on. Windows shows its own question (UAC) next.",
            "Only this one command runs as administrator. FRIDAY herself keeps running as a normal app.",
          ],
          confirmLabel: "Continue",
        });
        if (!yes) return;
        toast.info("Approve the Windows UAC prompt to let FRIDAY enable this feature.");
      }
      await act(`engine:${id}`, async () => {
        const result = await installEngine(id);
        await readEngines();
        setProgress(null);
        if (result.ok)
          toast.success(
            "restartRequired" in result && result.restartRequired
              ? `${label} is installed. Restart Windows to finish enabling it.`
              : `${label} is installed and verified.`,
          );
        else
          toast.error(
            result.error ??
              ("declined" in result && result.declined
                ? "Windows did not get your yes. Turn it on in Windows Features, or press Install and approve the question."
                : `${label} could not be installed.`),
          );
      });
    },
    // "Installed but not running" is repairable: the service is really started.
    startEngine: (id: string, label: string) =>
      act(`engine:${id}`, async () => {
        toast.info(`Starting ${label}. This can take up to a minute.`);
        const result = await startEngineService(id);
        await readEngines();
        if (result.ok)
          toast.success(("detail" in result && result.detail) || `${label} is running.`);
        else toast.error(result.error ?? `${label} could not be started.`);
      }),
    pickEngine: (id: string, label: string) =>
      act(`pick:${id}`, async () => {
        if (!activeId || !project) {
          toast.error("Open a sandbox project first.");
          return;
        }
        const result = await setProjectEngine(activeId, id);
        if (!result.ok) {
          toast.error(result.error ?? "Could not switch the isolation engine.");
          return;
        }
        toast.success(`${project.name} now runs under ${label}.`);
        await refresh();
      }),
    launchEngine: (id: string) =>
      act(`engine:${id}`, async () => {
        const result = await launchEngineSession(id, project?.dir);
        if (result.ok) toast.success(("detail" in result && result.detail) || "Session started.");
        else toast.error(result.error ?? "Could not start the session.");
      }),
  };
}

export type Sandbox = ReturnType<typeof useSandbox>;
