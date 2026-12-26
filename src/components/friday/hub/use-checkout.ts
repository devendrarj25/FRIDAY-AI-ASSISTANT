/**
 * The source checkout of the chosen repository: its branch and changed files, its checks, the change sets that wait, and
 * the road from a branch to a pull request. Every step is one real git or GitHub operation and main is never written to.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  devBranch,
  devChangeSets,
  devCheckoutBranch,
  devCommitFiles,
  devDiff,
  devListFiles,
  devOpenPullRequest,
  devPublish,
  devPullRequests,
  devRemoveChangeSet,
  devUpdateChangeSet,
  devValidate,
  devWorkspace,
  onDevValidateProgress,
  pullRequestBody,
  type DevChangeSet,
  type DevWorkspace,
  type PullRequestInfo,
  type ValidationStep,
} from "@/lib/friday/dev-workflow";
import { githubTestBuild } from "@/lib/friday/github-updates";

const why = (failure: unknown) =>
  failure instanceof Error && failure.message ? failure.message : "It did not work.";

export function useCheckout(turn: number) {
  const [space, setSpace] = useState<DevWorkspace | null>(null);
  const [error, setError] = useState("");
  const [sets, setSets] = useState<DevChangeSet[]>([]);
  const [pulls, setPulls] = useState<PullRequestInfo[] | null>(null);
  const [steps, setSteps] = useState<ValidationStep[]>([]);
  const [validation, setValidation] = useState("");
  /** The checks passed for the files as they are now: anything that changes them takes it back. */
  const [validated, setValidated] = useState(false);
  const [diff, setDiff] = useState<{ file: string; text: string } | null>(null);
  const [files, setFiles] = useState<string[] | null>(null);
  const [busy, setBusy] = useState("");

  const read = useCallback(async () => {
    try {
      const next = await devWorkspace();
      setSpace(next);
      setError(next.ok ? "" : next.message || "The checkout could not be read.");
      setSets(next.changeSets ?? (await devChangeSets()).changeSets ?? []);
    } catch (failure) {
      setError(why(failure));
    }
  }, []);
  // Another repository or a Refresh: what was read of the one before says nothing about this one.
  const [seen, setSeen] = useState(turn);
  if (seen !== turn) {
    setSeen(turn);
    setValidated(false);
    setValidation("");
    setSteps([]);
    setPulls(null);
    setFiles(null);
    setDiff(null);
  }
  useEffect(() => deferEffect(() => void read()), [read, turn]);
  useEffect(
    () =>
      onDevValidateProgress((step) =>
        setSteps((prev) => [...prev.filter((s) => s.id !== step.id), step]),
      ),
    [],
  );

  const act = async (key: string, job: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await job();
    } catch (failure) {
      toast.error(why(failure));
    } finally {
      setBusy("");
    }
  };
  const changed = async () => {
    setValidated(false);
    await read();
  };
  const mark = async (set: DevChangeSet | null, patch: Partial<DevChangeSet>) => {
    if (set) await devUpdateChangeSet(set.id, patch);
  };

  return {
    space,
    error,
    sets,
    pulls,
    steps,
    validation,
    validated,
    diff,
    files,
    busy,
    read,
    changed,
    closeDiff: () => setDiff(null),
    showDiff: (file: string) =>
      act(`diff:${file}`, async () => {
        const result = await devDiff(file);
        setDiff({
          file,
          text: result.ok
            ? ("diff" in result && result.diff) ||
              "No text to compare: a new file or not a text file."
            : result.error || "The change could not be read.",
        });
      }),
    switchBranch: (name: string) =>
      act("checkout", async () => {
        const result = await devCheckoutBranch(name);
        if (!result.ok) {
          toast.error("The branch was not switched", { description: result.error });
          return;
        }
        toast.success(`On ${"branch" in result ? result.branch : name}`);
        setFiles(null);
        setDiff(null);
        await changed();
      }),
    listFiles: () =>
      act("files", async () => {
        const listed = await devListFiles();
        if (!listed.ok) {
          toast.error(listed.error || "Could not list files.");
          return;
        }
        setFiles(("files" in listed && listed.files) || []);
      }),
    commit: async (message: string) => {
      const count = space?.dirty ?? 0;
      const yes = await askConfirm({
        title: `Commit ${count} changed file(s) on ${space?.branch}?`,
        lines: [`Message: ${message}`, "It stays on this PC until you push the branch."],
        confirmLabel: "Commit",
      });
      if (!yes) return;
      await act("commit", async () => {
        const result = await devCommitFiles(message);
        if (!result.ok) {
          toast.error(result.error || "Commit failed.");
          return;
        }
        toast.success("Committed.");
        await changed();
      });
    },
    validate: () =>
      act("validate", async () => {
        setSteps([]);
        setValidation("");
        const result = await devValidate();
        const summary = ("summary" in result && result.summary) || result.error || "";
        setValidation(summary);
        if ("results" in result && result.results) setSteps(result.results);
        setValidated(result.ok);
        if (result.ok) toast.success(summary || "All checks passed.");
        else toast.error(summary || "Validation failed.");
      }),
    discard: async (set: DevChangeSet) => {
      const yes = await askConfirm({
        title: `Discard the change set "${set.title}"?`,
        lines: ["Only this entry goes. The files it names are not touched."],
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!yes) return;
      await act(`drop:${set.id}`, async () => {
        const result = await devRemoveChangeSet(set.id);
        if (!result.ok) toast.error("It could not be discarded.");
        else setSets(("changeSets" in result && result.changeSets) || []);
      });
    },
    createBranch: (name: string, set: DevChangeSet | null) =>
      act("branch", async () => {
        const result = await devBranch(name, set?.kind);
        if (!result.ok || !("branch" in result)) {
          toast.error(result.error || "Branch could not be created.");
          return;
        }
        await mark(set, { branch: result.branch ?? null, status: "branched" });
        toast.success(`On ${result.branch}`);
        await changed();
      }),
    push: async (message: string, set: DevChangeSet | null) => {
      const yes = await askConfirm({
        title: `Push ${space?.branch} to ${space?.connectedRepo ?? "GitHub"}?`,
        lines: [
          ...(space?.dirty
            ? [`${space.dirty} changed file(s) are committed first: ${message}`]
            : []),
          "The branch goes to GitHub. main does not change.",
        ],
        confirmLabel: "Commit and push",
      });
      if (!yes) return;
      await act("push", async () => {
        const result = await devPublish(message);
        if (!result.ok || !("branch" in result)) {
          toast.error(result.error || "Push failed.");
          return;
        }
        await mark(set, { branch: result.branch ?? null, status: "pushed" });
        toast.success(`Pushed ${result.branch}`);
        await read();
      });
    },
    openPull: async (title: string, set: DevChangeSet | null) => {
      const branch = space?.branch || "";
      const yes = await askConfirm({
        title: `Open a pull request for ${branch}?`,
        lines: [`Title: ${title}`, "You merge it yourself on GitHub."],
        confirmLabel: "Open it",
      });
      if (!yes) return;
      await act("pr", async () => {
        const result = await devOpenPullRequest({
          branch,
          title,
          body: pullRequestBody(set, validation),
        });
        if (!result.ok || !("number" in result)) {
          toast.error(result.error || "Pull request could not be opened.");
          return;
        }
        await mark(set, {
          status: "pr-open",
          pullRequest: { number: result.number ?? 0, url: result.url ?? "" },
        });
        toast.success(
          result.existing
            ? `Pull request #${result.number} is already open`
            : `Opened #${result.number}`,
        );
        await read();
      });
    },
    testBuild: async () => {
      const yes = await askConfirm({
        title: `Start a test build of ${space?.branch}?`,
        lines: ["GitHub builds a test EXE of this branch. No official version is made."],
        confirmLabel: "Start it",
      });
      if (!yes) return;
      await act("test-build", async () => {
        const result = await githubTestBuild(space?.branch ? { ref: space.branch } : {});
        if (!result.ok) {
          toast.error(result.error || "Test build could not be started.");
          return;
        }
        toast.success(`Test build started for ${space?.branch}`);
      });
    },
    readPulls: () =>
      act("pulls", async () => {
        const result = await devPullRequests();
        if (!result.ok) {
          toast.error(result.error || "Could not read pull requests.");
          return;
        }
        setPulls(("pulls" in result && result.pulls) || []);
      }),
  };
}

export type Checkout = ReturnType<typeof useCheckout>;
