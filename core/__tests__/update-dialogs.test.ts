/**
 * The update notices are global and live: "Updating FRIDAY" follows one shared store through verify, back up, hand
 * over and close; "Update complete" is read from main's saved record (so a late window or another page still shows
 * it, once); a failed start offers the way back. The Updates page keeps nothing of its own that a page switch loses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutcomeBody, UpdatingBody } from "../../src/components/friday/UpdateDialogs";
import {
  overallPercent,
  phaseOf,
  startUpdateStore,
  updateStore,
} from "../../src/lib/friday/update-store";
import { updatesSource } from "./helpers/updates-source";

const read = (file: string) =>
  readFileSync(path.join(import.meta.dirname, "..", "..", file), "utf8").replace(/\r\n/g, "\n");

type Handler = (value: never) => void;
const installBridge = (saved: Record<string, unknown>) => {
  const handlers: Record<string, Handler> = {};
  const githubUpdateState = vi.fn(async () => ({ ok: true, ...saved }));
  (globalThis as { window?: unknown }).window = {
    friday: {
      githubCheck: vi.fn(),
      githubUpdateState,
      onGithubDownloadProgress: (fn: Handler) => void (handlers["progress"] = fn),
      onGithubUpdateHealth: (fn: Handler) => void (handlers["health"] = fn),
      onGithubUpdate: (fn: Handler) => void (handlers["update"] = fn),
    },
  };
  return { handlers, githubUpdateState };
};

describe("update store", () => {
  beforeEach(() => updateStore.reset());
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("maps main's step names to phases and a whole-update percent", () => {
    expect(phaseOf({ phase: "Verifying the installer" })).toBe("verifying");
    expect(phaseOf({ phase: "Backing up your data" })).toBe("backing-up");
    expect(phaseOf({ phase: "Handing over to Setup" })).toBe("handing-over");
    expect(phaseOf({ phase: "Closing FRIDAY to install the update" })).toBe("closing");
    expect(phaseOf({ phase: "Downloading", state: "DOWNLOADING" })).toBe("downloading");
    expect(overallPercent({ phase: "Downloading", percent: 50 }, "downloading")).toBe(25);
    expect(overallPercent({ phase: "Backing up", percent: 50 }, "backing-up")).toBe(75);
    expect(overallPercent(null, "downloading")).toBeNull();
  });

  it("follows an install from download to closing, and a download-only job never opens the dialog flag", () => {
    updateStore.begin("1.2.5.8");
    updateStore.progress({ phase: "Downloading", percent: 40, received: 4e6, total: 1e7 });
    expect(updateStore.get()).toMatchObject({
      applying: true,
      installing: true,
      phase: "downloading",
    });
    updateStore.progress({
      phase: "Backing up your data",
      state: "APPLYING",
      step: 2,
      version: "1.2.5.8",
    });
    expect(updateStore.get().phase).toBe("backing-up");
    updateStore.end();
    expect(updateStore.get()).toMatchObject({ applying: false, phase: "idle", progress: null });
    updateStore.begin("1.2.5.8", false);
    expect(updateStore.get().installing).toBe(false);
  });

  it("shows Update complete from the saved record, once, and acknowledges it in main", async () => {
    const { githubUpdateState } = installBridge({
      justUpdated: { from: "1.2.5.7", to: "1.2.5.8", at: 1, backup: "backup-1" },
    });
    startUpdateStore();
    await vi.waitFor(() => expect(updateStore.get().hydrated).toBe(true));
    expect(updateStore.get().outcome).toEqual({
      kind: "complete",
      from: "1.2.5.7",
      to: "1.2.5.8",
      backup: "backup-1",
    });
    updateStore.dismiss();
    expect(githubUpdateState).toHaveBeenLastCalledWith("result");
    expect(updateStore.get().outcome).toBeNull();
  });

  it("offers the way back for a failed record at the first start, and a pushed health event", async () => {
    installBridge({
      pending: { state: "failed", version: "1.2.5.8", backup: "b1" },
      message: "It did not start.",
    });
    startUpdateStore();
    await vi.waitFor(() => expect(updateStore.get().outcome?.kind).toBe("failed"));
    expect(updateStore.get().outcome).toMatchObject({ message: "It did not start.", backup: "b1" });
  });

  it("keeps the newest check for the Updates page to open already filled", () => {
    const { handlers } = installBridge({});
    startUpdateStore();
    (handlers["update"] as (v: unknown) => void)({
      ok: true,
      version: "1.2.5.8",
      updateAvailable: true,
    });
    expect(updateStore.get().lastCheck?.version).toBe("1.2.5.8");
  });
});

describe("update dialog bodies", () => {
  it("draw a labelled progressbar with value text, live status, the steps and the safety line", () => {
    updateStore.reset();
    updateStore.begin("1.2.5.8");
    updateStore.progress({
      phase: "Downloading",
      percent: 40,
      received: 4194304,
      total: 10485760,
      speedBps: 1048576,
      etaSeconds: 6,
    });
    const html = renderToStaticMarkup(createElement(UpdatingBody, { state: updateStore.get() }));
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-label="Updating FRIDAY"');
    expect(html).toContain('aria-valuenow="20"');
    expect(html).toContain("4.0 MB of 10 MB");
    expect(html).toContain("1.0 MB/s");
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Backing up your data");
    expect(html).toContain("Your data, installs and downloads stay where they are");
  });

  it("say what the update left alone, and what a failed start allows", () => {
    expect(
      renderToStaticMarkup(
        createElement(OutcomeBody, {
          outcome: { kind: "complete", from: "1", to: "2", backup: "b" },
        }),
      ),
    ).toContain("were left as they were");
    expect(
      renderToStaticMarkup(
        createElement(OutcomeBody, {
          outcome: {
            kind: "failed",
            message: "Nope",
            backup: null,
            version: null,
            previousInstaller: null,
          },
        }),
      ),
    ).toContain("restore your data from before the update");
  });
});

describe("wiring", () => {
  const shell = read("src/components/friday/AppShell.tsx");
  const dialogs = read("src/components/friday/UpdateDialogs.tsx");
  const panel = updatesSource();
  const main = read("electron/main.cjs");
  const safety = read("electron/update-safety.cjs");

  it("mounts the dialogs and starts the store once in the shell", () => {
    expect(shell).toContain("<UpdateDialogs />");
    expect(shell).toContain("startUpdateStore()");
    expect(dialogs).toContain("Updating FRIDAY");
    expect(dialogs).toContain("Update complete");
    expect(dialogs).toContain("Restore my data from before the update");
    expect(dialogs).toContain("Run the previous installer");
    expect(dialogs).toContain("Keep this version");
  });

  it("keeps progress, rollback and Retry in the page, not in a toast or a local-only state", () => {
    expect(panel).toContain("useUpdateStore()");
    expect(panel).not.toContain("onUpdateProgress");
    expect(panel).not.toContain("applyingRef");
    expect(panel).toContain('role="progressbar"');
    expect(panel).toContain("Restore data from this backup");
    expect(panel).toContain("Run the previous installer");
    expect(panel).toContain("lastAction");
    expect(panel).toContain("checkError");
    expect(panel).toContain("Offline");
  });

  it("saves the finished-update record in main before the pending record is cleared and reads it on demand", () => {
    expect(safety).toContain("last-update-result.json");
    expect(safety.indexOf("writeJson(resultFile(root)")).toBeLessThan(
      safety.indexOf('state: "updated",'),
    );
    expect(main).toContain('ack: ack === "result"');
    expect(main).toContain("sendApplyStep(2,");
    expect(main).toContain("sendApplyStep(4,");
  });
});
