// @vitest-environment jsdom
/** The shipped workflows about the PC, files, backups, code and photos, each run end to end on real files. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, vi } from "vitest";
import { runCases, type WorkflowCase } from "./helpers/workflow-cases";
import type { Any, WorkflowBench } from "./helpers/workflow-bench";

const texts = (result: { notices: { title: string; text: string }[] }) =>
  result.notices.map((notice) => `${notice.title}\n${notice.text}`).join("\n\n");
const git = (bench: WorkflowBench, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=walk", "-c", "user.email=walk@localhost", ...args], {
    cwd: bench.home,
    encoding: "utf8",
  });
/** The folder of the bench is a small project with one commit and one change. */
const project = (bench: WorkflowBench) => {
  if (!bench.has(".git")) {
    bench.file(".gitignore", "/*\n!/src\n!/package.json\n!/README.md\n!.gitignore\n");
    bench.file("package.json", '{"name":"shop","scripts":{"dev":"node src/a.js"}}');
    bench.file("README.md", "# Shop\nSells tea.\n");
    bench.file("src/a.js", "// TODO: add tax\nconst a = 1;\n");
    git(bench, "init", "-q");
    git(bench, "config", "user.name", "walk");
    git(bench, "config", "user.email", "walk@localhost");
    git(bench, "config", "commit.gpgsign", "false");
    git(bench, "add", ".");
    git(bench, "commit", "-qm", "feat: first");
  }
  bench.file(
    "src/a.js",
    `// TODO: add tax\nconst a = 2; // ${git(bench, "rev-list", "--count", "HEAD")}`,
  );
};
const picture = (size: { width: number; height: number; kb: number }) => JSON.stringify(size);

const DRIVE = (usedPercent: number) => () => ({
  ok: true,
  drives: [{ drive: "C:", usedPercent, free: usedPercent > 90 ? "8 GB" : "120 GB" }],
});

const STARTUP = "tools/system/task-manager#startup_apps";
/** What only Windows can read, as every other system answers it: the bench never reads the PC it runs on. */
const UNREAD = () => new Error("Windows only.");

const CASES: WorkflowCase[] = [
  {
    id: "weekly-pc-health",
    setup: (bench) =>
      void Object.assign(bench.fakes, {
        "tools/filesystem/disk-analyzer#drives": DRIVE(95),
        "tools/system/event-logs#app_crashes": () => ({ ok: true, count: 2, answer: "2 crashes" }),
        "tools/system/windows-repair#pending_reboot": () => ({
          ok: true,
          pending: true,
          answer: "A restart is waiting.",
        }),
        "tools/system/file-safety#protection_status": () => ({
          ok: true,
          answer: "Defender is on.",
        }),
        "tools/system/windows-repair#diagnose": UNREAD,
        "tools/system/packages#upgrades": UNREAD,
        [STARTUP]: UNREAD,
      }),
    think: (prompt) => /Crashes: .+|Startup: .+|Antivirus: .+/g[Symbol.match](prompt)!.join("; "),
    breaks: "system/event-logs#app_crashes",
    without: /Crashes: not read/,
    check: async (result, bench) => {
      expect(texts(result)).toMatch(
        /Crashes: 2 crashes; Antivirus: Defender is on.; Startup: not read/,
      );
      expect(texts(result)).toMatch(/free up disk space/);
      for (const call of [...bench.calls]) bench.fakes[call.ref] = () => new Error("no reading");
      expect((await bench.run("weekly-pc-health")).summary).toMatch(/there is no health card/);
    },
  },
  {
    id: "low-disk-rescue",
    setup: (bench) => {
      bench.fakes["tools/filesystem/disk-analyzer#drives"] = DRIVE(94);
      bench.fakes["tools/filesystem/disk-analyzer#temp_report"] = () => ({
        ok: true,
        total: "6.2 GB",
      });
      bench.fakes["tools/filesystem/disk-analyzer#clean_temp"] = (args) => ({
        ok: true,
        note: `Older than ${args["olderThanDays"]} days`,
      });
      bench.file("downloads/a.bin");
    },
    breaks: "filesystem/disk-analyzer#drives",
    run: { answers: { ok: { clean: true, days: 14 } } },
    check: async (result, bench) => {
      expect(texts(result)).toMatch(
        /C: is 94 % full[\s\S]*Temp files: 6.2 GB[\s\S]*Older than 14 days/,
      );
      bench.fakes["tools/filesystem/disk-analyzer#drives"] = DRIVE(40);
      const due = { kind: "schedule" as const, data: { when: "daily 1pm" } };
      expect(await bench.run("low-disk-rescue", { trigger: due })).toMatchObject({
        notices: [],
        silent: true,
      });
      const kept = await bench.run("low-disk-rescue", {
        answers: { ok: { clean: false, days: 7 } },
      });
      expect(kept.summary).toBe("Nothing was cleaned.");
    },
  },
  {
    id: "backup-on-drive",
    setup: (bench) => {
      bench.file("documents/a.txt", "one");
      bench.file("documents/sub/b.txt", "two");
      fs.mkdirSync(path.join(bench.home, "drive"), { recursive: true });
    },
    run: { inputs: { to: "drive" } },
    breaks: "filesystem/backup-sync#plan",
    check: async (result, bench) => {
      expect(result.value("copy")).toMatchObject({ copied: 2 });
      expect(bench.read("drive/sub/b.txt")).toBe("two");
      expect(texts(result)).toMatch(/2 copies were opened and match/);
      expect((await bench.run("backup-on-drive", { inputs: { to: "drive" } })).summary).toMatch(
        /up to date/,
      );
      const gone = await bench.run("backup-on-drive", { inputs: { to: "not-there" } });
      expect(gone.summary).toMatch(/Nothing was copied: not-there is not there/);
      expect(texts(gone)).toMatch(/did not finish/);
      expect(bench.has("not-there")).toBe(false);
      expect((await bench.run("backup-on-drive")).needsInput?.map((row) => row.name)).toEqual([
        "to",
      ]);
    },
  },
  {
    id: "backup-restore-test",
    breaks: "filesystem/backup-sync#verify",
    check: async (result, bench) => {
      expect(texts(result)).toMatch(/2 file\(s\) from drive were opened and match/);
      bench.file("drive/a.txt", "rotten");
      const bad = await bench.run("backup-restore-test");
      expect(bad.ok).toBe(false);
      expect(texts(bad)).not.toMatch(/Your backup is good/);
    },
  },
  {
    id: "privacy-sweep",
    setup: (bench) => {
      bench.file("documents/my aadhaar card.txt");
      bench.file("documents/server.pem");
      bench.fakes[STARTUP] = () => ({ ok: true, count: 3, entries: [] });
    },
    breaks: "filesystem/pc-search#find",
    check: async (result, bench) => {
      expect(texts(result)).toMatch(
        /Aadhaar: my aadhaar card.txt \(1 \+ 0\)[\s\S]*Key files: documents\/server.pem[\s\S]*Programs that start with Windows: 3/,
      );
      bench.fakes[STARTUP] = UNREAD;
      fs.rmSync(path.join(bench.home, "documents/my aadhaar card.txt"));
      fs.rmSync(path.join(bench.home, "documents/server.pem"));
      const clean = texts(await bench.run("privacy-sweep"));
      expect(clean).toMatch(/Nothing private lies around/);
      expect(clean).toMatch(
        /Settings file \(\.env\): [\s\S]*Programs that start with Windows: not read/,
      );
    },
  },
  {
    id: "internet-down-helper",
    setup: (bench) => {
      let flushed = false;
      Object.assign(bench.fakes, {
        "tools/network/network-doctor#local_ip": () => ({
          ok: true,
          lan: [{ address: "192.168.1.5" }],
        }),
        "tools/network/network-doctor#tcp_check": () => ({ ok: true, open: true }),
        "tools/network/network-doctor#dns": () =>
          flushed ? { ok: true, addresses: ["1.2.3.4"] } : new Error("no such name"),
        "tools/system/windows-repair#flush_dns": () => ((flushed = true), { ok: true }),
      });
    },
    breaks: "system/windows-repair#flush_dns",
    check: async (result, bench) => {
      expect(texts(result)).toMatch(/Names are found again/);
      bench.fakes["tools/network/network-doctor#dns"] = () => new Error("no such name");
      bench.fakes["tools/network/network-doctor#tcp_check"] = () => new Error("timed out");
      expect(texts(await bench.run("internet-down-helper"))).toMatch(
        /line behind your router is down/,
      );
      bench.fakes["tools/network/network-doctor#local_ip"] = () => new Error("no address");
      expect(texts(await bench.run("internet-down-helper"))).toMatch(/This PC is in no network/);
    },
  },
  {
    id: "huge-file-census",
    setup: (bench) => {
      bench.file("stuff/big.bin", Buffer.alloc(5000));
      bench.file("stuff/one.txt", "same words");
      bench.file("stuff/two.txt", "same words");
      bench.fakes["tools/filesystem/disk-analyzer#recycle"] = (args) => {
        for (const name of args["paths"]) fs.rmSync(path.join(bench.home, name));
        return { ok: true, recycled: args["paths"].length };
      };
    },
    run: { inputs: { folder: "stuff" }, answers: { ok: { paths: "stuff/two.txt" } } },
    breaks: "filesystem/disk-analyzer#largest_files",
    check: async (result, bench) => {
      expect(result.value("big").files[0].path).toMatch(/big\.bin/);
      expect(result.value("copies").duplicateGroups).toBe(1);
      expect([bench.has("stuff/one.txt"), bench.has("stuff/two.txt")]).toEqual([true, false]);
      const kept = await bench.run("huge-file-census", {
        inputs: { folder: "stuff" },
        answers: { ok: {} },
      });
      expect(kept.summary).toBe("Every file stays where it is.");
    },
  },
  {
    id: "folder-growth-snapshot",
    setup: (bench) => void bench.file("grow/a.bin", Buffer.alloc(1000)),
    run: { inputs: { folder: "grow", limit: 1 } },
    breaks: "filesystem/disk-analyzer#folder_sizes",
    check: async (result, bench) => {
      expect(result.summary).toMatch(/kept to compare with/);
      vi.setSystemTime(new Date(2026, 11, 27, 10));
      bench.file("grow/b.bin", Buffer.alloc(3 * 1048576));
      const more = await bench.run("folder-growth-snapshot", {
        inputs: { folder: "grow", limit: 1 },
      });
      expect(texts(more)).toMatch(/grow grew by 3 MB/);
      vi.setSystemTime(new Date(2026, 11, 28, 10));
      expect(
        (await bench.run("folder-growth-snapshot", { inputs: { folder: "grow", limit: 1 } }))
          .notices,
      ).toEqual([]);
    },
  },
  {
    id: "iso-naming-audit",
    setup: (bench) => void bench.file("plans/plan  (final)__v2.pdf"),
    run: { inputs: { folder: "plans" } },
    breaks: "filesystem/bulk-rename#preview",
    check: async (result, bench) => {
      const [name] = fs.readdirSync(path.join(bench.home, "plans"));
      expect(name).not.toMatch(/ {2}|__/);
      expect((await bench.undo(result.runId)).error).toBeUndefined();
      expect(fs.readdirSync(path.join(bench.home, "plans"))).toEqual(["plan  (final)__v2.pdf"]);
    },
  },
  {
    id: "workspace-cleanup",
    setup: (bench) => {
      bench.file("mess/a.pdf");
      bench.file("mess/b.jpg");
    },
    run: { inputs: { folder: "mess" } },
    breaks: "filesystem/files#organize",
    check: async (result, bench) => {
      expect([bench.has("mess/documents/a.pdf"), bench.has("mess/images/b.jpg")]).toEqual([
        true,
        true,
      ]);
      expect(texts(result)).toMatch(/2 file\(s\) are in their folders/);
      expect(
        (await bench.run("workspace-cleanup", { inputs: { folder: "mess" } })).summary,
      ).toMatch(/No loose file/);
    },
  },
  {
    id: "stale-document-review",
    setup: (bench) => void bench.file("papers/a.pdf", "abc"),
    run: { inputs: { folder: "papers" } },
    breaks: "filesystem/disk-analyzer#by_type",
    check: (result, bench) => {
      const { sheets } = JSON.parse(bench.read("exports/Folder register 2026-12-26.xlsx"));
      expect(sheets[0].rows[3].slice(0, 2)).toEqual(["Most common", ".pdf"]);
      expect(texts(result)).toMatch(/Most: .pdf \(1\)/);
    },
  },
  {
    id: "knowledge-vault-index",
    setup: (bench) => {
      bench.file("notes/tea.md", "# Tea\nsee https://example.org/tea for more");
      bench.file("notes/x.txt", "plain");
    },
    breaks: "filesystem/code-search#files",
    check: async (result, bench) => {
      expect(result.value("notes").count).toBe(2);
      expect(bench.read("Notes index 2026-12-26.docx")).toMatch(/https:\/\/example.org\/tea/);
      const none = await bench.run("knowledge-vault-index", { inputs: { folder: "mess" } });
      expect(none.summary).toMatch(/There is no \.md/);
    },
  },
  {
    id: "photo-sort",
    setup: (bench) => {
      for (const name of ["IMG_1.jpg", "IMG_2.jpg"]) {
        bench.file(`photos/${name}`, "same");
        fs.utimesSync(
          path.join(bench.home, "photos", name),
          new Date(2026, 11, 24, 18),
          new Date(2026, 11, 24, 18),
        );
      }
    },
    run: { inputs: { folder: "photos" } },
    breaks: "filesystem/bulk-rename#preview",
    check: async (result, bench) => {
      expect(
        fs
          .readdirSync(path.join(bench.home, "photos"))
          .every((name) => name.startsWith("2026-12-24")),
      ).toBe(true);
      expect(texts(result)).toMatch(/Copies: 1 group/);
      await bench.undo(result.runId);
      expect(fs.readdirSync(path.join(bench.home, "photos")).sort()).toEqual([
        "IMG_1.jpg",
        "IMG_2.jpg",
      ]);
    },
  },
  {
    id: "form-photo-kit",
    setup: (bench) => {
      bench.file("me.jpg", picture({ width: 3000, height: 4000, kb: 2400 }));
      const open = (name: unknown): Any => JSON.parse(bench.read(String(name)));
      const save = (args: Any, size: Any) => {
        bench.file(args.out, picture(size));
        return {
          ok: true,
          out: args.out,
          bytes: size.kb * 1024,
          width: size.width,
          height: size.height,
        };
      };
      const kit = "tools/media/image-studio";
      Object.assign(bench.fakes, {
        [`${kit}#info`]: (args: Any) => ({ ok: true, ...open(args.path) }),
        [`${kit}#crop`]: (args: Any) => {
          const from = open(args.path);
          if (args.x + args.w > from.width || args.y + args.h > from.height)
            return new Error("outside");
          return save(args, { width: args.w, height: args.h, kb: from.kb });
        },
        [`${kit}#resize`]: (args: Any) =>
          save(args, { width: args.width, height: args.height, kb: 90 }),
        [`${kit}#compress`]: (args: Any) =>
          save(args, { ...open(args.path), kb: Math.max(12, Math.min(90, args.maxKB)) }),
      });
    },
    run: { inputs: { photo: "me.jpg" } },
    breaks: "media/image-studio#info",
    check: async (result, bench) => {
      // The cut keeps the shape of 200 by 230 in the middle of the picture.
      expect([result.value("w").value, result.value("h").value, result.value("x").value]).toEqual([
        3000, 3450, 0,
      ]);
      expect(JSON.parse(bench.read("exports/form-photo.jpg"))).toEqual({
        width: 200,
        height: 230,
        kb: 50,
      });
      const tooSmall = await bench.run("form-photo-kit", { inputs: { photo: "me.jpg", kb: 8 } });
      expect(tooSmall).toMatchObject({ ok: false });
      expect(tooSmall.notices.at(-1)!.title).toMatch(/did not finish/);
    },
  },
  {
    id: "project-morning",
    setup: project,
    breaks: "developer/git-code#status",
    check: (result) => {
      expect(texts(result)).toMatch(/src\/a\.js[\s\S]*Notes in the code: 1/);
      expect(result.step("prs")).toMatchObject({ state: "skipped" });
    },
  },
  {
    id: "developer-onboard-scan",
    setup: project,
    breaks: "developer/git-code#project_summary",
    check: (result) => {
      expect(result.value("readme").text).toContain("Sells tea");
      expect(JSON.stringify(result.value("scripts"))).toContain("dev");
      expect(texts(result)).toContain("Sells tea");
    },
  },
  {
    id: "pre-commit-check",
    setup: project,
    run: { answers: { ok: {} } },
    // The line the model wrote is the answer unless the owner writes another.
    think: () => '{"subject":"fix: read the last row"}',
    breaks: "developer/git-code#diff",
    check: async (result, bench) => {
      expect(git(bench, "log", "-1", "--format=%s").trim()).toBe("fix: read the last row");
      expect(result.step("tests")).toMatchObject({ skipped: true });
      expect((await bench.run("pre-commit-check")).summary).toMatch(/nothing to commit/);
      const [name, value] = ["api_key", ["abcdefgh", "12345"].join("")];
      // A line that was there before is not a part of this change and keeps no commit back.
      bench.file("src/old.js", `const ${name} = "${value}";\n`);
      git(bench, "add", ".");
      git(bench, "commit", "-qm", "old");
      bench.file("src/b.js", "const b = 1;\n");
      const clean = await bench.run("pre-commit-check", { answers: { ok: {} } });
      expect(clean).toMatchObject({ ok: true });
      expect(git(bench, "log", "-1", "--format=%s").trim()).toBe("fix: read the last row");
      bench.file("src/a.js", `const ${name} = "${value}";\n`);
      const leak = await bench.run("pre-commit-check");
      expect(leak.summary).toMatch(/so nothing was committed/);
      expect(leak.value("warn").text).toMatch(/src\/a\.js, line 1/);
      expect(texts(leak)).not.toContain(value);
      // Tests that fail keep the commit back.
      bench.file("package.json", '{"name":"shop","scripts":{"test":"x"}}');
      bench.file("src/a.js", "const a = 9;\n");
      bench.fakes["tools/developer/dev-runner#run_tests"] = () => new Error("2 tests failed");
      const red = await bench.run("pre-commit-check", { answers: { ok: { subject: "fix: x" } } });
      expect(red).toMatchObject({ ok: false, error: "2 tests failed" });
      expect(git(bench, "log", "-1", "--format=%s").trim()).toBe("fix: read the last row");
      project(bench);
    },
  },
  {
    id: "release-readiness-chain",
    setup: project,
    breaks: "developer/git-code#changelog_draft",
    check: (result, bench) => {
      expect(texts(result)).toMatch(/Licence: missing\nRead-me: README.md/);
      expect(bench.read("Releases/Change notes 2026-12-26.md")).toMatch(/first|last row/);
    },
  },
  {
    id: "dependency-security",
    setup: (bench) => {
      bench.fakes["tools/developer/security-advisories#scan_lockfile"] = () => ({
        ok: true,
        vulnerablePackages: 1,
        answer: "tar 6.0.0: update to 7.5.3",
      });
    },
    breaks: "developer/security-advisories#scan_lockfile",
    check: async (result, bench) => {
      expect(texts(result)).toMatch(/1 package\(s\) with a known hole\ntar 6.0.0/);
      bench.fakes = {};
      expect((await bench.run("dependency-security")).error).toMatch(/There is no lock file/);
    },
  },
  {
    id: "github-week-if-connected",
    setup: (bench) => {
      for (const [action, answer] of [
        ["issues", "4 open issues"],
        ["prs", "1 pull request"],
        ["runs", "last run failed"],
      ])
        bench.fakes[`tools/developer/github#${action}`] = () => ({ ok: true, answer });
      bench.fakes["tools/developer/github#releases"] = () => new Error("offline");
    },
    run: { inputs: { repo: "me/shop" } },
    breaks: "developer/github#issues",
    check: (result) => {
      expect(texts(result)).toMatch(/4 open issues[\s\S]*1 pull request[\s\S]*Releases: not read/);
    },
  },
];

runCases("workflows of the PC, files and code", CASES);
