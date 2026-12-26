/**
 * A spoken tool result is one short outcome line: the first meaningful error line, no IPC prefix, no stack,
 * known failures in plain words, a count for a list. Typed chat keeps the full text.
 */
import { describe, expect, it } from "vitest";
import { describeToolResult } from "../../src/lib/friday/brain-engine";

const voice = (label: string, result: Record<string, unknown> | null) =>
  describeToolResult(label, result, { voice: true });

describe("describeToolResult on the voice surface", () => {
  it("strips the Electron IPC prefix and keeps the first meaningful error line", () => {
    const line = voice("open the report", {
      ok: false,
      error:
        "Error invoking remote method 'kernel:call': Error: report.docx not found in Documents\n    at Object.invoke (node:internal/x:1:1)\n    at next (node:internal/y:2:2)",
    });
    expect(line).toBe("I couldn't open the report — report.docx not found in Documents.");
    expect(line).not.toMatch(/Error invoking|node:internal|\n/);
  });

  it("maps denied, timeout and kernel-down failures to plain words", () => {
    expect(
      voice("delete the file", { ok: false, error: "EACCES: permission denied, unlink 'C:\\x'" }),
    ).toMatch(/it was denied/);
    expect(voice("scan the disk", { ok: false, error: "tool timed out after 30000 ms" })).toMatch(
      /it took too long/,
    );
    expect(
      voice("list windows", { ok: false, error: "Kernel is not running — start it from Setup." }),
    ).toMatch(/my local tool service is not running/);
    expect(voice("list windows", { ok: false, error: "bridge not connected" })).toMatch(
      /my local tool service is not running/,
    );
  });

  it("says a list as a count and the first few names, on one line", () => {
    const line = voice("list the windows", {
      ok: true,
      windows: ["Mail", "Notes", "Chrome", "Code", "Terminal"],
    });
    expect(line.split("\n")).toHaveLength(1);
    expect(line).toMatch(/5/);
    expect(line).toMatch(/Mail, Notes/);
    expect(line).not.toMatch(/Terminal/);
  });

  it("caps a long output to one sentence-sized line", () => {
    const line = voice("run the check", {
      ok: true,
      output: `All good. ${"details ".repeat(200)}`,
    });
    expect(line.length).toBeLessThanOrEqual(200);
    expect(line.split("\n")).toHaveLength(1);
    expect(line.startsWith("Done — run the check")).toBe(true);
  });

  it("answers a missing result in one line", () => {
    expect(voice("do it", null)).toMatch(/^I couldn't do it/);
  });

  it("keeps the full text for typed chat", () => {
    const full = describeToolResult("list the windows", {
      ok: true,
      windows: ["Mail", "Notes", "Chrome", "Code"],
    });
    expect(full).toMatch(/Done — list the windows:\n• Mail\n• Notes\n• Chrome\n• Code/);
    const failed = describeToolResult("open it", {
      ok: false,
      error: "Error invoking remote method 'x': boom",
    });
    expect(failed).toContain("Error invoking remote method");
  });
});

describe("a tool run from chat or voice by the tool manager", () => {
  it("says the same one-line outcome on the voice surface", async () => {
    const { defaultHost } = await import("../../src/lib/friday/brain/tool-manager");
    const failed = {
      ok: false,
      error:
        "Error invoking remote method 'toolpacks:invoke': Error: tool timed out after 30000 ms\n    at x (node:internal/y:1:1)",
    };
    const line = await defaultHost.summarize!("run Network Doctor · dns", failed, true);
    expect(line).toBe(voice("run Network Doctor · dns", failed));
    expect(line).toMatch(/it took too long/);
    expect(line.split("\n")).toHaveLength(1);
    const typed = await defaultHost.summarize!(
      "run Files · list",
      { ok: true, entries: ["a", "b"] },
      false,
    );
    expect(typed).toBe(describeToolResult("run Files · list", { ok: true, entries: ["a", "b"] }));
  });
});

describe("a private toolkit output is never spoken", () => {
  it("the tool manager's spoken line and text carry no part of it, typed or spoken", async () => {
    const { manageTools, managedFrom } = await import("../../src/lib/friday/brain/tool-manager");
    const { describeToolResult: summarize } = await import("../../src/lib/friday/brain-engine");
    const secret = "correct-horse-battery-staple-91";
    const generators = managedFrom({
      id: "tools/data/generators",
      name: "Generators",
      description: "Passwords and ids",
      category: "data",
      permissions: [],
      risk: "safe",
      inputs: [],
      enabled: true,
      origin: "app",
      actions: [
        {
          name: "passphrase",
          summary: "Make a passphrase",
          risk: "safe",
          effectiveRisk: "safe",
          default: "on",
          sensitive: false,
          enabled: true,
          keywords: ["passphrase"],
          kernelTool: null,
          mirrors: [],
          params: null,
          example: null,
          approvalPrompt: "",
          private: true,
        } as never,
      ],
    } as never);
    const said: string[] = [];
    for (const voice of [true, false]) {
      const out = await manageTools(
        "run the generators tool passphrase",
        {
          list: async () => [generators],
          setEnabled: async () => ({ ok: true }),
          // The tool answers with the secret in every field a summary could read.
          run: async () => ({
            ok: true,
            private: true,
            value: secret,
            output: secret,
            detail: secret,
          }),
          create: async () => ({ ok: true, detail: "" }),
          remove: async () => ({ ok: true }),
          gate: async () => ({ state: "done", detail: "" }),
          summarize: (label, result, v) => {
            const line = summarize(label, result, { voice: v });
            said.push(line);
            return line;
          },
        },
        { voice },
      );
      expect(out?.ok).toBe(true);
      expect(out?.text).not.toContain(secret);
      expect(out?.privateOutput).toContain(secret);
    }
    expect(said).toHaveLength(2);
    for (const line of said) expect(line).not.toContain(secret);
  });

  it("the chat turn withholds a private run from the model and keeps it for the owner", async () => {
    const { joinCapabilityRun } = await import("../../src/lib/friday/brain/capability-results");
    for (const kind of ["tool", "skill", "plugin", "agent", "workflow", "module"] as const) {
      const joined = joinCapabilityRun(kind, {
        id: "x",
        name: "Vault",
        ok: true,
        detail: "ran",
        value: { password: "hunter2" },
        private: true,
      });
      expect(joined.evidence).not.toContain("hunter2");
      expect(joined.evidence).toContain("it is private");
      expect(joined.ownerOnly).toEqual({ label: "Vault", text: "hunter2" });
    }
  });
});
