/**
 * A long step that prints nothing (pip, npm, winget, an installer) used to look like a hung window, because those
 * tools draw their bars only on a real console and FRIDAY runs them piped. The ticker measures what the step does
 * from the outside and says so on one line every few seconds; winget's own `12 MB / 45 MB` frames become a real
 * percent. Ollama and the Qwen model downloads keep their own bars and are not touched here.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const activity = require_("../../electron/activity.cjs") as {
  dirSize: (dir: string) => number;
  duration: (ms: number) => string;
  activityText: (o: Record<string, number>) => string;
  activityLine: (o: Record<string, unknown>) => string;
  startTicker: (o: Record<string, unknown>) => { stop: () => void };
  pipWatchDirs: (python: string, env?: Record<string, string>) => string[];
  wingetWatchDirs: (env?: Record<string, string>) => string[];
};
const output = require_("../../electron/installer-output.cjs") as {
  progressFromChunk: (
    chunk: string,
  ) => { bytesDone: number; bytesTotal: number; percent: number } | null;
  tidyChunk: (chunk: string) => string[];
};

describe("the proof-of-life line", () => {
  it("reads the time, what has appeared on disk and how fast", () => {
    expect(activity.duration(7_400)).toBe("7s");
    expect(activity.duration(80_000)).toBe("1m20s");
    expect(
      activity.activityText({
        elapsedMs: 80_000,
        grownBytes: 412 * 1024 ** 2,
        recentBytes: 75 * 1024 ** 2,
        recentMs: 15_000,
      }),
    ).toBe("still working · 1m20s · 432.0 MB so far · 5.2 MB/s");
    expect(activity.activityText({ elapsedMs: 9_000 })).toBe("still working · 9s");
    expect(activity.activityLine({ label: "pip", elapsedMs: 9_000 })).toBe(
      "[FRIDAY] pip            still working · 9s",
    );
  });

  it("measures a folder, and a missing one counts as nothing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-activity-"));
    try {
      mkdirSync(path.join(dir, "a", "b"), { recursive: true });
      writeFileSync(path.join(dir, "one.bin"), Buffer.alloc(1000));
      writeFileSync(path.join(dir, "a", "b", "two.bin"), Buffer.alloc(2500));
      expect(activity.dirSize(dir)).toBe(3500);
      expect(activity.dirSize(path.join(dir, "missing"))).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the ticker", () => {
  it("prints a line when it first fires and then on every interval, with the growth since it began", () => {
    let clock = 0;
    let bytes = 100;
    const lines: string[] = [];
    const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
    const ticker = activity.startTicker({
      boardActive: () => false,
      label: "pip",
      watch: ["x"],
      first: 8_000,
      every: 15_000,
      now: () => clock,
      size: () => bytes,
      write: (line: string) => lines.push(line),
      setTimer: (fn: () => void, ms: number) => {
        const timer = { fn, ms, live: true };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer: { live: boolean }) => {
        timer.live = false;
      },
    });
    expect(timers[0]!.ms).toBe(8_000);
    clock = 8_000;
    bytes = 100 + 8 * 1024 ** 2;
    timers[0]!.fn();
    expect(lines[0]).toContain("still working · 8s · 8.4 MB so far");
    expect(timers[1]!.ms).toBe(15_000);
    clock = 23_000;
    timers[1]!.fn();
    expect(lines).toHaveLength(2);
    ticker.stop();
    expect(timers[2]!.live).toBe(false);
    clock = 40_000;
    timers[2]!.fn();
    expect(lines).toHaveLength(2);
  });

  it("watches where pip and winget write", () => {
    expect(
      activity.pipWatchDirs("C:\\FRIDAY\\runtime\\.venv\\Scripts\\python.exe", {
        LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
      }),
    ).toHaveLength(3);
    expect(activity.wingetWatchDirs({ TEMP: "C:\\Temp" })[0]).toContain("WinGet");
  });
});

describe("winget's own progress frames", () => {
  it("become a size and a percent instead of being thrown away", () => {
    expect(output.progressFromChunk("  ██████▒▒▒▒▒▒  12.3 MB / 45.0 MB")).toMatchObject({
      percent: 27,
      bytesTotal: 47_185_920,
    });
    const newest = output.progressFromChunk("10.0 MB / 50.0 MB\r\n40.0 MB / 50.0 MB");
    expect(newest?.percent).toBe(80);
    expect(output.progressFromChunk("Downloading https://example.test/x.msi")).toBeNull();
    expect(output.progressFromChunk("999 MB / 1 MB")).toBeNull();
  });

  it("still drop those frames from the printed lines", () => {
    expect(output.tidyChunk("██████▒▒▒▒▒▒  12.3 MB / 45.0 MB")).toEqual([]);
  });
});

describe("scripts/with-activity.cjs", () => {
  it("runs a command with its own exit code and prints proof of life beside it", () => {
    const run = spawnSync(
      process.execPath,
      [
        path.join(root, "scripts", "with-activity.cjs"),
        "--label",
        "slow step",
        "--first",
        "300",
        "--every",
        "300",
        "--",
        process.execPath,
        "-e",
        "setTimeout(()=>process.exit(3), 1500)",
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(run.status).toBe(3);
    expect(run.stdout).toMatch(/\[FRIDAY\] slow step\s+still working · \d+s/);
  });

  it("is quiet when FRIDAY_ACTIVITY=0", () => {
    const run = spawnSync(
      process.execPath,
      [
        path.join(root, "scripts", "with-activity.cjs"),
        "--label",
        "x",
        "--first",
        "100",
        "--",
        process.execPath,
        "-e",
        "setTimeout(()=>{}, 800)",
      ],
      { encoding: "utf8", timeout: 30_000, env: { ...process.env, FRIDAY_ACTIVITY: "0" } },
    );
    expect(run.status).toBe(0);
    expect(run.stdout).not.toContain("still working");
  });
});

describe("where it is used", () => {
  it("wraps npm ci in setup, the build and Doctor, and keeps the pinned `npm.cmd ci` text", () => {
    const setup = read("scripts/setup-windows.ps1");
    // The wrapper carries the npm-ci step limit (a stalled install ends and the next method runs) and the pinned text.
    expect(setup).toContain(
      "scripts\\with-activity.cjs --label 'npm ci' --limit npm-ci --watch node_modules -- npm.cmd ci --no-audit --no-fund",
    );
    const pipeline = read("scripts/build-pipeline.cjs");
    expect(pipeline).toContain('require("./with-activity.cjs").withActivityCommand');
    expect(pipeline).toContain('limit: "npm-ci"');
    expect(pipeline).toMatch(/run\(\s*"npm ci",\s*\[path\.join\(root, "node_modules"\)\]/);
    expect(read("scripts/doctor.cjs")).toContain('pipeline.npmCiAttempt(root, "")');
  });

  it("wraps every pip install in setup:python and the Electron download, and gives the moonshine download a pinned downloader and a progress row", () => {
    const python = read("scripts/setup-python.cjs");
    expect(python).toContain(
      'const isPipInstall = (args) => args.includes("pip") && args.includes("install");',
    );
    expect(python).toMatch(/withActivityCommand\(\s*"pip"/);
    expect(read("scripts/ensure-electron.cjs")).toContain("withActivityCommand(");
    const models = read("scripts/prefetch-models.cjs");
    const moonshine = models.slice(
      models.indexOf("async function fetchMoonshine"),
      models.indexOf("/** Run every job"),
    );
    expect(moonshine).toContain("voiceWeights.fileSetJobs(root, MOONSHINE_ID)");
    expect(moonshine).toContain("voiceWeights.fileSetReady(root, MOONSHINE_ID)");
    expect(moonshine).toContain("ui.update(MOONSHINE_ID");
    expect(moonshine).not.toContain("() => {},");
    expect(moonshine).toContain("NOTE     ${MOONSHINE_ID} did not download");
    expect(models).toContain('"moonshine-en": 78_075_147');
  });

  it("gives every installer job a ticker and a winget percent, and stops the ticker with the job", () => {
    const toolchain = read("electron/toolchain.cjs");
    expect(toolchain).toContain("activity.startTicker({");
    expect(toolchain).toContain("output.progressFromChunk(chunk)");
    expect(toolchain.match(/ticker\.stop\(\);/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("leaves the Ollama and Qwen download code alone", () => {
    const models = read("scripts/prefetch-models.cjs");
    expect(models).not.toContain('label: "qwen');
    // One line names the model: a file is fetched, a tag of Ollama is pulled.
    expect(models).toContain('${asFile ? "fetching" : "pulling"} ${model.tag}');
  });

  it("never reports a total that goes down or a speed from one noisy reading (pip's cache and site-packages alternate)", () => {
    let clock = 0;
    const readings = [0, 65e6, 0.2e6, 0.2e6, 84e6];
    let reading = 0;
    const lines: string[] = [];
    const timers: Array<() => void> = [];
    const ticker = activity.startTicker({
      boardActive: () => false,
      label: "pip",
      watch: ["x"],
      now: () => clock,
      size: () => readings[Math.min(reading++, readings.length - 1)],
      write: (_line: string, text: string) => lines.push(text),
      setTimer: (fn: () => void) => {
        timers.push(fn);
        return 0;
      },
      clearTimer: () => undefined,
    });
    for (const at of [9_000, 25_000, 41_000, 57_000]) {
      clock = at;
      timers.pop()?.();
    }
    ticker.stop();
    // 65 MB seen once stays the floor of the total; the dip to 0.2 MB is not shown.
    expect(lines[0]).toContain("65.0 MB so far");
    expect(lines[1]).toContain("65.0 MB so far");
    expect(lines[2]).toContain("65.0 MB so far");
    expect(lines[3]).toContain("84.0 MB so far");
    // Speed is growth over the last few readings (about 65 MB in 25 s here), never a 16 s spike.
    for (const line of lines) {
      const speed = /(\d+(?:\.\d+)?) MB\/s/.exec(line);
      if (speed) expect(Number(speed[1])).toBeLessThan(10);
    }
  });

  it("downloads Maven, Gradle and CMake from more than one official host, the resolver's one digest for each, and Composer from its release with the digest GitHub publishes", async () => {
    const toolchain = require_("../../electron/toolchain.cjs") as {
      toolById: (id: string) => Record<string, any> | null;
      withResolvedPin: (
        tool: unknown,
        deps: Record<string, unknown>,
      ) => Promise<{ tool: Record<string, any>; resolved: Record<string, any> }>;
    };
    const H = (c: string) => c.repeat(64);
    const answers: Record<string, unknown> = {
      "https://services.gradle.org/versions/current": { version: "9.9.9" },
      "https://services.gradle.org/distributions/gradle-9.9.9-bin.zip.sha256": H("a"),
      "https://maven.apache.org/download.cgi": "Apache Maven 3.9.99 is the latest release",
      "https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.99/apache-maven-3.9.99-bin.zip.sha512":
        "b".repeat(128),
      "https://api.github.com/repos/composer/composer/releases?per_page=30": [
        {
          tag_name: "2.9.9",
          draft: false,
          prerelease: false,
          assets: [
            {
              name: "composer.phar",
              state: "uploaded",
              size: 3_000_000,
              digest: `sha256:${H("c")}`,
              browser_download_url:
                "https://github.com/composer/composer/releases/download/2.9.9/composer.phar",
            },
          ],
        },
      ],
    };
    const fetchImpl = async (url: string) => {
      const body = answers[url];
      const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
      return {
        ok: body !== undefined,
        status: body === undefined ? 404 : 200,
        url,
        headers: { get: () => null },
        text: async () => text,
        json: async () => JSON.parse(text || "null"),
      };
    };
    const dir = mkdtempSync(path.join(tmpdir(), "friday-ticker-pin-"));
    try {
      for (const id of ["Maven", "Gradle"]) {
        const road = await toolchain.withResolvedPin(toolchain.toolById(id), {
          root: dir,
          fetchImpl,
        });
        const mirrors: string[] = road.tool["installerMirrors"] || [];
        expect(mirrors.length, id).toBeGreaterThan(0);
        const hosts = new Set(
          [road.tool["installerUrl"], ...mirrors].map((u) => new URL(u).hostname),
        );
        expect(hosts.size, `${id} hosts`).toBeGreaterThan(1);
        for (const url of mirrors) expect(url).toMatch(/^https:\/\//);
      }
      // one digest covers every host of a row: Gradle's mirror serves the file its `.sha256` names
      const gradle = await toolchain.withResolvedPin(toolchain.toolById("Gradle"), {
        root: dir,
        fetchImpl,
      });
      expect(gradle.tool["sha256"]).toBe(H("a"));
      const composer = await toolchain.withResolvedPin(toolchain.toolById("Composer"), {
        root: dir,
        fetchImpl,
      });
      expect(composer.tool["sha256"]).toBe(H("c"));
      expect(composer.resolved["digestSource"]).toBe("official");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(read("electron/vendor-sources.cjs")).toContain("https://cmake.org/files/v");
  });

  it("prints no 0.0 MB/s, names the source it really downloads from first, and shows a line for a fast download that skips the exact tens", () => {
    expect(
      activity.activityText({
        elapsedMs: 89_000,
        grownBytes: 175e6,
        recentBytes: 1,
        recentMs: 16_000,
      }),
    ).not.toContain("MB/s");
    const stage = require_("../../scripts/stage-toolchain.cjs") as {
      progressLine: (
        id: string,
        e: Record<string, unknown>,
        tty: boolean,
        every?: boolean,
      ) => string;
    };
    const fast = { progress: 37, bytesDone: 50e6, bytesTotal: 135e6, speedMbps: 41 };
    expect(stage.progressLine("Gradle", fast, false)).toBe("");
    expect(stage.progressLine("Gradle", fast, false, true)).toContain("37%");
    expect(stage.progressLine("Gradle", fast, false, true)).toContain("MB/s");
    const toolchain = read("electron/toolchain.cjs");
    expect(toolchain).toContain(
      'downloading the vendor installer${tool.releaseTag ? ` ${tool.releaseTag}` : ""} from ${new URL(sources[0]).hostname}',
    );
    expect(toolchain).toContain("bytesTotal: event.bytesTotal");
  });

  it("stays silent while a live board or bar is on the console, and counts only files written since the step began", () => {
    // A ticker line between two redraws of a board leaves one stale copy of the board's first row behind (the
    // repeated `smart-turn [####] 100%` rows of the 2026-11-20 build log), so the line is held back while it is on.
    const lines: string[] = [];
    const timers: Array<() => void> = [];
    let busy = true;
    let clock = 0;
    const ticker = activity.startTicker({
      label: "setup-python",
      now: () => clock,
      write: (_line: string, text: string) => lines.push(text),
      setTimer: (fn: () => void) => {
        timers.push(fn);
        return 0;
      },
      clearTimer: () => undefined,
      boardActive: () => busy,
    });
    clock = 9_000;
    timers.pop()?.();
    expect(lines).toEqual([]);
    busy = false;
    clock = 25_000;
    timers.pop()?.();
    expect(lines.length).toBe(1);
    ticker.stop();

    const dir = mkdtempSync(path.join(tmpdir(), "friday-since-"));
    try {
      writeFileSync(path.join(dir, "old.bin"), Buffer.alloc(5_000_000));
      const old = new Date(Date.now() - 3_600_000);
      utimesSync(path.join(dir, "old.bin"), old, old);
      writeFileSync(path.join(dir, "new.bin"), Buffer.alloc(1_000_000));
      const dirSize = activity.dirSize as unknown as (d: string, o?: { since?: number }) => number;
      expect(dirSize(dir)).toBe(6_000_000);
      // Only the file written after the step began belongs to the step: a 3 GB pip cache is not its download.
      expect(dirSize(dir, { since: Date.now() - 60_000 })).toBe(1_000_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const board = read("scripts/download-board.cjs");
    expect(board).toContain("markBoardActive()");
    expect(read("scripts/prefetch-toolkit.cjs")).toContain("markBoardActive()");
    expect(read("scripts/prefetch-models.cjs")).toContain("markBoardActive()");
  });
});
