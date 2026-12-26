/**
 * FRIDAY · capability marketplace.
 *
 * A real, installable catalog of capability packs for every tree (skills,
 * tools, agents, modules, plugins, workflows). Installing writes actual
 * folders + manifests into the selected FRIDAY workspace through the desktop
 * bridge, so the capability discovery layer, the skill runtime and the plugin
 * loader pick them up straight away — nothing here is decorative.
 *
 * Packs can also come from a local `.json` pack file or a remote URL, so the
 * catalog is extensible without shipping a new build.
 */
import { AGENT_BUILTIN, agentManifest } from "./marketplace-agents";
import { USAGE_REPORT } from "./marketplace-modules";
import { MARKET_SKILLS } from "./marketplace-skills";
import { MARKET_WORKFLOWS } from "./marketplace-workflows";
import { desktopApi, isDesktopApp, safeCall } from "./desktop";
import type { CapabilityTree } from "./capability-trees";

export type MarketRisk = "safe" | "write" | "exec";

export interface MarketPack {
  /** Folder name inside the tree segment; also the capability id suffix. */
  slug: string;
  tree: CapabilityTree;
  segment: string;
  name: string;
  description: string;
  category: string;
  version: string;
  author: string;
  permissions: string[];
  risk: MarketRisk;
  tags: string[];
  /** Declared inputs (skills) — surfaced in the UI and the skill manifest. */
  inputs?: string[];
  /** Real executable source for skills (ESM `run(input)`) and plugins (CJS). */
  code?: string;
  /** Extra manifest fields (schedules, steps, model hints…). */
  manifest?: Record<string, unknown>;
  /**
   * The item that ships with FRIDAY this entry is, of any kind (`tools/<category>/<toolkit>`, `plugins/installed/<slug>`,
   * `skills/…`, `agents/…`, `workflows/…`, `modules/…`), or one action of a toolkit (`…#action`). An old id that the item
   * took over works too. Installing it writes nothing; turning it on is the item's own switch.
   */
  builtin?: string;
}

export const capabilityId = (pack: MarketPack) => `${pack.tree}/${pack.segment}/${pack.slug}`;

/* ------------------------------------------------------------------- tools */

/**
 * A tool entry is one of FRIDAY's shipped toolkits (or one action of it): `builtin` names it, so the entry is a
 * switch in Tools, not a download. Entries that no toolkit really does are not listed.
 */
const tool = (
  slug: string,
  segment: string,
  name: string,
  description: string,
  permissions: string[],
  risk: MarketRisk,
  tags: string[],
  builtin: string,
): MarketPack => ({
  slug,
  tree: "tools",
  segment,
  name,
  description,
  category: segment,
  version: "1.0.0",
  author: "FRIDAY Marketplace",
  permissions,
  risk,
  tags,
  builtin,
});

const TOOLS: MarketPack[] = [
  tool(
    "fs-archive",
    "filesystem",
    "Archive & extract",
    "List, extract and create zip archives inside the FRIDAY folder.",
    ["fs.read", "fs.write"],
    "write",
    ["zip", "files"],
    "tools/filesystem/archives",
  ),
  tool(
    "fs-search",
    "filesystem",
    "Content search",
    "Search file names and contents across the FRIDAY folder.",
    ["fs.read"],
    "safe",
    ["search", "grep"],
    "tools/filesystem/files#search",
  ),
  tool(
    "port-scan",
    "network",
    "Port & service check",
    "Check whether TCP ports of a machine you own answer (connect only, at most 64 ports).",
    ["network"],
    "exec",
    ["network", "diagnostics"],
    "tools/network/network-doctor#port_check",
  ),
  tool(
    "dns-lookup",
    "network",
    "DNS lookup",
    "Resolve a hostname to its addresses.",
    ["network"],
    "safe",
    ["dns", "network"],
    "tools/network/network-doctor#dns",
  ),
  tool(
    "browser-capture",
    "browser",
    "Page capture",
    "Open a page in FRIDAY's browser, read its text and take a screenshot.",
    ["network"],
    "safe",
    ["browser", "capture"],
    "tools/browser/browser-pilot",
  ),
  tool(
    "browser-forms",
    "browser",
    "Form automation",
    "Click, type into and submit a web form in FRIDAY's browser; asks every time.",
    ["network"],
    "exec",
    ["automation", "browser"],
    "tools/browser/browser-pilot#interact",
  ),
  tool(
    "clipboard",
    "system",
    "Clipboard manager",
    "Read and write the clipboard and keep a clipboard history; asks every time.",
    ["system.read", "system.write"],
    "write",
    ["clipboard", "windows"],
    "tools/automation/clipboard-manager",
  ),
  tool(
    "window-control",
    "system",
    "Window control",
    "List, start, focus and close application windows; asks every time.",
    ["process.exec"],
    "exec",
    ["windows", "automation"],
    "tools/applications/apps-windows",
  ),
  tool(
    "ocr-reader",
    "applications",
    "Screen OCR",
    "Read the text on the screen; asks every time.",
    ["screen.read"],
    "exec",
    ["ocr", "vision"],
    "tools/automation/desktop-control#read_screen_text",
  ),
  tool(
    "office-docs",
    "applications",
    "Office documents",
    "Read PDF, Word, Excel and CSV files; make documents and merge, split or clean them.",
    ["fs.read", "fs.write"],
    "write",
    ["office", "documents"],
    "tools/documents/documents",
  ),
  tool(
    "db-console",
    "developer",
    "Database console",
    "Run one read-only SELECT on a SQLite file.",
    ["fs.read"],
    "safe",
    ["sql", "database"],
    "tools/data/data-toolkit#sqlite_query",
  ),
  tool(
    "test-runner",
    "developer",
    "Test runner",
    "Run a project's tests; asks every time.",
    ["process.exec"],
    "exec",
    ["tests", "ci"],
    "tools/developer/dev-runner#run_tests",
  ),
  tool(
    "package-manager",
    "developer",
    "Package manager",
    "List, show and install pip and npm packages; installing asks first.",
    ["process.exec"],
    "exec",
    ["packages", "install"],
    "tools/developer/dev-runner",
  ),
];

/* ------------------------------------------------------------------ agents */

const agent = (
  slug: string,
  name: string,
  description: string,
  permissions: string[],
  risk: MarketRisk,
  tags: string[],
  manifest: Record<string, unknown>,
): MarketPack => ({
  slug,
  tree: "agents",
  segment: "installed",
  name,
  description,
  category: "agent",
  version: "1.0.0",
  author: "FRIDAY Marketplace",
  permissions,
  risk,
  tags,
  manifest: agentManifest(slug, manifest),
  ...(AGENT_BUILTIN[slug] ? { builtin: AGENT_BUILTIN[slug] } : {}),
});

const AGENTS: MarketPack[] = [
  agent(
    "research-agent",
    "Research agent",
    "Searches the web, reads sources and returns a cited briefing.",
    ["web.access"],
    "safe",
    ["research", "web"],
    { role: "researcher", skills: ["web.search", "web.read", "text.summarise"] },
  ),
  agent(
    "coder-agent",
    "Coding agent",
    "Writes, refactors and reviews code in the sandbox before applying it.",
    ["fs.read", "fs.write", "sandbox.exec"],
    "exec",
    ["code", "developer"],
    { role: "coder", skills: ["code.review", "code.scaffold", "sandbox.run"] },
  ),
  agent(
    "reviewer-agent",
    "Review agent",
    "Second-opinion reviewer that checks diffs before they are applied.",
    ["fs.read"],
    "safe",
    ["review", "quality"],
    { role: "reviewer", skills: ["code.review"] },
  ),
  agent(
    "test-agent",
    "QA agent",
    "Runs test suites, triages failures and reports regressions.",
    ["sandbox.exec"],
    "exec",
    ["tests", "qa"],
    { role: "qa", skills: ["sandbox.run"] },
  ),
  agent(
    "ops-agent",
    "System ops agent",
    "Watches machine health, disk and services and repairs common faults.",
    ["system.read", "system.write"],
    "exec",
    ["system", "ops"],
    { role: "ops", skills: ["system.report", "system.disk-usage"] },
  ),
  agent(
    "security-agent",
    "Security agent",
    "Scans for exposed secrets, risky permissions and unsafe packages.",
    ["fs.read"],
    "safe",
    ["security", "audit"],
    { role: "security", skills: ["code.review", "code.dependency-audit"] },
  ),
  agent(
    "data-agent",
    "Data agent",
    "Cleans, joins and summarises datasets and produces charts.",
    ["fs.read", "fs.write"],
    "write",
    ["data", "analysis"],
    { role: "analyst", skills: ["csv.parse", "data.stats"] },
  ),
  agent(
    "writer-agent",
    "Writing agent",
    "Drafts documentation, changelogs and release notes.",
    ["fs.write"],
    "write",
    ["writing", "docs"],
    { role: "writer", skills: ["docs.markdown-outline", "docs.changelog"] },
  ),
  agent(
    "planner-agent",
    "Planner agent",
    "Breaks goals into ordered, verifiable steps with owners.",
    [],
    "safe",
    ["planning", "brain"],
    { role: "planner", skills: ["time.schedule-plan"] },
  ),
  agent(
    "inbox-agent",
    "Inbox agent",
    "Triages notifications and surfaces only what needs a decision.",
    [],
    "safe",
    ["productivity"],
    { role: "triage", skills: ["memory.digest"] },
  ),
  agent(
    "monitor-agent",
    "Monitor agent",
    "Keeps watch on URLs, feeds and folders and reports changes.",
    ["web.access", "fs.read"],
    "safe",
    ["monitor"],
    { role: "monitor", skills: ["web.rss", "net.latency"] },
  ),
  agent(
    "desktop-agent",
    "Desktop agent",
    "Controls windows, apps and files on Windows on request.",
    ["system.write"],
    "exec",
    ["windows", "automation"],
    { role: "desktop", skills: ["file.organise"] },
  ),
  agent(
    "finance-agent",
    "Finance agent",
    "Tracks spend, parses statements and builds monthly summaries.",
    ["fs.read"],
    "safe",
    ["finance"],
    { role: "finance", skills: ["csv.parse", "data.stats"] },
  ),
  agent(
    "learning-agent",
    "Learning agent",
    "Studies FRIDAY's own logs and proposes concrete improvements.",
    ["fs.read"],
    "safe",
    ["self", "learning"],
    { role: "learner", skills: ["text.keywords", "memory.digest"] },
  ),
  agent(
    "market-data-agent",
    "Market data agent",
    "Fetches and normalizes quote data for watched symbols through existing web/http/data skills. Read/analysis only — no broker login or order placement.",
    ["web.access"],
    "safe",
    ["trading", "markets"],
    {
      role: "market-data",
      skills: ["web.api-probe", "web.readable", "csv.parse", "json.transform"],
    },
  ),
  agent(
    "technical-analysis-agent",
    "Technical analysis agent",
    "Computes indicators and trend signals from fetched price data. Analysis only — does not place trades.",
    ["fs.read"],
    "safe",
    ["trading", "analysis"],
    { role: "technical-analysis", skills: ["data.stats", "csv.parse", "json.transform"] },
  ),
  agent(
    "portfolio-risk-agent",
    "Portfolio risk agent",
    "Tracks position sizing, exposure and drawdown limits and flags breaches. Never places trades itself.",
    ["fs.read"],
    "write",
    ["trading", "risk"],
    { role: "portfolio-risk", skills: ["data.stats", "csv.parse", "money.split"] },
  ),
  agent(
    "trade-signal-agent",
    "Trade signal agent",
    "Combines market-data and technical-analysis output into a plain-English signal with confidence and rationale. Output only — no execution.",
    ["fs.read"],
    "safe",
    ["trading", "signals"],
    { role: "trade-signal", skills: ["data.stats", "text.summarise"] },
  ),
  agent(
    "tender-discovery-agent",
    "Tender discovery agent",
    "Searches an owner-configured list of government/e-procurement portals (GeM, CPPP, state portals — not hardcoded to one site) for tenders matching saved trade, category and location filters.",
    ["web.access"],
    "safe",
    ["construction", "tenders"],
    { role: "tender-discovery", skills: ["web.readable", "web.extract-links", "web.api-probe"] },
  ),
  agent(
    "tender-analysis-agent",
    "Tender analysis agent",
    "Extracts scope, eligibility, BOQ items, deadlines and compliance requirements from a tender document using the existing tender reader.",
    ["fs.read"],
    "safe",
    ["construction", "tenders"],
    {
      role: "tender-analysis",
      skills: ["tender.read", "docs.extract", "csv.parse", "text.summarise"],
    },
  ),
  agent(
    "bid-planning-agent",
    "Bid planning agent",
    "Turns an analyzed tender into an ordered task list with owners and deadlines. Reuses the planner-agent skill rather than a second planner.",
    [],
    "safe",
    ["construction", "tenders", "planning"],
    { role: "bid-planner", skills: ["time.schedule-plan", "plan.breakdown"] },
  ),
  agent(
    "go-no-go-agent",
    "Go / no-go agent",
    "Scores a tender's fit (eligibility, win-probability and expected value) and recommends bid or skip with the reasoning shown.",
    ["fs.read"],
    "safe",
    ["construction", "tenders"],
    { role: "go-no-go", skills: ["data.stats", "text.summarise"] },
  ),
  agent(
    "compliance-checklist-agent",
    "Compliance checklist agent",
    "Builds and tracks the submission checklist against the tender's stated requirements.",
    ["fs.read", "fs.write"],
    "write",
    ["construction", "tenders"],
    { role: "compliance-checklist", skills: ["text.action-items", "plan.breakdown"] },
  ),
  agent(
    "recon-agent",
    "Recon agent",
    "Read-only attack-surface discovery (DNS, open ports, exposed endpoints) for a target the owner explicitly names as theirs. Only runs against owner-authorized targets.",
    ["web.access", "sandbox.exec"],
    "exec",
    ["security"],
    { role: "recon", skills: ["dns-lookup", "port-scan", "web.api-probe", "net.latency"] },
  ),
  agent(
    "vulnerability-scan-agent",
    "Vulnerability scan agent",
    "Runs signature and known-CVE checks against a named target or codebase and reports findings. Never auto-exploits. Only runs against owner-authorized targets.",
    ["fs.read", "sandbox.exec"],
    "exec",
    ["security"],
    {
      role: "vulnerability-scan",
      skills: ["code.dependency-audit", "code.review", "web.api-probe"],
    },
  ),
  agent(
    "pentest-report-agent",
    "Pentest report agent",
    "Turns raw findings into a scored (CVSS-style), prioritized report with remediation guidance. Only runs against owner-authorized targets.",
    ["fs.read"],
    "write",
    ["security"],
    { role: "pentest-report", skills: ["docs.markdown-outline", "text.summarise", "code.review"] },
  ),
  agent(
    "site-uptime-agent",
    "Site uptime agent",
    "Checks owner-configured URLs for uptime and TLS expiry using the same watch skills as the monitor agent. Only runs against owner-authorized targets.",
    ["web.access"],
    "safe",
    ["security", "monitor"],
    { role: "site-uptime", skills: ["net.latency", "web.readable"] },
  ),
  agent(
    "website-watch-agent",
    "Website watch agent",
    "Watches owner-configured URLs for uptime, TLS expiry and unexpected content changes. Reuses the monitor-agent watch skills — not a second polling engine. Only runs against owner-authorized targets.",
    ["web.access", "fs.read"],
    "safe",
    ["security", "monitor"],
    { role: "website-watch", skills: ["web.rss", "net.latency", "web.readable", "text.diff"] },
  ),
  agent(
    "osint-agent",
    "OSINT agent",
    "Gathers public information on a named topic or entity from the existing web-search and readable-page skills only.",
    ["web.access"],
    "safe",
    ["research"],
    { role: "osint", skills: ["web.search", "web.read", "web.readable", "text.summarise"] },
  ),
  agent(
    "fact-check-agent",
    "Fact-check agent",
    "Cross-checks a claim against multiple fetched sources and reports agreement or disagreement.",
    ["web.access"],
    "safe",
    ["research"],
    { role: "fact-check", skills: ["web.readable", "text.diff", "text.summarise"] },
  ),
  agent(
    "competitor-watch-agent",
    "Competitor watch agent",
    "Tracks named competitors' public pages and pricing for changes using the same watch skills as website-watch-agent.",
    ["web.access"],
    "safe",
    ["research"],
    { role: "competitor-watch", skills: ["web.rss", "net.latency", "web.readable", "text.diff"] },
  ),
];

/* ----------------------------------------------------------------- modules */

/** A module entry that one of FRIDAY's shipped toolkits already does: `builtin` names it, nothing is written. */
const moduleInTools = (
  slug: string,
  segment: string,
  name: string,
  description: string,
  risk: MarketRisk,
  tags: string[],
  builtin: string,
): MarketPack => ({
  slug,
  tree: "modules",
  segment,
  name,
  description,
  category: segment,
  version: "1.0.0",
  author: "FRIDAY Marketplace",
  permissions: [],
  risk,
  tags,
  builtin,
});

const MODULES: MarketPack[] = [
  moduleInTools(
    "rag-index",
    "ai",
    "Search inside documents",
    "Find words inside your notes, PDFs and documents on this PC.",
    "safe",
    ["documents", "search"],
    "tools/filesystem/pc-search#find_content",
  ),
  moduleInTools(
    "vision-captioner",
    "ai",
    "Read a picture",
    "Reads the text in a photo or a screenshot on this PC.",
    "safe",
    ["image", "ocr"],
    "tools/media/image-studio#ocr",
  ),
  moduleInTools(
    "speech-notes",
    "ai",
    "Speech notes",
    "Turns a recording into text on this PC.",
    "safe",
    ["voice", "transcribe"],
    "tools/media/media-studio#transcribe",
  ),
  moduleInTools(
    "prompt-library",
    "ai",
    "Saved texts and prompts",
    "Keeps texts and prompts you use often, with blanks to fill in.",
    "write",
    ["prompts", "snippets"],
    "tools/productivity/snippets",
  ),
  moduleInTools(
    "startup-manager",
    "system",
    "Startup manager",
    "Shows and changes what starts with Windows.",
    "exec",
    ["windows", "startup"],
    "tools/system/task-manager",
  ),
  moduleInTools(
    "power-profiles",
    "system",
    "Power profiles",
    "Shows the Windows power plans and switches between them.",
    "write",
    ["windows", "power"],
    "tools/system/windows-settings",
  ),
  moduleInTools(
    "backup-vault",
    "system",
    "Backup vault",
    "Backs up a folder, keeps the history and checks the copies.",
    "write",
    ["backup", "files"],
    "tools/filesystem/backup-sync",
  ),
  moduleInTools(
    "hotkeys",
    "automation",
    "Work setups",
    "Opens the programs, folders and pages of one piece of work together, by its name.",
    "exec",
    ["shortcuts", "windows"],
    "tools/applications/work-setups",
  ),
  moduleInTools(
    "routine-engine",
    "automation",
    "Routines",
    "Runs a program at a set time with the Windows task scheduler.",
    "exec",
    ["schedule", "automation"],
    "tools/system/task-scheduler",
  ),
  moduleInTools(
    "mail-bridge",
    "communication",
    "Mail writer",
    "Writes a mail and opens it in your own mail program. It never sends one.",
    "write",
    ["mail", "draft"],
    "tools/productivity/language-studio",
  ),
  moduleInTools(
    "calendar-sync",
    "communication",
    "Calendar reader",
    "Reads a calendar file (.ics) and lists what is coming.",
    "safe",
    ["calendar", "ics"],
    "tools/time/reminders#read_ics",
  ),
  moduleInTools(
    "chat-bridge",
    "communication",
    "Message drafts",
    "Prepares a WhatsApp message, an SMS or a mail to a contact. You press send.",
    "write",
    ["chat", "contacts"],
    "tools/productivity/contacts",
  ),
  moduleInTools(
    "git-ops",
    "developer",
    "Git operations",
    "Status, differences, history and guarded commits of a project.",
    "exec",
    ["git", "code"],
    "tools/developer/git-code",
  ),
  moduleInTools(
    "ci-watch",
    "developer",
    "CI watcher",
    "Lists the latest workflow runs of a GitHub project.",
    "safe",
    ["ci", "github"],
    "tools/developer/github#runs",
  ),
  moduleInTools(
    "api-mock",
    "developer",
    "API tester",
    "Sends a request to an API, keeps it in a collection and runs it again.",
    "write",
    ["api", "http"],
    "tools/data/http-client",
  ),
  moduleInTools(
    "theme-packs",
    "ui",
    "Light and dark Windows",
    "Switches Windows between its light and dark colours.",
    "write",
    ["ui", "theme"],
    "tools/system/windows-settings#set_theme",
  ),
  moduleInTools(
    "dashboard-widgets",
    "ui",
    "Charts and maps",
    "Draws a chart, a flowchart or a mind map from your numbers and words.",
    "safe",
    ["ui", "charts"],
    "tools/data/charts",
  ),
];

/* ----------------------------------------------------------------- plugins */

/** A plugin entry that one of FRIDAY's shipped toolkits already does better: `builtin` names it, nothing is written. */
const pluginInTools = (
  slug: string,
  name: string,
  description: string,
  tags: string[],
  builtin: string,
): MarketPack => ({
  slug,
  tree: "plugins",
  segment: "installed",
  name,
  description,
  category: "plugin",
  version: "1.0.0",
  author: "FRIDAY Marketplace",
  permissions: [],
  risk: "safe",
  tags,
  builtin,
});

/** A real plugin: its plugin.json (`manifest`) and its index.cjs (`code`), for the host in electron/plugins.cjs. */
const plugin = (
  slug: string,
  name: string,
  description: string,
  permissions: string[],
  risk: MarketRisk,
  tags: string[],
  manifest: Record<string, unknown>,
  code: string,
): MarketPack => ({
  slug,
  tree: "plugins",
  segment: "installed",
  name,
  description,
  category: "plugin",
  version: "2.0.0",
  author: "FRIDAY Marketplace",
  permissions,
  risk,
  tags,
  manifest: { api: 2, entry: "index.cjs", ...manifest },
  code,
});

const PLUGINS: MarketPack[] = [
  plugin(
    "notify-webhook",
    "Webhook notifier",
    "Sends a message to your own webhook (Slack, Discord or any https address), when you ask or when a workflow fails.",
    ["network"],
    "write",
    ["notify", "integration"],
    {
      hooks: [{ hook: "on-workflow-run", when: { onlyOnError: true } }],
      settings: {
        address: { type: "text", label: "Webhook address", help: "It must start with https://" },
        failures: { type: "boolean", label: "Tell me when a workflow fails", default: false },
      },
      tools: [
        {
          name: "send",
          summary: "Send a short message to the webhook",
          risk: "write",
          approvalPrompt: "Send “{text}” to your webhook?",
          params: {
            type: "object",
            additionalProperties: false,
            required: ["text"],
            properties: { text: { type: "string", maxLength: 1500, description: "The message." } },
          },
          example: { text: "Hello from FRIDAY" },
          phrases: [
            "send {text} to my webhook",
            "webhook par {text} bhejo",
            "मेरे वेबहुक पर {text} भेजो",
          ],
          keywords: ["webhook", "slack", "discord", "notify"],
        },
      ],
      selfTest: { export: "selfTest", input: {} },
    },
    `"use strict";

/** The address the owner saved, or why there is nowhere to send to. */
function target(settings) {
  const address = String(settings.address || "").trim();
  if (!address)
    return { ok: false, needsSecret: true, error: "Save your webhook address in the settings of this plugin first." };
  let url;
  try {
    url = new URL(address);
  } catch {
    return { ok: false, error: "That webhook address is not a web address." };
  }
  if (url.protocol !== "https:") return { ok: false, error: "A webhook address must start with https://" };
  return { ok: true, url };
}

/** Slack reads "text", Discord reads "content"; each ignores the other's field. */
const bodyOf = (text) => JSON.stringify({ text, content: text });

async function send(text, settings) {
  const words = String(text || "").trim().slice(0, 1500);
  if (!words) return { ok: false, error: "Say what to send." };
  const to = target(settings);
  if (!to.ok) return to;
  try {
    const answer = await fetch(to.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bodyOf(words),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    return answer.ok
      ? { ok: true, sent: true, host: to.url.host, status: answer.status }
      : { ok: false, error: to.url.host + " answered " + answer.status + ", so the message was not taken." };
  } catch (error) {
    return { ok: false, offline: true, error: "The webhook could not be reached: " + String(error.message || error) };
  }
}

module.exports = {
  register(ctx) {
    ctx.tools.register("send", (args, now) => send(args.text, now.settings));
  },
  "on-workflow-run": async (event, ctx) => {
    if (!ctx.settings.failures) return { ok: true, sent: false };
    const failed = event.batch.filter((run) => run.ok === false);
    if (!failed.length) return { ok: true, sent: false };
    const names = [...new Set(failed.map((run) => String(run.id).split("/").pop()))].slice(0, 5);
    return send("FRIDAY: " + failed.length + " workflow run(s) failed: " + names.join(", "), ctx.settings);
  },
  selfTest: () => ({
    ok:
      target({}).needsSecret === true &&
      target({ address: "http://example.com" }).ok === false &&
      target({ address: "https://example.com/hook" }).ok === true &&
      JSON.parse(bodyOf("a")).content === "a",
  }),
};
`,
  ),
  plugin(
    "template-kit",
    "Saved templates",
    "Keeps your own {{variable}} templates for mails, reports and prompts, and fills them by name.",
    [],
    "safe",
    ["templates", "prompts"],
    {
      tools: [
        {
          name: "save",
          summary: "Save a template under a name",
          risk: "safe",
          params: {
            type: "object",
            additionalProperties: false,
            required: ["name", "text"],
            properties: {
              name: { type: "string", maxLength: 60, description: "What to call it." },
              text: {
                type: "string",
                maxLength: 20000,
                description: "The template, with {{variable}} where a value goes.",
              },
            },
          },
          example: { name: "rent mail", text: "Dear {{name}}, the rent for {{month}} is paid." },
          phrases: ["save this template as {name}", "is template ko {name} naam se save karo"],
          keywords: ["template", "save"],
        },
        {
          name: "fill",
          summary: "Fill a saved template with values",
          risk: "safe",
          params: {
            type: "object",
            additionalProperties: false,
            required: ["name"],
            properties: {
              name: { type: "string", maxLength: 60, description: "The saved template." },
              values: { type: "object", description: "A value for each variable." },
            },
          },
          example: { name: "rent mail", values: { name: "Asha", month: "June" } },
          phrases: ["fill my {name} template", "{name} template bhar do"],
          keywords: ["template", "fill"],
        },
        {
          name: "list",
          summary: "Show the saved templates and their variables",
          risk: "safe",
          params: { type: "object", additionalProperties: false, properties: {} },
          example: {},
          phrases: ["show my templates", "mere templates dikhao", "मेरे टेम्पलेट दिखाओ"],
          keywords: ["template", "list"],
        },
      ],
    },
    `"use strict";

const SLOT = /{{\\s*([\\w.]+)\\s*}}/g;
const slotsOf = (text) => [...new Set([...String(text).matchAll(SLOT)].map((hit) => hit[1]))];
const keyOf = (name) => String(name || "").trim().toLowerCase();
const valueAt = (values, path) =>
  path.split(".").reduce((at, key) => (at == null || !Object.hasOwn(Object(at), key) ? undefined : at[key]), values);

module.exports = {
  register(ctx) {
    const { storage } = ctx.friday;
    ctx.tools.register("save", async ({ name, text }) => {
      if (!keyOf(name)) return { ok: false, error: "Give the template a name." };
      const saved = await storage.set(keyOf(name), { name: String(name).trim(), text: String(text) });
      return saved.ok ? { ok: true, name, variables: slotsOf(text) } : saved;
    });
    ctx.tools.register("fill", async ({ name, values = {} }) => {
      const { value } = await storage.get(keyOf(name));
      if (!value) return { ok: false, error: "There is no saved template called " + name + "." };
      const missing = [];
      const text = value.text.replace(SLOT, (slot, path) => {
        const found = valueAt(values, path);
        if (found === undefined || found === null) {
          missing.push(path);
          return slot;
        }
        return String(found);
      });
      return { ok: true, text, missing: [...new Set(missing)] };
    });
    ctx.tools.register("list", async () => {
      const { keys } = await storage.keys();
      const templates = [];
      for (const key of keys) {
        const { value } = await storage.get(key);
        if (value) templates.push({ name: value.name, variables: slotsOf(value.text) });
      }
      return { ok: true, count: templates.length, templates };
    });
  },
};
`,
  ),
  pluginInTools(
    "uuid-kit",
    "UUID & random numbers",
    "Makes a UUID or a random number.",
    ["ids", "developer"],
    "tools/math/calc-time#random",
  ),
  pluginInTools(
    "hash-kit",
    "Hash kit",
    "sha256 and other hashes of a text.",
    ["crypto", "developer"],
    "tools/text/text-toolkit#hash",
  ),
  pluginInTools(
    "json-tools",
    "JSON toolkit",
    "Checks, formats and queries JSON.",
    ["json", "developer"],
    "tools/data/data-toolkit#json",
  ),
  pluginInTools(
    "text-tools",
    "Text toolkit",
    "Case, slugs, differences, counts and more for any text.",
    ["text"],
    "tools/text/text-toolkit",
  ),
  pluginInTools(
    "time-tools",
    "Time & timezone kit",
    "Dates in any timezone, and the time between two moments.",
    ["time"],
    "tools/math/calc-time",
  ),
  pluginInTools(
    "math-kit",
    "Math & units",
    "Safe calculation, statistics and unit conversion.",
    ["math", "units"],
    "tools/math/math-units",
  ),
  pluginInTools(
    "qr-kit",
    "QR codes",
    "QR codes for links, Wi-Fi, contacts and UPI.",
    ["qr", "utility"],
    "tools/data/generators#qr",
  ),
  pluginInTools(
    "csv-report",
    "CSV reports",
    "Turns a sheet into a CSV file.",
    ["csv", "reports"],
    "tools/documents/spreadsheets#to_csv",
  ),
  pluginInTools(
    "env-doctor",
    "Environment report",
    "Versions, platform and environment details for troubleshooting.",
    ["diagnostics"],
    "tools/system/system-monitor#env_report",
  ),
  pluginInTools(
    "password-kit",
    "Password & passphrase kit",
    "Strong passwords and passphrases.",
    ["security"],
    "tools/data/generators#password",
  ),
  pluginInTools(
    "color-kit",
    "Colour kit",
    "Converts colours and checks their contrast.",
    ["design", "ui"],
    "tools/data/generators#color",
  ),
];

/* --------------------------------------------------------------- workflows */

/* ------------------------------------------------------- extended catalog */
// Second wave of packs. Kept in their own arrays so the original sets stay
// untouched; they merge into the one canonical catalog below.

const EXTRA_TOOLS: MarketPack[] = [
  tool(
    "pdf-extract",
    "developer",
    "PDF text extractor",
    "Pull the text out of local PDF documents.",
    ["fs.read"],
    "safe",
    ["pdf", "documents"],
    "tools/documents/documents#pdf_text",
  ),
  tool(
    "audio-transcribe",
    "system",
    "Audio transcriber",
    "Transcribe local audio or video with the on-device speech engine.",
    ["fs.read"],
    "safe",
    ["speech", "notes"],
    "tools/media/media-studio#transcribe",
  ),
  tool(
    "calendar-ics",
    "automation",
    "Calendar (ICS)",
    "Read the events of an .ics calendar and keep reminders on the desk.",
    ["fs.read", "fs.write"],
    "write",
    ["calendar", "productivity"],
    "tools/time/reminders",
  ),
  tool(
    "screenshot-capture",
    "system",
    "Screenshot capture",
    "Capture the screen; asks every time.",
    ["screen.read"],
    "write",
    ["screen", "vision"],
    "tools/media/media-studio#screen_capture",
  ),
];

const EXTRA_AGENTS: MarketPack[] = [
  agent(
    "memory-curator",
    "Memory curator",
    "Prunes, merges and promotes FRIDAY's memories so recall stays sharp.",
    ["fs.read", "fs.write"],
    "write",
    ["self", "memory"],
    { role: "memory", skills: ["memory.digest", "text.keywords"] },
  ),
  agent(
    "scheduler-agent",
    "Scheduler agent",
    "Owns FRIDAY's schedule: reminders, recurring jobs and time blocks.",
    ["fs.read", "fs.write"],
    "write",
    ["time", "productivity"],
    { role: "scheduler", skills: ["time.schedule-plan", "plan.breakdown"] },
  ),
  agent(
    "translator-agent",
    "Translator agent",
    "Translates between Hindi, Hinglish and English keeping tone intact.",
    [],
    "safe",
    ["language", "hindi"],
    { role: "translator", skills: ["text.translate-prep", "text.rewrite"] },
  ),
  agent(
    "support-agent",
    "Support agent",
    "Answers questions from your own documents with citations.",
    ["fs.read"],
    "safe",
    ["rag", "docs"],
    { role: "support", skills: ["web.readable", "text.summarise"] },
  ),
  agent(
    "cleanup-agent",
    "Cleanup agent",
    "Keeps downloads, temp folders and duplicates under control.",
    ["fs.read", "fs.write"],
    "write",
    ["files", "maintenance"],
    { role: "cleanup", skills: ["files.find-duplicates", "files.tree"] },
  ),
  agent(
    "desk-agent",
    "Personal desk agent",
    "Tracks tasks, reminders and notes through FRIDAY memory and the persisted desk.",
    ["fs.read", "fs.write"],
    "write",
    ["productivity", "tasks"],
    { role: "desk", skills: ["desk.tasks", "desk.notes", "desk.summary"] },
  ),
  agent(
    "hisab-agent",
    "Hisab kitab agent",
    "Imports real statements, categorises them and reports stored profit and loss.",
    ["fs.read"],
    "safe",
    ["finance", "bookkeeping"],
    { role: "bookkeeping", skills: ["hisab.import", "hisab.report", "docs.extract"] },
  ),
  agent(
    "tender-agent",
    "Tender reader agent",
    "Quotes stated tender/RFP clauses and flags gaps instead of guessing.",
    ["fs.read"],
    "safe",
    ["tender", "rfp"],
    { role: "tender", skills: ["tender.read", "docs.extract"] },
  ),
];

const EXTRA_MODULES: MarketPack[] = [
  moduleInTools(
    "voice-profiles",
    "ai",
    "Speak to a file",
    "Turns a text into a spoken audio file with FRIDAY's voice.",
    "write",
    ["voice", "tts"],
    "tools/media/av-studio#speak_to_file",
  ),
  moduleInTools(
    "knowledge-sync",
    "ai",
    "Notes and memory",
    "Keeps notes and finds them again when they are needed.",
    "write",
    ["knowledge", "notes"],
    "tools/productivity/notes-memory",
  ),
  moduleInTools(
    "clipboard-history",
    "system",
    "Clipboard history",
    "Searchable history of what you copied, kept on this PC.",
    "write",
    ["clipboard", "windows"],
    "tools/automation/clipboard-manager#history",
  ),
  moduleInTools(
    "focus-mode",
    "ui",
    "Focus timer",
    "A work and break timer for focused work.",
    "safe",
    ["productivity", "timer"],
    "tools/time/timers#pomodoro",
  ),
  USAGE_REPORT,
];

const EXTRA_PLUGINS: MarketPack[] = [
  pluginInTools(
    "markdown-kit",
    "Markdown to plain text",
    "Takes the markup out of a text.",
    ["markdown", "docs"],
    "tools/text/text-toolkit#strip",
  ),
  pluginInTools(
    "currency-kit",
    "Currency converter",
    "Amounts in rupees and other currencies, with today's rates.",
    ["finance", "format"],
    "tools/math/math-units#currency",
  ),
  pluginInTools(
    "regex-kit",
    "Regex workbench",
    "Tests a pattern, lists its matches and explains it.",
    ["developer", "text"],
    "tools/data/regex-lab",
  ),
  pluginInTools(
    "encoding-kit",
    "Encoding kit",
    "Base64, URL, hex and token decoding.",
    ["developer", "encoding"],
    "tools/text/text-toolkit#decode",
  ),
  pluginInTools(
    "sysinfo-kit",
    "System snapshot",
    "Load, memory, disks and uptime in one look.",
    ["system", "diagnostics"],
    "tools/system/system-monitor#overview",
  ),
];

/** Every pack in the shipped marketplace catalog. */
export const MARKET_PACKS: MarketPack[] = [
  ...MARKET_SKILLS,
  ...TOOLS,
  ...EXTRA_TOOLS,
  ...AGENTS,
  ...EXTRA_AGENTS,
  ...MODULES,
  ...EXTRA_MODULES,
  ...PLUGINS,
  ...EXTRA_PLUGINS,
  ...MARKET_WORKFLOWS,
];

export const packsForTree = (tree: CapabilityTree) =>
  MARKET_PACKS.filter((pack) => pack.tree === tree);

export function searchPacks(tree: CapabilityTree, query: string, category?: string) {
  const q = query.trim().toLowerCase();
  return packsForTree(tree).filter((pack) => {
    if (category && category !== "all" && pack.category !== category) return false;
    if (!q) return true;
    return (
      pack.name.toLowerCase().includes(q) ||
      pack.description.toLowerCase().includes(q) ||
      pack.slug.includes(q) ||
      pack.tags.some((tag) => tag.includes(q))
    );
  });
}

export const categoriesForTree = (tree: CapabilityTree) => [
  "all",
  ...[...new Set(packsForTree(tree).map((pack) => pack.category))].sort(),
];

/* ------------------------------------------------------------------ bridge */

/**
 * Real outcome of the test-before-enable pass that runs in the main process
 * after every install: the pack only counts as enabled when it really ran
 * inside the sandbox. `guide` is the step-card shown when a dependency cannot
 * be installed automatically.
 */
export interface CapabilityGuide {
  kind: "step_card";
  title: string;
  reason: string;
  dependency: string;
  catalogId: string | null;
  url: string | null;
  steps: string[];
  retryable: boolean;
}

export interface CapabilityVerification {
  ok: boolean;
  id?: string;
  status?: "verified" | "failed" | "needs-manual-step" | "draft";
  mode?: string;
  error?: string;
  guide?: CapabilityGuide;
  installed?: string[];
  /** The pack has no code yet: it is kept, stays off, and was not tested. */
  draft?: boolean;
  /** It is on now. */
  enabled?: boolean;
  /** It passed its test and waits for the owner to turn it on, with the reason. */
  waiting?: boolean;
  reason?: string;
}

/** What a removal answers: whether what the item saved is still there, and the note that brings the item back. */
export interface CapabilityRemoval {
  ok: boolean;
  error?: string;
  dataKept?: boolean;
  undo?: { id: string; stamp: string };
}

/** What every import answers: what was written, how each pack's sandbox test really ended, and what was left out. */
export interface CapabilityInstallResult {
  ok: boolean;
  installed?: string[];
  error?: string;
  verification?: CapabilityVerification[];
  /** Files or packs that were not imported, each with its reason. */
  skipped?: { file: string; reason: string }[];
  /** Tools that were kept without code; they stay off until they have some. */
  drafts?: string[];
}

type InstallApi = {
  installCapability?: (pack: MarketPack) => Promise<{
    ok: boolean;
    id?: string;
    error?: string;
    exists?: boolean;
    verification?: CapabilityVerification;
  }>;
  verifyCapability?: (id: string) => Promise<CapabilityVerification>;
  uninstallCapability?: (
    id: string,
    options?: { data?: "keep" | "remove" },
  ) => Promise<CapabilityRemoval>;
  undoUninstallCapability?: (undo: { id: string; stamp: string }) => Promise<CapabilityRemoval>;
  installCapabilityFromUrl?: (
    url: string,
    tree?: CapabilityTree,
  ) => Promise<CapabilityInstallResult>;
  installCapabilityFromFile?: (tree?: CapabilityTree) => Promise<CapabilityInstallResult>;
  installCapabilityFromGithub?: (
    tree: CapabilityTree | undefined,
    url: string,
  ) => Promise<CapabilityInstallResult>;
  installSkillZip?: () => Promise<CapabilityInstallResult>;
  installSkillFolder?: () => Promise<CapabilityInstallResult>;
  installSkillGit?: (url: string) => Promise<CapabilityInstallResult>;
  installToolZip?: () => Promise<CapabilityInstallResult>;
  installToolFolder?: () => Promise<CapabilityInstallResult>;
  installToolGit?: (url: string) => Promise<CapabilityInstallResult>;
  installAgentZip?: () => Promise<CapabilityInstallResult>;
  installAgentFolder?: () => Promise<CapabilityInstallResult>;
  installAgentGit?: (url: string) => Promise<CapabilityInstallResult>;
  installModuleZip?: () => Promise<CapabilityInstallResult>;
  installModuleFolder?: () => Promise<CapabilityInstallResult>;
  installModuleGit?: (url: string) => Promise<CapabilityInstallResult>;
  installPluginZip?: () => Promise<CapabilityInstallResult>;
  installPluginFolder?: () => Promise<CapabilityInstallResult>;
  installPluginGit?: (url: string) => Promise<CapabilityInstallResult>;
  installWorkflowZip?: () => Promise<CapabilityInstallResult>;
  installWorkflowFolder?: () => Promise<CapabilityInstallResult>;
  installWorkflowGit?: (url: string) => Promise<CapabilityInstallResult>;
};

const api = () => desktopApi() as unknown as InstallApi | null;

const offline = { ok: false, error: "Installing capabilities needs the FRIDAY desktop app." };

export const marketplaceSupported = () => isDesktopApp();

/** An id of an item of any kind, or of one action of a toolkit. */
const BUILTIN_ID =
  /^(?:tools\/[a-z0-9-]+\/[a-z0-9-]+(?:#[a-z][a-z0-9_]*)?|(?:skills|plugins|agents|workflows|modules)\/[a-z0-9-]+(?:\/[a-z0-9._-]+)?)$/;

export async function installPack(pack: MarketPack): Promise<{
  ok: boolean;
  id?: string;
  builtin?: string;
  error?: string;
  /** The owner has one of this name and kept it as it was. */
  exists?: boolean;
  verification?: CapabilityVerification;
}> {
  // What ships is installed already: nothing is written, its own switch turns it on.
  if (pack.builtin && !BUILTIN_ID.test(pack.builtin))
    return { ok: false, error: `${pack.name} names nothing that ships with FRIDAY.` };
  if (pack.builtin) return { ok: true, builtin: pack.builtin, id: pack.builtin };
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall("capabilities:install", () => api()?.installCapability?.(pack) ?? null, {
      fallback: null,
    })) ?? { ok: false, error: "Install failed." }
  );
}

/**
 * Re-run the real sandbox smoke test for one installed capability — used by
 * the Retry action after the owner followed a manual dependency guide.
 */
export async function verifyCapability(id: string): Promise<CapabilityVerification> {
  if (!isDesktopApp()) return { ok: false, error: offline.error };
  return (
    (await safeCall(`capabilities:verify:${id}`, () => api()?.verifyCapability?.(id) ?? null, {
      fallback: null,
    })) ?? { ok: false, error: "Verification failed." }
  );
}

/** One honest sentence (plus manual steps) describing a verification result. */
export function describeVerification(result: CapabilityVerification): string {
  if (result.ok)
    return result.waiting
      ? result.reason || "Tested. It waits for you to turn it on."
      : result.enabled === false
        ? "Tested in the sandbox. It is off; turn it on when you want it."
        : "Tested in the sandbox and enabled.";
  if (result.draft || result.status === "draft")
    return result.error || "This tool has no code yet, so it was not tested and stays off.";
  if (result.guide)
    return [result.guide.reason, ...result.guide.steps.map((s, i) => `${i + 1}. ${s}`)].join("\n");
  return result.error || "The capability failed its sandbox test and stays disabled.";
}

/** `data` says what happens to what the item saved for the owner; without it main keeps its own rule for the kind. */
export async function uninstallPack(
  id: string,
  options: { data?: "keep" | "remove" } = {},
): Promise<CapabilityRemoval> {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      `capabilities:uninstall:${id}`,
      () => api()?.uninstallCapability?.(id, options) ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Uninstall failed." }
  );
}

/** Brings a removed item back with its switch, its check and its data (`undo` of a removal). */
export async function undoUninstall(undo: {
  id: string;
  stamp: string;
}): Promise<CapabilityRemoval> {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      `capabilities:undo-uninstall:${undo.id}`,
      () => api()?.undoUninstallCapability?.(undo) ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "It could not be brought back." }
  );
}

export async function installFromUrl(
  url: string,
  tree?: CapabilityTree,
): Promise<CapabilityInstallResult> {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      `capabilities:install-url:${url}`,
      () => api()?.installCapabilityFromUrl?.(url, tree) ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Download failed." }
  );
}

/**
 * Import a pack from a local manifest file. `tree` is the page the owner
 * imported from, so a manifest that omits its own `tree` still lands in the
 * right place — one import flow for skills, tools, modules, workflows,
 * plugins and agents alike.
 */
export async function installFromFile(tree?: CapabilityTree): Promise<CapabilityInstallResult> {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      `capabilities:install-file:${tree ?? "any"}`,
      () => api()?.installCapabilityFromFile?.(tree) ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/**
 * Second source for the SAME import pipeline: a GitHub repository URL. The
 * manifests are fetched with the GitHub connector's read-only actions and then
 * installed by the identical installCapabilityPayload() path the file import
 * uses — no parallel install/validation flow.
 */
export async function installFromGithub(tree: CapabilityTree | undefined, url: string) {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      `capabilities:install-github:${tree ?? "any"}`,
      () => api()?.installCapabilityFromGithub?.(tree, url) ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/** Skills page only: zip of skill.json / skill.mjs (refuses plugins and tools). */
export async function installSkillZip() {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall("capabilities:install-skill-zip", () => api()?.installSkillZip?.() ?? null, {
      fallback: null,
    })) ?? { ok: false, error: "Import failed." }
  );
}

/** Skills page only: folder of skill packs. */
export async function installSkillFolder() {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      "capabilities:install-skill-folder",
      () => api()?.installSkillFolder?.() ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/** Skills page only: git clone or GitHub zip of skill folders. */
export async function installSkillGit(url: string) {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall("capabilities:install-skill-git", () => api()?.installSkillGit?.(url) ?? null, {
      fallback: null,
    })) ?? { ok: false, error: "Import failed." }
  );
}

/** Tools page only: zip of tool.json / index.cjs (refuses skills and plugins). */
export async function installToolZip(): Promise<CapabilityInstallResult> {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall("capabilities:install-tool-zip", () => api()?.installToolZip?.() ?? null, {
      fallback: null,
    })) ?? { ok: false, error: "Import failed." }
  );
}

/** Tools page only: folder of tool packs. */
export async function installToolFolder(): Promise<CapabilityInstallResult> {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      "capabilities:install-tool-folder",
      () => api()?.installToolFolder?.() ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/** Tools page only: git clone or GitHub zip of tool folders. */
export async function installToolGit(url: string): Promise<CapabilityInstallResult> {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall("capabilities:install-tool-git", () => api()?.installToolGit?.(url) ?? null, {
      fallback: null,
    })) ?? { ok: false, error: "Import failed." }
  );
}

/** Agents page only: zip of manifest.json / agent.json (refuses skills and tools). */
export async function installAgentZip() {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall("capabilities:install-agent-zip", () => api()?.installAgentZip?.() ?? null, {
      fallback: null,
    })) ?? { ok: false, error: "Import failed." }
  );
}

/** Agents page only: folder of agent packs. */
export async function installAgentFolder() {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      "capabilities:install-agent-folder",
      () => api()?.installAgentFolder?.() ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/** Agents page only: git clone or GitHub zip of agent folders. */
export async function installAgentGit(url: string) {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall("capabilities:install-agent-git", () => api()?.installAgentGit?.(url) ?? null, {
      fallback: null,
    })) ?? { ok: false, error: "Import failed." }
  );
}

/** Modules page only: zip of manifest.json / module.json / main.py (refuses skills/tools/agents). */
export async function installModuleZip() {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall("capabilities:install-module-zip", () => api()?.installModuleZip?.() ?? null, {
      fallback: null,
    })) ?? { ok: false, error: "Import failed." }
  );
}

/** Modules page only: folder of module packs. */
export async function installModuleFolder() {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      "capabilities:install-module-folder",
      () => api()?.installModuleFolder?.() ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/** Modules page only: git clone or GitHub zip of module folders. */
export async function installModuleGit(url: string) {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      "capabilities:install-module-git",
      () => api()?.installModuleGit?.(url) ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/** Plugins page only: zip of plugin.json / hooks + index.cjs (refuses skills/tools/agents/modules). */
export async function installPluginZip() {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall("capabilities:install-plugin-zip", () => api()?.installPluginZip?.() ?? null, {
      fallback: null,
    })) ?? { ok: false, error: "Import failed." }
  );
}

/** Plugins page only: folder of plugin packs. */
export async function installPluginFolder() {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      "capabilities:install-plugin-folder",
      () => api()?.installPluginFolder?.() ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/** Plugins page only: git clone or GitHub zip of plugin folders. */
export async function installPluginGit(url: string) {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      "capabilities:install-plugin-git",
      () => api()?.installPluginGit?.(url) ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/** Workflows page only: zip of workflow.json / steps (refuses skills/tools/agents/modules/plugins). */
export async function installWorkflowZip() {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      "capabilities:install-workflow-zip",
      () => api()?.installWorkflowZip?.() ?? null,
      {
        fallback: null,
      },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/** Workflows page only: folder of workflow packs. */
export async function installWorkflowFolder() {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      "capabilities:install-workflow-folder",
      () => api()?.installWorkflowFolder?.() ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/** Workflows page only: git clone or GitHub zip of workflow folders. */
export async function installWorkflowGit(url: string) {
  if (!isDesktopApp()) return offline;
  return (
    (await safeCall(
      "capabilities:install-workflow-git",
      () => api()?.installWorkflowGit?.(url) ?? null,
      { fallback: null },
    )) ?? { ok: false, error: "Import failed." }
  );
}

/**
 * The everyday default set: the packs FRIDAY recommends having installed on a
 * fresh workspace, per tree. These are ids from the catalog above — one list,
 * no second hardcoded catalog.
 */
export const STARTER_PACKS: Record<CapabilityTree, string[]> = {
  // What this set once held ships with FRIDAY; this one does not.
  skills: ["money.split"],
  tools: ["fs-search", "fs-archive", "clipboard", "screenshot-capture"],
  modules: ["usage-analytics"],
  plugins: ["notify-webhook", "template-kit"],
  agents: [
    "research-agent",
    "planner-agent",
    "cleanup-agent",
    "osint-agent",
    "website-watch-agent",
    "tender-discovery-agent",
    "tender-analysis-agent",
    "bid-planning-agent",
    "go-no-go-agent",
  ],
  workflows: ["morning-briefing", "workspace-cleanup", "self-health", "evening-wrapup"],
  models: [],
};

/** Packs from the starter set for one tree that are not installed yet. */
export function missingStarterPacks(tree: CapabilityTree, installedIds: string[]): MarketPack[] {
  const installed = new Set(installedIds);
  return (STARTER_PACKS[tree] ?? [])
    .map((slug) => packsForTree(tree).find((pack) => pack.slug === slug))
    .filter(
      (pack): pack is MarketPack =>
        Boolean(pack) &&
        !installed.has(capabilityId(pack!)) &&
        // One that is built in is there already: installing it would write nothing.
        !pack!.builtin,
    );
}

/** Install every missing starter pack for one tree. Reports each real result, with how its sandbox test ended. */
export async function installStarterSet(tree: CapabilityTree, installedIds: string[]) {
  const missing = missingStarterPacks(tree, installedIds);
  const installed: string[] = [];
  const failed: string[] = [];
  const verification: CapabilityVerification[] = [];
  for (const pack of missing) {
    const result = await installPack(pack);
    if (result.ok) installed.push(pack.name);
    else failed.push(pack.name);
    if (result.verification) verification.push(result.verification);
  }
  return { ok: failed.length === 0, installed, failed, verification };
}
