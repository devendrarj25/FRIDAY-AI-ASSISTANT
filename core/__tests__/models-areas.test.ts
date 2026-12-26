/**
 * Every control of the old Models page has a home in the five-tab page, and every block lives in
 * exactly one tab. A tab file names the component of each block id in the registry
 * (src/lib/friday/model-sections.ts); the same component is never mounted in two tabs.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MODEL_BLOCKS,
  MODEL_PAGE_BLOCKS,
  MODEL_SECTIONS,
  type ModelSection,
} from "../../src/lib/friday/model-sections";

const ROOT = path.resolve(__dirname, "..", "..");
const MODELS = "src/components/friday/models";
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const SECTION_FILE: Record<ModelSection, string> = {
  chat: `${MODELS}/ChatSection.tsx`,
  voice: `${MODELS}/VoiceSection.tsx`,
  local: `${MODELS}/LocalSection.tsx`,
  cloud: `${MODELS}/CloudSection.tsx`,
  limits: `${MODELS}/LimitsSection.tsx`,
};
const ROUTE = `${MODELS}/ModelsPage.tsx`;

/** The block ids a tab file maps to components: the keys of its blocks={{ ... }} object. */
function mappedBlockIds(section: ModelSection): string[] {
  const source = read(SECTION_FILE[section]);
  const start = source.indexOf("blocks={{");
  const end = source.indexOf("}}", start);
  const body = source.slice(start + "blocks={{".length, end);
  // A key sits at the start of a line inside the object, at depth zero of its value.
  const keys: string[] = [];
  let depth = 0;
  for (const line of body.split("\n")) {
    if (depth === 0) {
      const hit = /^\s*"?([a-z][a-z-]*)"?:/.exec(line);
      if (hit) keys.push(hit[1]!);
    }
    for (const ch of line) {
      if (ch === "(" || ch === "<") depth++;
      if (ch === ")" || ch === ">") depth--;
    }
    depth = Math.max(0, depth);
  }
  return keys;
}

describe("models areas: every block lives in exactly one tab", () => {
  it("renders every registry block of a tab in that tab's file, and nothing else", () => {
    for (const section of MODEL_SECTIONS) {
      const registered = MODEL_BLOCKS.filter((b) => b.section === section.key).map((b) => b.id);
      expect(mappedBlockIds(section.key).sort(), section.key).toEqual([...registered].sort());
    }
  });

  it("never lists a block id in two tabs", () => {
    const ids = MODEL_SECTIONS.flatMap((section) => mappedBlockIds(section.key));
    expect(new Set(ids).size).toBe(ids.length);
    const page = MODEL_PAGE_BLOCKS.map((b) => b.id);
    for (const id of page) expect(ids).not.toContain(id);
  });

  it("mounts each block component once across the tabs and the page shell", () => {
    const files = [ROUTE, ...Object.values(SECTION_FILE)];
    const seen = new Map<string, string>();
    for (const file of files) {
      // The SectionBody opening tag holds the whole blocks object, so it is cut off first.
      const source = read(file).replace(/<SectionBody[\s\S]*?blocks=\{\{/, "");
      for (const hit of source.matchAll(/<([A-Z][A-Za-z]+)\b([^>]*?)\/?>/g)) {
        const name = hit[1]!;
        if (
          [
            "SectionBody",
            "AppShell",
            "ModelsPageProvider",
            "ModelsPageView",
            "SectionPageTabs",
            "SectionPanel",
          ].includes(name)
        )
          continue;
        const variant = /\b(?:scope|group|section)="([a-z]+)"/.exec(hit[2] ?? "")?.[1] ?? "";
        const key = `${name}:${variant}`;
        expect(seen.get(key), `${key} is mounted in ${seen.get(key)} and ${file}`).toBeUndefined();
        seen.set(key, file);
      }
    }
    // The catalogue list is mounted twice, each with its own scope; the installed models have their own list.
    expect([...seen.keys()].filter((k) => k.startsWith("CatalogPanel:")).sort()).toEqual([
      "CatalogPanel:cloud",
      "CatalogPanel:local",
    ]);
    expect(seen.get("InstalledModels:")).toBe(SECTION_FILE.local);
    expect([...seen.keys()].filter((k) => k.startsWith("ProviderGroup:")).sort()).toEqual([
      "ProviderGroup:cloud",
      "ProviderGroup:local",
    ]);
  });

  it("has no placeholder left: every block of every tab is a real component", () => {
    const titles = new Map(MODEL_BLOCKS.map((b) => [b.id, b.title]));
    let placeholders = 0;
    for (const section of MODEL_SECTIONS) {
      for (const hit of read(SECTION_FILE[section.key]).matchAll(/<([A-Z][A-Za-z]+) \/>/g)) {
        const file = `${MODELS}/${hit[1]}.tsx`;
        let source: string;
        try {
          source = read(file);
        } catch {
          continue;
        }
        const placeholder = /<PlaceholderPanel\s+id="([^"]+)"\s+title="([^"]+)"/.exec(source);
        if (!placeholder) continue;
        placeholders++;
        expect(titles.get(placeholder[1]!), file).toBe(placeholder[2]);
        expect(MODEL_BLOCKS.find((b) => b.id === placeholder[1])?.section, file).toBe(section.key);
      }
    }
    expect(placeholders).toBe(0);
    expect(() => read(`${MODELS}/PlaceholderPanel.tsx`)).toThrow();
  });

  it("has a slot for the strip, the attention row and the activity log in the page shell", () => {
    const shell = read(ROUTE);
    expect(shell).toContain("<ModelsStrip />");
    expect(shell).toContain("<ModelsAttention />");
    expect(shell).toContain("<ActivityPopover />");
    expect(MODEL_PAGE_BLOCKS.map((b) => b.id)).toEqual(["strip", "attention", "activity"]);
  });

  it("offers Search online, Latest and AI refresh only where found models are shown", () => {
    const actions = read(`${MODELS}/blocks/CatalogSearchActions.tsx`);
    expect(actions).toContain('const online = scope === "local"');
    const buttons = actions.slice(actions.indexOf("{online ? (\n          <>"));
    for (const label of ["Search online", "Latest", "AI refresh"]) expect(buttons).toContain(label);
    // The found-online list is the only place those results show.
    expect(read(`${MODELS}/blocks/FoundOnline.tsx`)).toContain(
      'if (scope !== "local") return null;',
    );
  });

  it("registers one tab row with five tabs and the saved last tab", () => {
    expect(read(ROUTE).match(/<SectionPageTabs/g)).toHaveLength(1);
    expect(read(ROUTE)).toContain("address={MODELS_TABS}");
    const state = read(`${MODELS}/use-models-page.ts`);
    expect(state).toContain("writeSavedSection");
  });
});

/**
 * Every control of the nine-tab page, by what the owner sees: [label, file that holds it, component
 * the tab mounts when that is another file, tab, block]. "page" is the shell above the tabs.
 */
const HOMES: [string, string, string | null, ModelSection | "page", string][] = [
  ["Detect models", `${MODELS}/blocks/ModelsHeaderActions.tsx`, null, "page", "header"],
  ["Update all", `${MODELS}/blocks/ModelsHeaderActions.tsx`, null, "page", "header"],
  ["Check system", `${MODELS}/blocks/SystemSupport.tsx`, null, "local", "system"],
  [
    "Pause keeps the partial file",
    `${MODELS}/blocks/TransferQueue.tsx`,
    "ActivityPopover",
    "page",
    "activity",
  ],
  ["Cancel download", `${MODELS}/blocks/TransferQueue.tsx`, "ActivityPopover", "page", "activity"],
  ["Model activity log", `${MODELS}/blocks/ActivityLog.tsx`, "ActivityPopover", "page", "activity"],
  ["The model list could not refresh", ROUTE, null, "page", "error"],
  ["Device", `${MODELS}/blocks/SystemSupport.tsx`, null, "local", "system"],
  ["Check for update", `${MODELS}/LocalRunners.tsx`, null, "local", "engines"],
  ["Confirm install", `${MODELS}/LocalRunners.tsx`, null, "local", "engines"],
  ["Confirm start", `${MODELS}/LocalRunners.tsx`, null, "local", "engines"],
  ["Uninstall help", `${MODELS}/LocalRunners.tsx`, null, "local", "engines"],
  ["Curated library", `${MODELS}/LocalRunners.tsx`, null, "local", "engines"],
  ["Local model status", `${MODELS}/LocalRunners.tsx`, null, "local", "engines"],
  ["Local providers", `${MODELS}/blocks/ProviderGroup.tsx`, null, "local", "servers"],
  ["Check ComfyUI", `${MODELS}/ComfyPanel.tsx`, null, "local", "comfy"],
  ["Run workflow", `${MODELS}/ComfyPanel.tsx`, null, "local", "comfy"],
  ["Add your own model", `${MODELS}/ImportPanel.tsx`, null, "local", "import"],
  ["Choose model files", `${MODELS}/ImportPanel.tsx`, null, "local", "import"],
  ["Import model", `${MODELS}/ImportPanel.tsx`, null, "local", "import"],
  ["Remove imported model", `${MODELS}/local/ImportedRow.tsx`, "ImportPanel", "local", "import"],
  ["Benchmarks & comparison", `${MODELS}/blocks/Benchmarks.tsx`, null, "local", "bench"],
  ["Live Runtime", `${MODELS}/blocks/LiveRuntime.tsx`, null, "local", "runtime"],
  ["Unload", `${MODELS}/blocks/LiveRuntime.tsx`, null, "local", "runtime"],
  ["Search online", `${MODELS}/blocks/CatalogSearchActions.tsx`, "CatalogPanel", "local", "get"],
  ["Latest", `${MODELS}/blocks/CatalogSearchActions.tsx`, "CatalogPanel", "local", "get"],
  ["AI refresh", `${MODELS}/blocks/CatalogSearchActions.tsx`, "CatalogPanel", "local", "get"],
  [
    "Recommended for this PC",
    `${MODELS}/blocks/RecommendedModels.tsx`,
    "CatalogPanel",
    "local",
    "get",
  ],
  ["Bigger rigs", `${MODELS}/blocks/RecommendedModels.tsx`, "CatalogPanel", "local", "get"],
  ["Runs on this PC", `${MODELS}/blocks/CatalogFilters.tsx`, "CatalogPanel", "local", "get"],
  ["Official source", "src/lib/friday/model-row-data.ts", "CatalogPanel", "local", "get"],
  ["Master catalog", `${MODELS}/blocks/CatalogPanel.tsx`, null, "cloud", "browse"],
  ["Installed models", `${MODELS}/local/InstalledModels.tsx`, null, "local", "installed"],
  [
    '<InstallerFitPanel scope="modelEngines" />',
    `${MODELS}/LocalSection.tsx`,
    null,
    "local",
    "fit",
  ],
  ["Task routing", `${MODELS}/blocks/TaskRouting.tsx`, null, "chat", "jobs"],
  ["Parallel execution", `${MODELS}/blocks/MultiModelMode.tsx`, null, "chat", "multi"],
  ["Local answer strategy", `${MODELS}/blocks/MultiModelMode.tsx`, null, "chat", "multi"],
  ["Routing playground", `${MODELS}/blocks/RoutingPlayground.tsx`, null, "chat", "playground"],
  ["Dry run", `${MODELS}/blocks/RoutingPlayground.tsx`, null, "chat", "playground"],
  ["Reset all usage counts", `${MODELS}/UsageSpend.tsx`, null, "limits", "usage"],
  ["Send one test request", `${MODELS}/RouterHealth.tsx`, null, "chat", "health"],
  ["Re-read the voice state", `${MODELS}/VoiceStackLive.tsx`, null, "voice", "stack"],
  ["Check files", "src/components/friday/VoicePacksCard.tsx", "VoicePacksCard", "voice", "packs"],
  ["Install all", "src/components/friday/VoicePacksCard.tsx", "VoicePacksCard", "voice", "packs"],
  ["Free models", `${MODELS}/blocks/FreeModels.tsx`, null, "cloud", "free"],
  ["Refresh free list", `${MODELS}/blocks/FreeModels.tsx`, null, "cloud", "free"],
  ["Test my free models", `${MODELS}/blocks/FreeModels.tsx`, null, "cloud", "free"],
  ["Replace key", `${MODELS}/cloud/KeyCard.tsx`, "ProviderGroup", "cloud", "providers"],
  ["Edit allowlist", `${MODELS}/CloudModelsSummary.tsx`, "CloudAllowlist", "cloud", "allowlist"],
  ["FRIDAY Core (local brain engine)", `${MODELS}/local/CorePanel.tsx`, null, "local", "engines"],
  [
    "Benchmark engines",
    "src/components/friday/LlmEnginePanel.tsx",
    "LlmEnginePanel",
    "local",
    "engines",
  ],
  [
    "Answer with multiple models and reconcile",
    `${MODELS}/blocks/MultiModelMode.tsx`,
    null,
    "chat",
    "multi",
  ],
  ["Connect a cloud provider", `${MODELS}/ConnectPanel.tsx`, null, "cloud", "connect"],
  ["Select all free", `${MODELS}/CloudSelection.tsx`, null, "cloud", "allowlist"],
  ["Select all paid", `${MODELS}/CloudSelection.tsx`, null, "cloud", "allowlist"],
  ["Select both", `${MODELS}/CloudSelection.tsx`, null, "cloud", "allowlist"],
  ["Confirm paid", `${MODELS}/CloudSelection.tsx`, null, "cloud", "allowlist"],
  ["Save selection", `${MODELS}/CloudSelection.tsx`, null, "cloud", "allowlist"],
  ["Sync now", `${MODELS}/blocks/ProvidersToolbar.tsx`, "ProvidersToolbar", "cloud", "providers"],
  ["Heal", `${MODELS}/blocks/ProvidersToolbar.tsx`, "ProvidersToolbar", "cloud", "providers"],
  ["Health check", `${MODELS}/blocks/ProviderGroup.tsx`, "ProviderGroup", "cloud", "providers"],
  ["Treat key as free tier", `${MODELS}/ProviderUse.tsx`, "ProviderGroup", "cloud", "providers"],
  ["Mark this model free", `${MODELS}/ProviderUse.tsx`, "ProviderGroup", "cloud", "providers"],
  ["Pick model", `${MODELS}/ProviderUse.tsx`, "ProviderGroup", "cloud", "providers"],
  ["Test chat", `${MODELS}/ProviderUse.tsx`, "ProviderGroup", "cloud", "providers"],
  ["Test selected models", `${MODELS}/ProviderUse.tsx`, "ProviderGroup", "cloud", "providers"],
  ["Paid AI access", `${MODELS}/BillingPanel.tsx`, null, "limits", "billing"],
  ["Automatic paid routing", `${MODELS}/BillingPanel.tsx`, null, "limits", "billing"],
  ["Emergency kill switch", `${MODELS}/BillingPanel.tsx`, null, "limits", "billing"],
  ["Allow paid for 1 hour", `${MODELS}/BillingPanel.tsx`, null, "limits", "billing"],
  ["Revoke grant", `${MODELS}/BillingPanel.tsx`, null, "limits", "billing"],
  ["Refresh now", `${MODELS}/blocks/CatalogueStatus.tsx`, "CatalogueStatus", "limits", "proof"],
  [
    "Verify capabilities",
    `${MODELS}/blocks/CatalogueStatus.tsx`,
    "CatalogueStatus",
    "limits",
    "proof",
  ],
  [
    "Pricing evidence",
    `${MODELS}/blocks/CatalogueStatus.tsx`,
    "CatalogueStatus",
    "limits",
    "proof",
  ],
];

describe("models areas: every control of the old page has a home", () => {
  for (const [label, file, via, where, block] of HOMES) {
    it(`${label} is in ${where} / ${block}`, () => {
      expect(read(file), `${file} holds "${label}"`).toContain(label);
      const mount = via ?? path.basename(file).replace(/\.tsx$/, "");
      const host = where === "page" ? ROUTE : SECTION_FILE[where];
      const hostSource = read(host);
      // A component is mounted by its tab file, by the page shell, or by a wrapper in the same file.
      const mounted =
        hostSource.includes(`<${mount}`) ||
        (where === "page" && read(`${MODELS}/ActivityPopover.tsx`).includes(`<${mount}`)) ||
        file === host;
      expect(mounted, `${host} mounts ${mount}`).toBe(true);
      if (where !== "page") expect(mappedBlockIds(where)).toContain(block);
    });
  }
});
