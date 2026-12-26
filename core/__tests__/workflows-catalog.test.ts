/**
 * The workflows that ship: 39 for the owner's days and 17 older ones made real. Every one passes the check main makes
 * before it is switched on, starts off, works through toolkits and services, says what to say in three scripts, and
 * answers to its old ids. That each really does its job is in workflows-run-*.test.ts.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chooseCapability, namesOf } from "../../src/lib/friday/brain/capability-choice";
import { parseCapabilityCommand } from "../../src/lib/friday/brain/tool-commands";
import {
  checkSteps,
  flattenSteps,
  normalizeInputs,
  normalizeWorkflowSteps,
  type WorkflowStep,
} from "../../src/lib/friday/brain/workflow-model";
import { chooseWorkflows } from "../../src/lib/friday/brain/workflow-router";
import type { WorkflowPackManifest } from "../../src/lib/friday/brain/workflow-forge";
import { triggerNeeds } from "../../src/lib/friday/self/workflow-triggers";
import OLD_IDS from "../fixtures/workflow-old-ids.json";

const ROOT = path.resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
// Electron modules answer loose JSON.
type Any = any;
const capabilities = require_("../../electron/capabilities.cjs") as Any;
const { checkPack } = require_("../../electron/workflows.cjs") as Any;
const { CONNECTORS } = require_("../../electron/connectors.cjs") as Any;
const items = capabilities.list({ appRoot: ROOT, workspaceRoot: null }).items as Any[];
const shipped = items.filter((item) => item.tree === "workflows");
const manifestOf = (id: string) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, id, "workflow.json"), "utf8")) as Any;
const steps = (item: Any): WorkflowStep[] => flattenSteps(normalizeWorkflowSteps(item.steps));
const slug = (id: string) => id.split("/").pop()!;
const HINDI = /\p{Script=Devanagari}/u;

describe("the shipped workflows", () => {
  it("are 56 files, all off, each in the new form with a way to run it and a word when it fails", () => {
    expect(shipped).toHaveLength(56);
    expect(shipped.filter((item) => item.enabled)).toEqual([]);
    for (const { id } of shipped) {
      const manifest = manifestOf(id);
      expect([id, manifest.schema, manifest.enabled]).toEqual([id, 2, false]);
      expect(manifest.id, id).toBe(slug(id));
      expect(manifest.author, id).toMatch(/FRIDAY library/);
      for (const field of ["summary", "example", "category"])
        expect(manifest[field], id).toBeTruthy();
      expect(manifest.onFail[0], id).toMatchObject({ kind: "notify", level: "warn" });
      expect(manifest.onFail[0].text, id).toContain("{{failed.error}}");
    }
    expect(
      shipped.filter((item) => manifestOf(item.id).recommended).map((item) => slug(item.id)),
    ).toEqual(["backup-on-drive", "due-date-guard", "morning-briefing", "weekly-pc-health"]);
  });

  it("pass the check before switching one on, in main and in the window", async () => {
    for (const { id } of shipped) {
      const manifest = manifestOf(id);
      const answer = await checkPack({ manifest }, { catalog: items, id });
      expect([id, answer.error]).toEqual([id, undefined]);
      const own = normalizeWorkflowSteps(manifest.steps);
      expect([id, checkSteps(own, { inputs: normalizeInputs(manifest.inputs) })]).toEqual([id, []]);
    }
  });

  it("really work: no note, no old scanner, and the end tells or keeps something", () => {
    for (const item of shipped) {
      const all = steps(manifestOf(item.id));
      const kinds = new Set(all.map((step) => step.kind));
      expect([item.id, kinds.has("note")]).toEqual([item.id, false]);
      expect(
        all.filter((step) => ["tool", "plugin", "connector"].includes(step.kind)).length,
        item.id,
      ).toBeGreaterThan(0);
      for (const step of all) {
        const where = `${item.id} ${step.id}`;
        // A service or the internet may be away: the run says so and goes on.
        if (step.kind === "connector")
          expect(step, where).toMatchObject({ optional: true, risk: "safe" });
        // Every change says how it is taken back.
        if (step.kind === "tool" && step.risk !== "safe") expect(step.undo, where).toBeTruthy();
        if (step.kind === "connector")
          expect(CONNECTORS[step.ref].actions[step.action!].risk, where).toBe("safe");
      }
      const acts = all.filter((step) => step.kind === "tool" && step.risk !== "safe");
      const says = all.some((step) => step.kind === "notify" || step.kind === "stop");
      expect(says || acts.length > 0, item.id).toBe(true);
    }
    // Nothing is sent, deleted for good, paid or filed by itself.
    const doors = shipped.flatMap((item) =>
      steps(item).map((step) => `${slug(step.ref)}#${step.action}`),
    );
    for (const never of [
      "google-gmail#send",
      "slack#post",
      "files#delete",
      "recycle-bin#empty_all",
      "git-code#push",
    ])
      expect(doors).not.toContain(never);
  });

  it("ask for nothing in vain: what a step reads or is told is used, checked or shown", () => {
    // A timer is the act itself.
    const acts = ["timers#timer"];
    const idle = shipped.flatMap((item) => {
      const manifest = manifestOf(item.id);
      const words = JSON.stringify(manifest);
      return steps(manifest)
        .filter(
          (step) =>
            ["tool", "plugin", "connector", "brain", "ask"].includes(step.kind) &&
            step.risk === "safe" &&
            !step.expect &&
            !acts.includes(`${slug(step.ref)}#${step.action}`) &&
            !new RegExp(`(?:steps|last)\\.${step.id}\\b`).test(words),
        )
        .map((step) => `${item.id} ${step.id}`);
    });
    expect(idle).toEqual([]);
  });

  it("name the senses their triggers need, and only triggers FRIDAY has", () => {
    const kinds = new Set<string>();
    for (const item of shipped)
      for (const trigger of (manifestOf(item.id).triggers ?? []) as Any[]) {
        kinds.add(trigger.kind);
        expect(typeof triggerNeeds(trigger), item.id).toBe("string");
      }
    expect([...kinds].sort()).toEqual([
      "app",
      "calendar",
      "download",
      "file",
      "network",
      "schedule",
      "unlock",
    ]);
  });

  it("keep their dated Indian rules in a table with a source, and the answer names the year", () => {
    for (const id of ["gst-return-calendar", "advance-tax-quarter"]) {
      const manifest = manifestOf(`workflows/core/${id}`);
      const table = manifest.steps.find((step: Any) => Array.isArray(step.items)).items as Any[];
      expect(table.length).toBeGreaterThan(4);
      for (const row of table)
        expect(row).toMatchObject({
          from: "2026-04-01",
          to: "2027-03-31",
          source: expect.stringMatching(/^https:\/\//),
          checkedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        });
      expect(JSON.stringify(manifest.steps)).toMatch(/(?:FY|tax year) 2026-27/);
    }
  });
});

describe("a shipped workflow used as a template", () => {
  it("is saved as the owner's own with every step, input, trigger and undo, and stays off", () => {
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "friday-workflow-copy-"));
    try {
      for (const id of ["monthly-bills", "gst-return-calendar", "photo-sort"]) {
        const manifest = manifestOf(`workflows/core/${id}`);
        const made = capabilities.installPack(
          { workspaceRoot },
          {
            ...manifest,
            id: `my-${id}`,
            slug: `my-${id}`,
            name: `My ${manifest.name}`,
            aliases: [],
          },
          "workflows",
        );
        expect([id, made.ok, made.error]).toEqual([id, true, undefined]);
        const copy = (capabilities.list({ appRoot: ROOT, workspaceRoot }).items as Any[]).find(
          (item) => item.tree === "workflows" && item.name === `My ${manifest.name}`,
        );
        expect(copy.enabled, id).toBe(false);
        const real = shipped.find((item) => item.id === `workflows/core/${id}`);
        expect(copy.steps, id).toEqual(real.steps);
        expect([copy.inputSpecs, copy.triggers]).toEqual([real.inputSpecs, real.triggers]);
      }
    } finally {
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});

describe("the workflows of before", () => {
  const split = OLD_IDS as Record<string, string>;

  it("all 117 still answer: as themselves, made real, or as another name of the real one", () => {
    expect(Object.keys(split)).toHaveLength(117);
    const owner = new Map<string, string>();
    for (const item of shipped)
      for (const alias of (item.aliases ?? []) as string[]) {
        expect(owner.has(alias), alias).toBe(false);
        owner.set(alias, item.id);
      }
    const ids = new Set(shipped.map((item) => item.id));
    for (const [old, now] of Object.entries(split)) {
      expect([old, ids.has(old) ? old : owner.get(old)]).toEqual([old, now]);
      expect(ids.has(now), now).toBe(true);
    }
    // Beside them the five example workflows of the first versions, each taken over by one.
    const former = (alias: string) => ids.has(alias.replace("/saved/", "/core/"));
    const first = [...owner.keys()].filter((alias) => !(alias in split) && !former(alias));
    expect(first).toHaveLength(5);
    for (const alias of first) expect(alias).toMatch(/^workflows\/(?:templates|schedules)\//);
    // And every one of today answers to the id it had in the owner's folder: those that are new since, on top of the 117.
    for (const id of ids) expect(owner.get(id.replace("/core/", "/saved/")), id).toBe(id);
    const since = [...ids].filter((id) => !(id.replace("/core/", "/saved/") in split));
    expect(owner.size - first.length - since.length).toBe(117);
  });

  it("keep the owner's switch: one he had on makes the real one on", () => {
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "friday-workflow-switch-"));
    try {
      fs.mkdirSync(path.join(workspaceRoot, "config"));
      fs.writeFileSync(
        path.join(workspaceRoot, "config", "capabilities.json"),
        JSON.stringify({
          "workflows/saved/downloads-hygiene-chain": true,
          "workflows/saved/self-health": false,
        }),
      );
      const now = capabilities.list({ appRoot: ROOT, workspaceRoot }).items as Any[];
      expect(
        now.filter((item) => item.tree === "workflows" && item.enabled).map((item) => item.id),
      ).toEqual(["workflows/core/downloads-auto-sort"]);
    } finally {
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});

describe("in chat", () => {
  const packs = shipped.map((item) => ({ ...item, enabled: true })) as WorkflowPackManifest[];

  it("each has three phrases or more in English, Hinglish and Hindi, and no two share one", () => {
    const seen = new Map<string, string>();
    for (const item of shipped) {
      const phrases = item.phrases as string[];
      expect(phrases.length, item.id).toBeGreaterThanOrEqual(9);
      expect(phrases.filter((line) => HINDI.test(line)).length, item.id).toBeGreaterThanOrEqual(3);
      for (const line of phrases) {
        const key = line.toLowerCase();
        expect([line, seen.get(key)]).toEqual([line, undefined]);
        seen.set(key, item.id);
      }
    }
  });

  it("every phrase starts its own workflow and is no command about workflows", () => {
    const wrong = packs.flatMap((item) =>
      (item.phrases ?? []).flatMap((line) => {
        const found = chooseWorkflows(line, packs).map((pack) => pack.id);
        return found.join() === item.id && !parseCapabilityCommand(line)
          ? []
          : [`${line} → ${found}`];
      }),
    );
    expect(wrong).toEqual([]);
  });

  it("an ordinary sentence of the owner picks it before every toolkit action", () => {
    const list = items.map((item) =>
      item.tree === "workflows" ? { ...item, enabled: true } : item,
    );
    const wrong = shipped.flatMap((item, at) => {
      const line = (item.phrases as string[])[at % (item.phrases as string[]).length]!;
      const best = chooseCapability(line, list)[0];
      return best?.id === item.id ? [] : [`${line} → ${best?.id}`];
    });
    expect(wrong).toEqual([]);
  }, 60_000);

  it("a name belongs to one kind only, so “run X” is clear", () => {
    const others = new Map(
      items
        .filter((item) => item.tree !== "workflows")
        .flatMap((item) => namesOf(item).map((name) => [name, item.id] as const)),
    );
    const clash = shipped.flatMap((item) => {
      const other = others.get(item.name.toLowerCase());
      return other ? [`${item.id} and ${other} are both “${item.name}”`] : [];
    });
    expect(clash).toEqual([]);
  });
});
