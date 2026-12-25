/**
 * FRIDAY · the Tools section as a paired MCP client sees it (friday.tools.search, friday.tools.call, friday://catalog).
 *
 * Nothing here runs a tool by itself. The desktop passes its own owners in (`deps.toolkits`: the live tool list, the
 * cached health, the one resolver and the one gated runner), this module decides what a client may see and which scopes
 * a call needs, and the MCP server applies the client's scopes and the owner's approval before the desktop's own gate
 * does. An action that is private, sensitive, closed to models, or that would reach around the kernel tools the MCP
 * catalogue withholds (input, screen, clipboard, camera, devices, a shell) stays on the desktop.
 */
"use strict";

const { WITHHELD } = require("./mcp-catalog.cjs");
const { MODEL_EXCLUDED_ACTIONS, PC_CONTROL_ACTIONS } = require("./tool-model-bridge.cjs");

const SEARCH_LIMIT = 20;
const SEARCH_MAX = 50;
const TIERS = ["safe", "write", "exec"];

/** Toolkits that never leave the desktop: they hold secrets, type on the PC, or name the programs that are running. */
const DESKTOP_ONLY_TOOLKITS = new Set([
  "tools/automation/clipboard-manager",
  "tools/automation/desktop-control",
  "tools/developer/shell",
  "tools/devices/devices-hub",
  "tools/media/screen-recorder",
  "tools/system/secrets-vault",
  "tools/system/task-manager",
]);
/** Single actions of an open toolkit that list this PC's programs, windows or environment. */
const DESKTOP_ONLY_ACTIONS = new Set([
  "tools/applications/window-layout#save_layout",
  "tools/system/packages#installed",
  "tools/system/packages#export",
  "tools/system/system-monitor#processes",
  "tools/system/system-monitor#env_report",
  "tools/system/system-monitor#env_vars",
]);
/** A pack that asks for one of these is a desktop pack, whoever wrote it. */
const DESKTOP_ONLY_PERMISSIONS = new Set([
  "screen.read",
  "camera.read",
  "microphone",
  "shell.cmd",
  "devices",
]);

const isObject = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
const listOf = (value) => (Array.isArray(value) ? value.map(String) : []);

/** The stricter of the declared and the effective tier; an unknown tier is exec. */
function tierOf(action) {
  const rank = (risk) => {
    const at = TIERS.indexOf(String(risk || "exec"));
    return at < 0 ? 2 : at;
  };
  return TIERS[Math.max(rank(action?.risk), rank(action?.effectiveRisk || action?.risk))];
}

/** Why an action never reaches a client, or "" when it may. Pure. */
function withheldReason(item, action) {
  if (!item || !action) return "That tool is not installed.";
  const key = `${item.id}#${action.name}`;
  if (action.private === true) return "Its result is for the owner only.";
  if (action.sensitive === true) return "It is a sensitive action, so it stays on the desktop.";
  if (MODEL_EXCLUDED_ACTIONS.has(key)) return "Only the owner starts this action.";
  if (PC_CONTROL_ACTIONS.has(key)) return "Controlling this PC stays on the desktop.";
  if (DESKTOP_ONLY_TOOLKITS.has(item.id) || DESKTOP_ONLY_ACTIONS.has(key))
    return "This tool stays on the desktop.";
  if (listOf(item.permissions).some((permission) => DESKTOP_ONLY_PERMISSIONS.has(permission)))
    return "This tool reads a screen, a camera or a device, so it stays on the desktop.";
  for (const name of [action.kernelTool, ...listOf(action.mirrors)])
    if (name && Object.prototype.hasOwnProperty.call(WITHHELD, name)) return WITHHELD[name];
  return "";
}

/** The scopes a client needs for an action: its tier, plus files, memory, browser or sandbox for what it touches. */
function scopesForAction(item, action, tier = tierOf(action)) {
  const scopes = [tier === "safe" ? "read" : tier];
  const permissions = listOf(item?.permissions);
  const starts = (prefix) => permissions.some((permission) => permission.startsWith(prefix));
  // What a system tool reads describes this PC, like the friday://pc topic, so it asks for files too.
  if (starts("fs.") || starts("system.")) scopes.push("files");
  if (starts("memory.")) scopes.push("memory");
  if (String(item?.id || "").startsWith("tools/browser/browser-pilot")) scopes.push("browser");
  if (starts("sandbox.") && tier === "exec") scopes.push("sandbox");
  return [...new Set(scopes)];
}

const needsNetwork = (item, action) =>
  action.network === true || action.requires?.network === true || item.requires?.network === true;

/** What stops an action right now ("" when nothing does): offline, a missing program, the wrong system. */
function blockedBy(item, action, { online = true, health = null } = {}) {
  if (item.runnable === false) return "This tool has no code yet.";
  if (item.healthy === false) return "This tool did not pass its check.";
  if (needsNetwork(item, action) && !online) return "This PC is offline.";
  const state = isObject(health) ? health[item.id]?.actions?.[action.name] : null;
  if (state && state.ok === false) {
    const missing = Array.isArray(state.missing) ? state.missing : [];
    const names = missing.map((row) => String(row?.name || row?.bin || "")).filter(Boolean);
    return names.length ? `Needs ${names.join(", ")} on this PC.` : "Not ready on this PC.";
  }
  return "";
}

const words = (text) =>
  String(text || "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter((word) => word.length > 1);

/** How well one action fits the question. Whole words count more than parts, names more than summaries. */
function scoreAction(item, action, tokens) {
  if (!tokens.length) return 1;
  const name = words(`${item.id} ${item.name} ${action.name}`);
  const rest = words(
    [
      action.summary,
      action.description,
      ...listOf(action.keywords),
      ...listOf(action.phrases),
      ...listOf(item.keywords),
      item.summary,
    ].join(" "),
  );
  let score = 0;
  for (const token of tokens) {
    if (name.includes(token)) score += 6;
    else if (rest.includes(token)) score += 3;
    else if (token.length > 3 && [...name, ...rest].some((word) => word.startsWith(token)))
      score += 1;
  }
  return score;
}

/**
 * The actions a client may use that match a question, best first: only what is on, and never a withheld one.
 * `allowed` says whether this client's scopes cover it, `needsApproval` whether the owner is asked.
 */
function searchTools(items, { query = "", limit, online = true, health = null, scopes = [] } = {}) {
  const tokens = words(query);
  const max = Math.min(SEARCH_MAX, Math.max(1, Math.floor(Number(limit)) || SEARCH_LIMIT));
  const found = [];
  for (const item of Array.isArray(items) ? items : []) {
    for (const action of Array.isArray(item?.actions) ? item.actions : []) {
      if (action.enabled !== true || withheldReason(item, action)) continue;
      const score = scoreAction(item, action, tokens);
      if (score <= 0) continue;
      const tier = tierOf(action);
      const need = scopesForAction(item, action, tier);
      const blocked = blockedBy(item, action, { online, health });
      found.push({
        score,
        row: {
          tool: item.id,
          action: action.name,
          name: String(item.name || item.id),
          summary: String(action.summary || action.name).slice(0, 200),
          risk: tier,
          needsApproval: tier !== "safe",
          scopes: need,
          allowed: need.every((scope) => scopes.includes(scope)),
          ready: !blocked,
          ...(blocked ? { note: blocked } : {}),
          parameters: isObject(action.params)
            ? action.params
            : { type: "object", properties: {}, additionalProperties: false },
        },
      });
    }
  }
  found.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const left = `${a.row.tool}#${a.row.action}`;
    const right = `${b.row.tool}#${b.row.action}`;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return { total: found.length, tools: found.slice(0, max).map((entry) => entry.row) };
}

/**
 * What one friday.tools.call means: the resolved action, its tier and scopes, and the arguments the owner is shown
 * (a parameter that carries a secret is masked). `{ok:false, error}` when it may not run from a client.
 */
function resolveToolCall(toolkits, args) {
  if (!toolkits || typeof toolkits.resolve !== "function" || typeof toolkits.invoke !== "function")
    return { ok: false, error: "FRIDAY's tools are not connected. Open FRIDAY and try again." };
  const tool = String(args?.tool || "").trim();
  const action = String(args?.action || "").trim();
  if (!tool) return { ok: false, error: "Name the tool. friday.tools.search lists them." };
  const wanted = tool.includes("#") || !action ? tool : `${tool}#${action}`;
  if (tool.includes("#") && action && !tool.endsWith(`#${action}`))
    return { ok: false, error: "The tool and the action name two different actions." };
  const input = isObject(args?.arguments) ? args.arguments : {};
  const call = toolkits.resolve(wanted, input);
  if (!call) return { ok: false, error: "That tool is not installed. Search again." };
  if (call.error) return { ok: false, error: String(call.error) };
  const items = typeof toolkits.items === "function" ? toolkits.items() : [];
  const item = (Array.isArray(items) ? items : []).find((row) => row.id === call.toolkitId);
  const listed = (item?.actions || []).find((row) => row.name === call.action);
  const withheld = withheldReason(item, listed);
  if (withheld) return { ok: false, error: withheld };
  if (call.private === true) return { ok: false, error: "Its result is for the owner only." };
  if (call.sensitive === true)
    return { ok: false, error: "It is a sensitive action, so it stays on the desktop." };
  if (!call.enabled) return { ok: false, error: "This tool is turned off in Tools." };
  const risk = tierOf({ risk: call.risk, effectiveRisk: tierOf(listed) });
  const shown = { ...input };
  for (const name of listOf(call.secretParams))
    if (shown[name] !== undefined && shown[name] !== null && shown[name] !== "")
      shown[name] = "••••••";
  return {
    ok: true,
    id: `${call.toolkitId}#${call.action}`,
    risk,
    scopes: scopesForAction(item, listed, risk),
    input,
    shown,
  };
}

/** One toolkit in friday://catalog: what is on, what asks first, what is off, and what it still needs. */
function catalogRow(item, health) {
  const actions = Array.isArray(item.actions) ? item.actions : [];
  const on = actions.filter((action) => action.enabled === true);
  const asks = on.filter((action) => tierOf(action) !== "safe").length;
  const known = isObject(health) ? health[item.id] : null;
  const missing = new Set();
  for (const row of Array.isArray(known?.missing) ? known.missing : [])
    missing.add(String(row?.name || row?.bin || ""));
  missing.delete("");
  const broken = item.runnable === false || item.healthy === false;
  return {
    id: item.id,
    name: String(item.name || item.id),
    origin: item.origin === "workspace" ? "added" : "shipped",
    state: broken ? "broken" : on.length ? "on" : "off",
    on: on.length - asks,
    asks,
    off: actions.length - on.length,
    ready: broken ? false : known ? known.ok !== false : null,
    ...(missing.size ? { needsSetup: [...missing].slice(0, 6) } : {}),
  };
}

/** The tools part of friday://catalog, from the live list and the last health check (null: not checked yet). */
function catalogTools(items, health = null) {
  const rows = (Array.isArray(items) ? items : []).map((item) => catalogRow(item, health));
  rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { read: true, count: rows.length, healthChecked: isObject(health), tools: rows };
}

module.exports = {
  DESKTOP_ONLY_TOOLKITS,
  DESKTOP_ONLY_ACTIONS,
  withheldReason,
  scopesForAction,
  tierOf,
  searchTools,
  resolveToolCall,
  catalogTools,
};
