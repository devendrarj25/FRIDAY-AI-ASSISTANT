/**
 * Bringing tools in from this PC or a git address: a zip, a folder, a repository, or files dropped on the page. The page
 * keeps the outcome (what was added, how each sandbox test ended, what was left out and why) until it is dismissed.
 */
import { useState } from "react";
import { toast } from "sonner";
import { importToolPaths, saveToolTemplate } from "@/lib/friday/brain/tool-forge";
import { desktopApi } from "@/lib/friday/desktop";
import {
  describeVerification,
  installToolFolder,
  installToolGit,
  installToolZip,
  type CapabilityInstallResult,
} from "@/lib/friday/marketplace";

export type ImportKind = "zip" | "folder" | "git" | "drop";

/** What an import left behind, one line per tool. */
export interface ImportReport {
  tools: { id: string; ok: boolean; draft: boolean; reason: string }[];
  skipped: { file: string; reason: string }[];
}

/** The answer of any import as the page shows it; every written tool has a line, tested or not. Pure. */
export function importReport(result: CapabilityInstallResult): ImportReport {
  const drafts = new Set(result.drafts ?? []);
  const checks = new Map((result.verification ?? []).map((v) => [v.id ?? "", v]));
  const ids = [
    ...new Set([...(result.installed ?? []), ...drafts, ...[...checks.keys()].filter(Boolean)]),
  ];
  return {
    tools: ids.map((id) => {
      const check = checks.get(id);
      const draft = drafts.has(id) || check?.draft === true;
      return {
        id,
        ok: check?.ok === true && !draft,
        draft,
        reason: draft
          ? "It has no code yet. Write it in Details."
          : check
            ? describeVerification(check)
            : "Its sandbox test gave no answer, so it stays off.",
      };
    }),
    skipped: result.skipped ?? [],
  };
}

export function useToolImport({ refresh }: { refresh: () => Promise<unknown> }) {
  const [busy, setBusy] = useState<ImportKind | null>(null);
  const [gitUrl, setGitUrl] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [saving, setSaving] = useState<"js" | "python" | null>(null);

  const bring = async (kind: ImportKind, job: () => Promise<CapabilityInstallResult>) => {
    if (busy) return;
    setBusy(kind);
    try {
      const result = await job();
      // An import that wrote nothing may still say which files it left out, and why.
      const next = importReport(result);
      if (next.tools.length || next.skipped.length) setReport(next);
      if (!result.ok) {
        if (result.error !== "cancelled") toast.error(result.error || "The import failed.");
        return;
      }
      if (kind === "git") setGitUrl("");
      await refresh();
      const failed = next.tools.filter((t) => !t.ok).length;
      if (failed)
        toast.warning(
          `${next.tools.length} tool${next.tools.length === 1 ? "" : "s"} added, ${failed} not ready yet. The reasons are on this page.`,
        );
      else
        toast.success(
          next.tools.length === 1
            ? `${next.tools[0]!.id} added; its sandbox test passed.`
            : `${next.tools.length} tools added; their sandbox tests passed.`,
        );
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "The import failed.");
    } finally {
      setBusy(null);
    }
  };

  const addFrom = async (kind: "zip" | "folder" | "git") => {
    const url = gitUrl.trim();
    if (kind === "git" && !url) return;
    await bring(kind, () =>
      kind === "zip"
        ? installToolZip()
        : kind === "folder"
          ? installToolFolder()
          : installToolGit(url),
    );
  };

  const addDropped = async (files: File[]) => {
    const paths = files.map((file) => desktopApi()?.pathForFile?.(file) || "").filter(Boolean);
    if (!paths.length) {
      toast.error("The dropped files could not be read. Use Zip or Folder instead.");
      return;
    }
    await bring("drop", () => importToolPaths(paths) as Promise<CapabilityInstallResult>);
  };

  const saveSample = async (kind: "js" | "python") => {
    setSaving(kind);
    try {
      const result = await saveToolTemplate(kind);
      if (result.ok)
        toast.success(
          `Sample saved${result.path ? ` to ${result.path}` : ""}. Change it, then drop its folder here.`,
        );
      else if (!result.cancelled && result.error !== "cancelled")
        toast.error(result.error || "The sample could not be saved.");
    } finally {
      setSaving(null);
    }
  };

  return {
    busy,
    gitUrl,
    setGitUrl,
    addFrom,
    addDropped,
    report,
    clearReport: () => setReport(null),
    saving,
    saveSample,
  };
}

export type ToolImport = ReturnType<typeof useToolImport>;
