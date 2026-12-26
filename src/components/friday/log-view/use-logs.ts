/** The live log, the calls and the files on disk, read from the one telemetry ring and kept fresh by its own events. */
import { useCallback, useEffect, useState } from "react";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  isDesktopApp,
  onTelemetryCleared,
  onTelemetryIpc,
  onTelemetryLog,
  telemetryFiles,
  telemetrySnapshot,
  type TelemetryFileInfo,
} from "@/lib/friday/desktop";
import {
  appendIpcLines,
  appendLogLines,
  ipcEntryToLine,
  telemetryEntryToLine,
  type IpcLine,
  type LogLine,
} from "@/lib/friday/log-stream";
import { isUiVisible, visibilityStore } from "@/lib/friday/visibility-store";

export type LogsState = {
  desktop: boolean;
  /** The first read is not back yet. */
  loading: boolean;
  busy: boolean;
  /** Why the last read failed, or "". */
  error: string;
  lines: LogLine[];
  calls: IpcLine[];
  files: TelemetryFileInfo[];
  folder: string;
  /** Why the folder could not be listed, or "". */
  filesError: string;
  logFile: string | null;
  /** Reads everything again. False when it failed. */
  reload: () => Promise<boolean>;
};

const words = (failure: unknown) =>
  failure instanceof Error && failure.message ? failure.message : "FRIDAY did not answer.";

export function useLogs(): LogsState {
  const desktop = isDesktopApp();
  const [loading, setLoading] = useState(desktop);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lines, setLines] = useState<LogLine[]>([]);
  const [calls, setCalls] = useState<IpcLine[]>([]);
  const [files, setFiles] = useState<TelemetryFileInfo[]>([]);
  const [folder, setFolder] = useState("");
  const [filesError, setFilesError] = useState("");
  const [logFile, setLogFile] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!desktop) return false;
    setBusy(true);
    try {
      const snapshot = await telemetrySnapshot();
      if (!snapshot) throw new Error("The live log did not answer.");
      setLines(snapshot.logs.map((entry, index) => telemetryEntryToLine(entry, index)));
      setCalls(snapshot.ipc.map((entry, index) => ipcEntryToLine(entry, index)));
      setLogFile(snapshot.file ?? null);
      const listed = await telemetryFiles();
      setFiles(listed.files);
      setFolder(listed.dir ?? "");
      setFilesError(listed.ok ? "" : (listed.error ?? "The folder could not be read."));
      setError("");
      return true;
    } catch (failure) {
      setError(words(failure));
      return false;
    } finally {
      setBusy(false);
      setLoading(false);
    }
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    const stop = deferEffect(() => void reload());
    const offLog = onTelemetryLog((entry) =>
      setLines((rows) => appendLogLines(rows, [telemetryEntryToLine(entry)])),
    );
    const offIpc = onTelemetryIpc((entry) =>
      setCalls((rows) => appendIpcLines(rows, [ipcEntryToLine(entry)])),
    );
    const offClear = onTelemetryCleared(() => void reload());
    const onVisible = () => {
      if (isUiVisible()) void reload();
    };
    const offVisibility = visibilityStore.subscribe(onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      stop();
      offLog();
      offIpc();
      offClear();
      offVisibility();
      window.removeEventListener("focus", onVisible);
    };
  }, [desktop, reload]);

  return {
    desktop,
    loading,
    busy,
    error,
    lines,
    calls,
    files,
    folder,
    filesError,
    logFile,
    reload,
  };
}
