/**
 * Resume: a paused or interrupted download continues in the one way that is true.
 * The main process still holds it, so it is released. It is gone (a restart, a
 * failure, a cancel), so the same model starts again and the downloader continues
 * from the saved part. Nothing the owner did not list is ever downloaded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transferModel = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/friday/desktop", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/friday/desktop")>()),
  desktopApi: () => ({ transferModel }),
}));

import { models, type Job } from "../../src/lib/friday/models-engine";

const job = (over: Partial<Job> = {}): Job =>
  ({
    id: "job-1",
    modelId: "qwen2.5-1.5b",
    kind: "download",
    phase: "Downloading",
    progress: 40,
    gbTotal: 1,
    gbDone: 0.4,
    speedMbps: 0,
    etaSeconds: 0,
    startedAt: 0,
    remote: true,
    detail: "",
    ...over,
  }) as Job;

let install: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  transferModel.mockReset();
  install = vi.spyOn(models, "install").mockImplementation(() => undefined);
  models.state.jobs = [];
});
afterEach(() => {
  install.mockRestore();
  models.state.jobs = [];
});

describe("pause", () => {
  it("pauses a running download through the main process and marks it paused", async () => {
    transferModel.mockResolvedValue({ ok: true });
    models.state.jobs = [job()];
    const out = await models.pauseTransfer("job-1");
    expect(out).toEqual({ ok: true, via: "pause" });
    expect(transferModel).toHaveBeenCalledWith("job-1", "pause");
    expect(models.state.jobs[0]!.paused).toBe(true);
  });

  it("says why when there is nothing to pause", async () => {
    expect((await models.pauseTransfer("nope")).ok).toBe(false);
    models.state.jobs = [job({ phase: "Done" })];
    expect((await models.pauseTransfer("job-1")).ok).toBe(false);
    expect(transferModel).not.toHaveBeenCalled();
  });

  it("leaves the job running when the main process refuses", async () => {
    transferModel.mockResolvedValue({ ok: false, error: "busy" });
    models.state.jobs = [job()];
    const out = await models.pauseTransfer("job-1");
    expect(out).toMatchObject({ ok: false, error: "busy" });
    expect(models.state.jobs[0]!.paused).toBeFalsy();
  });
});

describe("resume", () => {
  it("releases a transfer the main process still holds", async () => {
    transferModel.mockResolvedValue({ ok: true });
    models.state.jobs = [job({ paused: true })];
    const out = await models.resumeTransfer("job-1");
    expect(out).toEqual({ ok: true, via: "resume" });
    expect(transferModel).toHaveBeenCalledWith("job-1", "resume");
    expect(models.state.jobs[0]!.paused).toBe(false);
    expect(install).not.toHaveBeenCalled();
  });

  it("starts the same model again from its saved part when the main process lost it", async () => {
    transferModel.mockResolvedValue({ ok: false, error: "unknown job" });
    models.state.jobs = [job({ paused: true })];
    const out = await models.resumeTransfer("job-1");
    expect(out).toEqual({ ok: true, via: "restart" });
    expect(install).toHaveBeenCalledWith("qwen2.5-1.5b");
    // The stopped row is the same download, so it does not stay beside the new one.
    expect(models.state.jobs).toEqual([]);
  });

  it("restarts a failed or cancelled row, and a model after an app restart", async () => {
    models.state.jobs = [job({ phase: "Failed" })];
    expect(await models.resumeTransfer("job-1")).toEqual({ ok: true, via: "restart" });
    expect(await models.resumeModelDownload("qwen2.5-1.5b")).toEqual({ ok: true, via: "restart" });
    expect(install).toHaveBeenCalledTimes(2);
    expect(transferModel).not.toHaveBeenCalled();
  });

  it("does not start a second copy of a download that is already running", async () => {
    models.state.jobs = [job({ id: "job-2", paused: false })];
    expect(await models.resumeModelDownload("qwen2.5-1.5b")).toEqual({ ok: true, via: "resume" });
    expect(install).not.toHaveBeenCalled();
  });

  it("downloads nothing for a model the page does not list", async () => {
    const out = await models.resumeModelDownload("not-a-model");
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/not in the list/);
    expect(install).not.toHaveBeenCalled();
    expect((await models.resumeTransfer("missing")).ok).toBe(false);
  });
});

describe("cancel", () => {
  it("cancels through the main process and keeps the part for a later resume", async () => {
    transferModel.mockResolvedValue({ ok: true });
    models.state.jobs = [job()];
    expect(await models.cancelTransfer("job-1")).toEqual({ ok: true, via: "cancel" });
    expect(transferModel).toHaveBeenCalledWith("job-1", "cancel");
    expect(models.state.jobs[0]!.phase).toBe("Cancelled");
    expect(await models.resumeTransfer("job-1")).toEqual({ ok: true, via: "restart" });
  });
});
