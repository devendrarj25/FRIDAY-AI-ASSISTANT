/**
 * One file editor for every page that edits files (Sandbox, an import in the Hub, the source checkout): it keeps what
 * was typed per file, says when the file changed on disk meanwhile, and never writes before Save.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import { deferEffect } from "@/lib/friday/defer-effect";
import { fileDrafts } from "@/lib/friday/file-drafts";

export type FileIo = {
  read: (path: string) => Promise<{ ok: boolean; error?: string; content?: string }>;
  write: (path: string, text: string) => Promise<{ ok: boolean; error?: string }>;
  /** Asked before a file that matters more than a copy is written. */
  confirm?: (path: string) => Promise<boolean>;
};

type OpenFile = {
  path: string;
  /** What the file holds on disk, as last read or saved. */
  disk: string;
  /** What the typing began from. */
  base: string;
  text: string;
};

/** The file last open in each project or package, so another tab and back does not close it. */
const lastOpen = new Map<string, string>();

const wordsOf = (failure: unknown) =>
  failure instanceof Error && failure.message ? failure.message : "It did not work.";

export function useFileEditor(space: string, io: FileIo, onSaved?: (path: string) => void) {
  const [file, setFile] = useState<OpenFile | null>(null);
  const [error, setError] = useState<{ path: string; reason: string } | null>(null);
  const [busy, setBusy] = useState<"" | "open" | "save">("");
  useSyncExternalStore(fileDrafts.subscribe, fileDrafts.version, fileDrafts.version);
  const latest = useRef({ io, onSaved, file });
  useEffect(() => {
    latest.current = { io, onSaved, file };
  });
  // Another project or package: its own files, its own drafts. What was typed in the one before stays kept.
  const [shown, setShown] = useState(space);
  if (shown !== space) {
    setShown(space);
    setFile(null);
    setError(null);
  }
  const turn = useRef(0);

  const open = useCallback(
    async (path: string, again = false) => {
      const mine = (turn.current += 1);
      setBusy("open");
      let answer: Awaited<ReturnType<FileIo["read"]>>;
      try {
        answer = await latest.current.io.read(path);
      } catch (failure) {
        answer = { ok: false, error: wordsOf(failure) };
      }
      // A later press won: its file is the one on screen.
      if (mine !== turn.current) return;
      setBusy("");
      if (!answer.ok) {
        lastOpen.delete(space);
        // Opened by itself again and gone meanwhile: nothing the owner asked for failed.
        if (again) return;
        setError({ path, reason: answer.error || "The file could not be read." });
        return;
      }
      const disk = answer.content ?? "";
      const draft = fileDrafts.get(space, path);
      lastOpen.set(space, path);
      setError(null);
      setFile({ path, disk, base: draft?.base ?? disk, text: draft?.text ?? disk });
    },
    [space],
  );
  useEffect(() => {
    // What was still being read belongs to the project before.
    turn.current += 1;
    const path = lastOpen.get(space);
    if (path) return deferEffect(() => void open(path, true));
    return undefined;
  }, [space, open]);

  const edit = (text: string) => {
    if (!file) return;
    setFile({ ...file, text });
    fileDrafts.set(space, file.path, { text, base: file.base });
  };

  const save = async (): Promise<boolean> => {
    if (!file || busy === "save") return false;
    if (file.disk !== file.base) {
      const yes = await askConfirm({
        title: `Replace ${file.path}?`,
        lines: ["The file changed on disk after you began to type. Saving puts your text over it."],
        confirmLabel: "Replace it",
        destructive: true,
      });
      if (!yes) return false;
    }
    if (io.confirm && !(await io.confirm(file.path))) return false;
    const { path, text } = file;
    setBusy("save");
    let answer: Awaited<ReturnType<FileIo["write"]>>;
    try {
      answer = await latest.current.io.write(path, text);
    } catch (failure) {
      answer = { ok: false, error: wordsOf(failure) };
    }
    setBusy("");
    if (!answer.ok) {
      toast.error(`${path} was not saved`, { description: answer.error || "It did not work." });
      return false;
    }
    // Whatever was typed while the save ran is a new draft on top of the saved text.
    const typed = fileDrafts.get(space, path)?.text ?? text;
    fileDrafts.set(space, path, { text: typed, base: text });
    setFile((now) => (now?.path === path ? { ...now, disk: text, base: text } : now));
    toast.success(`Saved ${path}`);
    latest.current.onSaved?.(path);
    return true;
  };

  return {
    file,
    error,
    busy,
    dirty: Boolean(file && file.text !== file.base),
    /** The file on disk is not the one the typing began from. */
    stale: Boolean(file && file.disk !== file.base),
    unsaved: fileDrafts.paths(space),
    open: (path: string) => open(path),
    edit,
    save,
    /** Gives the typed text up for what the file holds. */
    async discard() {
      if (!file) return;
      const yes = await askConfirm({
        title: `Give up your changes to ${file.path}?`,
        lines: ["The text you typed is lost. The file stays as it is on disk."],
        confirmLabel: "Give them up",
        destructive: true,
      });
      if (!yes) return;
      fileDrafts.drop(space, file.path);
      setFile({ ...file, base: file.disk, text: file.disk });
    },
    /** The file is gone (deleted, or its project is): nothing of it stays. */
    forget(path: string) {
      fileDrafts.drop(space, path);
      if (lastOpen.get(space) === path) lastOpen.delete(space);
      if (file?.path === path) setFile(null);
    },
    /** Reads the open file again after something else wrote it. */
    async reload() {
      const now = latest.current.file;
      if (now) await open(now.path);
    },
  };
}

export type FileEditor = ReturnType<typeof useFileEditor>;
