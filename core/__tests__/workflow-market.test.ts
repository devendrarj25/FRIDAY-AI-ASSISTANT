// @vitest-environment jsdom
/**
 * The workflows of the marketplace: each is one that ships or a list of steps that passes the real check, none is seeded
 * switched on, and the empty ones of an older FRIDAY step back into the backup without touching the owner's.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { MARKET_WORKFLOWS } from "../../src/lib/friday/marketplace-workflows";
import { installPack, packsForTree } from "../../src/lib/friday/marketplace";
import {
  checkSteps,
  normalizeInputs,
  normalizeWorkflowSteps,
  workSteps,
} from "../../src/lib/friday/brain/workflow-model";
import { n8nSettings, setN8nSetting, N8N_SETTINGS } from "../../src/lib/friday/n8n-settings";
import { connectorTools, type Connector } from "../../src/lib/friday/connectors";
import { N8N_TEMPLATES } from "../../src/lib/friday/n8n";

const ROOT = path.resolve(import.meta.dirname, "../..");
const require_ = createRequire(import.meta.url);
// Electron modules answer loose JSON.
type Any = any;
const { checkPack } = require_("../../electron/workflows.cjs") as Any;
const capabilities = require_("../../electron/capabilities.cjs") as Any;
const { retireSeeds, SEEDED } = require_("../../electron/workflow-seeds.cjs") as Any;
const { CONNECTORS } = require_("../../electron/connectors.cjs") as Any;

const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-workflow-market-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("the marketplace workflows", () => {
  const items = capabilities.list({ appRoot: ROOT, workspaceRoot: null }).items as Any[];
  it("are the one list of the catalogue, with every old name", () => {
    expect(packsForTree("workflows")).toEqual(MARKET_WORKFLOWS);
    const slugs = MARKET_WORKFLOWS.map((pack) => pack.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const old of [
      "morning-briefing",
      "nightly-backup",
      "security-sweep",
      "focus-block",
      "build-and-verify",
      "learning-loop",
      "daily-desk",
    ])
      expect(slugs).toContain(old);
  });

  it("name a workflow that ships, or pass the check main makes before switching one on", async () => {
    for (const pack of MARKET_WORKFLOWS) {
      if (pack.builtin) {
        expect(
          items.some((item) => item.id === pack.builtin),
          pack.slug,
        ).toBe(true);
        expect(await installPack(pack)).toMatchObject({ ok: true, builtin: pack.builtin });
        continue;
      }
      const manifest = { name: pack.name, ...pack.manifest } as Any;
      const answer = await checkPack({ manifest }, { catalog: items });
      expect([pack.slug, answer.error]).toEqual([pack.slug, undefined]);
      expect([pack.slug, answer.risk]).toEqual([pack.slug, pack.risk]);
      const steps = normalizeWorkflowSteps(manifest.steps);
      expect(checkSteps(steps, { inputs: normalizeInputs(manifest.inputs) }), pack.slug).toEqual(
        [],
      );
      expect(workSteps(steps).length, pack.slug).toBeGreaterThan(0);
    }
  });
});

describe("the empty workflows of an older FRIDAY", () => {
  const write = (place: string, manifest: object, extra?: string) => {
    const dir = path.join(root, "workflows", ...place.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "workflow.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(dir, "README.md"), "x");
    if (extra) fs.writeFileSync(path.join(dir, extra), "mine");
    return dir;
  };
  const note = (label: string) => ({ id: "s1", label, kind: "note", ref: label, risk: "safe" });
  const seed = (place: string) => ({
    author: "FRIDAY Marketplace",
    enabled: true,
    steps: SEEDED[place].map(note),
  });
  it("go to the backup when they are untouched, and stay when the owner did anything to them", () => {
    const gone = write("templates/morning-briefing", seed("templates/morning-briefing"));
    const changed = seed("schedules/disk-guard");
    changed.steps[0] = { ...changed.steps[0], kind: "tool", ref: "tools/x/y" };
    const kept = [
      write("schedules/disk-guard", changed),
      write("templates/inbox-triage", seed("templates/inbox-triage"), "notes.txt"),
      write("templates/research-brief", { ...seed("templates/research-brief"), author: "owner" }),
    ];
    const forgotten: string[] = [];
    const answer = retireSeeds(
      root,
      (id: string) => forgotten.push(id),
      () => 0,
    );
    expect(answer).toEqual({ moved: ["workflows/templates/morning-briefing"], problems: [] });
    expect(forgotten).toEqual(answer.moved);
    expect(fs.existsSync(gone)).toBe(false);
    expect(kept.every((dir) => fs.existsSync(path.join(dir, "workflow.json")))).toBe(true);
    expect(fs.readdirSync(path.join(root, "backup", "capabilities"))).toHaveLength(1);
    expect(retireSeeds(root).moved).toEqual([]);
  });
});

describe("n8n", () => {
  const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, body });
  const { run, import: add } = CONNECTORS.n8n.actions;
  const fields = { site: "http://localhost:5678/", token: "t" };

  it("is switched and started through its own address, only when that can work", async () => {
    expect(CONNECTORS.n8n.actions.activate.request(fields, { id: "a/b" })).toEqual({
      url: "http://localhost:5678/api/v1/workflows/a%2Fb/activate",
      method: "POST",
    });
    const hook = {
      type: "n8n-nodes-base.webhook",
      parameters: { path: "/go/now", httpMethod: "POST" },
    };
    const calls: Any[] = [];
    const with_ = (workflow: object) => async (request: Any) => {
      calls.push(request);
      return reply(/api\/v1/.test(request.url) ? workflow : { done: true });
    };
    const start = (workflow: object) =>
      run.run({ fields, params: { id: "7", payload: { a: 1 } }, call: with_(workflow) });
    expect(await start({ name: "Go", active: true, nodes: [hook] })).toMatchObject({ ok: true });
    expect(calls.at(-1)).toMatchObject({
      url: "http://localhost:5678/webhook/go/now",
      method: "POST",
      body: '{"a":1}',
    });
    expect((await start({ name: "Go", active: false, nodes: [hook] })).error).toMatch(
      /switched off/,
    );
    expect((await start({ name: "Go", active: true, nodes: [] })).error).toMatch(/no webhook/);
    // The address of a workflow from anywhere can not leave /webhook/ for the rest of n8n's own interface.
    const before = calls.length;
    const out = { ...hook, parameters: { path: "../api/v1/workflows/1", httpMethod: "DELETE" } };
    expect((await start({ name: "Go", active: true, nodes: [out] })).error).toMatch(
      /does not call/,
    );
    expect(calls).toHaveLength(before + 1);
    for (const action of ["activate", "deactivate", "run", "import"])
      expect(CONNECTORS.n8n.actions[action].risk).toBe("write");
  });

  it("gets whole workflows from the templates, and only what its interface takes", async () => {
    expect(N8N_TEMPLATES).toHaveLength(4);
    for (const template of N8N_TEMPLATES) {
      let sent: Any;
      const answer = await add.run({
        fields,
        params: { workflow: { ...template.workflow, id: 9, active: true } },
        call: async (request: Any) => (
          (sent = JSON.parse(request.body)),
          reply({ name: sent.name })
        ),
      });
      expect(answer.ok, template.id).toBe(true);
      expect(Object.keys(sent).sort()).toEqual(["connections", "name", "nodes", "settings"]);
      const names = new Set(sent.nodes.map((node: Any) => node.name));
      for (const [from, to] of Object.entries(sent.connections) as [string, Any][]) {
        expect(names.has(from)).toBe(true);
        expect(names.has(to.main[0][0].node)).toBe(true);
      }
    }
    expect(
      (await add.run({ fields, params: { workflow: "{" }, call: async () => reply({}) })).ok,
    ).toBe(false);
  });

  it("every switch is kept, and the one for chat and agents really takes it away", () => {
    const n8n = {
      id: "n8n",
      name: "n8n",
      connected: true,
      actions: [{ id: "workflows", label: "Workflows", risk: "safe", inputs: [] }],
    } as unknown as Connector;
    expect(connectorTools([n8n])).toHaveLength(1);
    setN8nSetting("exposeTools", false);
    expect(connectorTools([n8n])).toEqual([]);
    expect(n8nSettings()).toMatchObject({ exposeTools: false, retry: true });
    setN8nSetting("exposeTools", true);
    expect(N8N_SETTINGS.map((row) => row.key).sort()).toEqual(Object.keys(n8nSettings()).sort());
  });
});
