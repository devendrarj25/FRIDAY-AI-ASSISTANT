/** Packaging on this PC: what is built, from which source, the queue, and the files that were kept. */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  imports,
  type BuildIdentity,
  type BuildJob,
  type BuildRootInfo,
  type FactoryArtifact,
  type ImportItem,
} from "@/lib/friday/import-engine";
import { useAppVersion } from "@/lib/friday/version";

export type BuildKind = BuildJob["kind"];

export function useBuildDesk(
  items: readonly ImportItem[],
  builds: readonly BuildJob[],
  onStaged: () => void,
) {
  const { version: appVersion } = useAppVersion();
  // A real build needs FRIDAY's source project; an installed FRIDAY is pointed at it once.
  const [root, setRoot] = useState<BuildRootInfo | null>(null);
  const [kept, setKept] = useState<FactoryArtifact[] | null>(null);
  const [identity, setIdentity] = useState<BuildIdentity>("friday");
  const [kind, setKind] = useState<BuildKind>("exe");
  const [name, setName] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [itemId, setItemId] = useState("");
  const [folder, setFolder] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState("");

  const readKept = useCallback(async () => setKept(await imports.listKept()), []);
  const readRoot = useCallback(async () => setRoot(await imports.buildRoot()), []);
  const finished = builds.filter((job) => job.status === "done").length;
  useEffect(
    () =>
      deferEffect(() => {
        void readRoot();
        void readKept();
      }),
    [readRoot, readKept, finished],
  );

  const act = async (key: string, job: () => Promise<void>) => {
    setBusy(key);
    try {
      await job();
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "It did not work.");
    } finally {
      setBusy("");
    }
  };

  const item = items.find((row) => row.id === itemId);
  const friday = identity === "friday";
  const ready = root?.ok === true && root.ready !== false;
  /** Why Build cannot be pressed now, or "". */
  const blocked = friday
    ? root === null
      ? "Looking for FRIDAY's source project"
      : ready
        ? ""
        : root.error || "FRIDAY's source project is not ready: choose it above"
    : !folder && !item?.scanId
      ? "Choose a folder or an imported source to package"
      : !name.trim()
        ? "Give the app a name"
        : "";

  return {
    root,
    ready,
    kept,
    identity,
    setIdentity,
    kind,
    setKind,
    name: friday ? "FRIDAY" : name,
    setName,
    version: friday ? appVersion : version,
    setVersion,
    itemId,
    folder,
    warnings,
    busy,
    blocked,
    readKept: () =>
      act("kept", async () => {
        const found = await imports.listKept();
        setKept(found);
        toast.success(
          `Looked again: ${found.length} ${found.length === 1 ? "package" : "packages"} kept on this PC.`,
        );
      }),
    pickItem: (id: string) => {
      setItemId(id);
      const picked = items.find((row) => row.id === id);
      if (!picked) return;
      setName(picked.name.replace(/\.(zip|tgz|tar|tar\.gz)$/i, ""));
      setFolder("");
      setWarnings([]);
    },
    chooseRoot: () =>
      act("root", async () => {
        const picked = await imports.pickBuildRoot();
        if (picked.cancelled) return;
        if (!picked.ok) {
          toast.error("This is not a FRIDAY source project", { description: picked.error });
          return;
        }
        setRoot(picked);
        toast.success("Build source set", { description: picked.root ?? "" });
      }),
    chooseFolder: () =>
      act("folder", async () => {
        const picked = await imports.pickFactorySource();
        if (picked.cancelled) return;
        if (!picked.ok) {
          toast.error("Could not use that folder", { description: picked.error });
          return;
        }
        if (picked.friday) {
          toast.error("That is FRIDAY's own source", {
            description: "Choose “FRIDAY's own app” above for it.",
          });
          return;
        }
        setFolder(picked.root ?? "");
        setItemId("");
        if (picked.name) setName(picked.name);
        if (picked.version) setVersion(picked.version);
        setWarnings(picked.warnings ?? []);
        toast.success("Project chosen", { description: picked.root ?? "" });
      }),
    build: () => {
      const label = `${friday ? "FRIDAY" : name.trim()} v${friday ? appVersion : version.trim() || "0.0.1"} ${kind}`;
      const id = imports.build(kind, label, {
        identity,
        name: friday ? "FRIDAY" : name.trim(),
        version: friday ? appVersion : version.trim() || "0.0.1",
        ...(friday || !folder ? {} : { sourceDir: folder }),
        ...(friday || !item?.scanId ? {} : { scanId: item.scanId }),
      });
      const job = imports.getSnapshot().builds.find((row) => row.id === id);
      if (job?.status === "error")
        toast.error("The build did not start", { description: job.step });
      else toast.success(`Building ${label}`, { description: "It is listed under Build queue." });
    },
    cancel: (id: string) => {
      imports.cancelBuild(id);
      toast.success("The build was cancelled.");
    },
    keep: (file: string) =>
      act(`keep:${file}`, async () => {
        const done = await imports.keepArtifact(file);
        if (done.ok) toast.success("Kept in downloads/kept-builds");
        else toast.error(done.error || "Keep failed");
        await readKept();
      }),
    save: (file: string) =>
      act(`save:${file}`, async () => {
        const done = await imports.saveArtifact(file);
        if ("cancelled" in done && done.cancelled) return;
        if (done.ok) toast.success("Copy saved");
        else toast.error(done.error || "Save failed");
      }),
    installExe: (file: string) =>
      act(`exe:${file}`, async () => {
        const done = await imports.installExe(file);
        if ("pending" in done && done.pending)
          toast.success("It waits for your yes", {
            description: "The approval stands at the top of this page.",
          });
        else if (done.ok) toast.success("Installer launched");
        else toast.error(done.error || "Install failed");
      }),
    stage: (file: string) =>
      act(`stage:${file}`, async () => {
        const done = await imports.stageArtifact(file);
        if (done.ok) {
          toast.success("It is under Sources now. Install puts it into FRIDAY.");
          onStaged();
        } else toast.error(done.error || "It could not be read");
      }),
    reveal: async (file: string) => {
      if (!(await imports.reveal(file)))
        toast.error("The file was not found on this PC.", { description: file });
    },
  };
}

export type BuildDesk = ReturnType<typeof useBuildDesk>;
