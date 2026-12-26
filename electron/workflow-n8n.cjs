/**
 * FRIDAY · an n8n export as a FRIDAY workflow (main process, pure).
 *
 * The nodes FRIDAY has a step for become that step, in the order they are connected, an IF node with both its sides. A
 * node she has none for becomes a note that says so and is named in `unmapped`, so nobody takes it for work that is
 * done. Nothing in an export is run or trusted: code, credentials and expressions other than a plain value are left out.
 */
"use strict";

const MAX_NODES = 150;
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value, max = 2000) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const slug = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

/** Services both know, with the reading or writing action of FRIDAY's connector for an n8n operation. */
const SERVICES = {
  gmail: { id: "google-gmail", actions: { getAll: "search", get: "search", send: "send" } },
  slack: {
    id: "slack",
    actions: { post: "post", create: "post", getAll: "channels", history: "history" },
  },
  todoist: { id: "todoist", actions: { create: "add", getAll: "tasks" } },
  googleCalendar: { id: "google-calendar", actions: { getAll: "today", get: "today" } },
};
const SILENT = new Set(["noOp", "manualTrigger", "start", "stickyNote"]);

const OPERATORS = {
  equals: "equals",
  equal: "equals",
  notEquals: "not-equals",
  notEqual: "not-equals",
  contains: "contains",
  notContains: "not-contains",
  gt: "greater",
  larger: "greater",
  gte: "at-least",
  largerEqual: "at-least",
  lt: "less",
  smaller: "less",
  lte: "at-most",
  smallerEqual: "at-most",
  empty: "empty",
  isEmpty: "empty",
  notEmpty: "not-empty",
  isNotEmpty: "not-empty",
  true: "yes",
  false: "no",
};

/** `={{ $json.total }}` and `$node["Read"].json.x` as FRIDAY's templates; any other expression gives undefined. */
function value(raw, ids) {
  if (typeof raw !== "string") return raw;
  if (!raw.startsWith("=")) return raw;
  let plain = true;
  const filled = raw.slice(1).replace(/\{\{([\s\S]*?)\}\}/g, (_all, inner) => {
    const said = inner.trim();
    const own = /^\$json((?:\.[A-Za-z_]\w*|\[\d+\]|\["[^"\]]+"\])*)$/.exec(said);
    const other =
      /^\$(?:node\["([^"]+)"\]\.json|\('([^']+)'\)\.(?:item|first\(\))\.json)((?:\.[A-Za-z_]\w*|\[\d+\]|\["[^"\]]+"\])*)$/.exec(
        said,
      );
    const dotted = (tail) => tail.replace(/\["([^"\]]+)"\]/g, ".$1").replace(/\[(\d+)\]/g, ".$1");
    if (own) return `{{previous${dotted(own[1])}}}`;
    const id = other && ids.get(other[1] || other[2]);
    if (id) return `{{steps.${id}${dotted(other[3])}}}`;
    if (/^\$now\b/.test(said)) return "{{now.date}}";
    plain = false;
    return "";
  });
  return plain ? filled : undefined;
}

function conditionOf(parameters, ids) {
  const box = isRecord(parameters.conditions) ? parameters.conditions : {};
  const rows = Array.isArray(box.conditions)
    ? box.conditions.map((row) => ({
        left: row?.leftValue,
        right: row?.rightValue,
        op: row?.operator?.operation,
      }))
    : ["string", "number", "boolean", "dateTime"].flatMap((kind) =>
        (Array.isArray(box[kind]) ? box[kind] : []).map((row) => ({
          left: row?.value1,
          right: row?.value2,
          op: row?.operation || "equal",
        })),
      );
  const list = rows.map((row) => {
    const op = OPERATORS[String(row.op)];
    const left = value(row.left, ids);
    const right = value(row.right, ids);
    if (!op || left === undefined || (right === undefined && row.right !== undefined)) return null;
    return { value: left, op, ...(right === undefined ? {} : { than: right }) };
  });
  if (!list.length || list.includes(null)) return null;
  if (list.length === 1) return list[0];
  return (box.combinator || parameters.combineOperation) === "or" ||
    parameters.combineOperation === "any"
    ? { any: list }
    : { all: list };
}

function scheduleOf(parameters) {
  const rows = parameters?.rule?.interval || parameters?.triggerTimes?.item || [];
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!isRecord(row)) return "";
  const two = (number) => String(Number(number) || 0).padStart(2, "0");
  const clock = `${two(row.triggerAtHour ?? row.hour ?? 9)}:${two(row.triggerAtMinute ?? row.minute ?? 0)}`;
  const field =
    row.field ||
    {
      everyDay: "days",
      everyHour: "hours",
      everyWeek: "weeks",
      everyMonth: "months",
      everyMinute: "minutes",
    }[row.mode];
  const names = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  if (field === "minutes") return `every ${Number(row.minutesInterval) || 5} minutes`;
  if (field === "hours") return `every ${Number(row.hoursInterval) || 1} hours`;
  if (field === "weeks") {
    const days = [row.triggerAtDay ?? row.weekday ?? 1].flat();
    return `every ${days.map((day) => names[Number(day) % 7]).join(" and every ")} ${clock}`;
  }
  if (field === "months")
    return `monthly on the ${Number(row.triggerAtDayOfMonth ?? row.dayOfMonth) || 1}th at ${clock}`;
  return field === "days" || !field ? `daily ${clock}` : "";
}

/** One node as a step, `null` for one that does nothing, or `{ note }` for one FRIDAY has no step for. */
function stepOf(node, id, ids) {
  const parameters = isRecord(node.parameters) ? node.parameters : {};
  const type = String(node.type || "")
    .split(".")
    .pop();
  const base = { id, label: text(node.name, 120) || type };
  const get = (key) => value(parameters[key], ids);
  if (SILENT.has(type)) return null;
  switch (type) {
    case "httpRequest": {
      const url = get("url");
      if (typeof url !== "string" || !url) return { note: true };
      const method = String(parameters.method || parameters.requestMethod || "GET").toUpperCase();
      return method === "GET"
        ? {
            ...base,
            kind: "tool",
            ref: "tools/data/http-client",
            action: "get",
            args: { url },
            risk: "safe",
          }
        : {
            ...base,
            kind: "tool",
            ref: "tools/data/http-client",
            action: "request",
            args: { method, url },
            risk: "write",
          };
    }
    case "if": {
      const condition = conditionOf(parameters, ids);
      return condition ? { ...base, kind: "branch", if: condition } : { note: true };
    }
    case "wait": {
      const amount = Number(parameters.amount) || 0;
      const minutes = { seconds: 1 / 60, minutes: 1, hours: 60, days: 1440 }[
        parameters.unit || "hours"
      ];
      return amount && minutes
        ? { ...base, kind: "wait", minutes: amount * minutes }
        : { note: true };
    }
    case "stopAndError":
      return {
        ...base,
        kind: "stop",
        as: "failed",
        message: text(parameters.errorMessage) || base.label,
      };
    case "openAi":
    case "agent":
    case "chainLlm":
    case "chainSummarization": {
      const prompt =
        get("text") || get("prompt") || value(parameters.messages?.values?.[0]?.content, ids);
      return typeof prompt === "string" && prompt
        ? { ...base, kind: "brain", prompt, data: "{{previous}}" }
        : { note: true };
    }
    default: {
      const service = SERVICES[type];
      const action = service?.actions[parameters.operation || "getAll"];
      if (!action) return { note: true };
      return {
        ...base,
        kind: "connector",
        ref: service.id,
        action,
        optional: true,
        risk: /^(?:send|post|add)$/.test(action) ? "write" : "safe",
      };
    }
  }
}

/** `{ ok, pack, mapped, unmapped: [{ name, type }] }` for an n8n workflow export (an object or its JSON text). */
function fromN8n(source) {
  let raw = source;
  if (typeof source === "string") {
    try {
      raw = JSON.parse(source.replace(/^\uFEFF/, ""));
    } catch {
      return { ok: false, error: "That is not JSON." };
    }
  }
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.nodes) ||
    !raw.nodes.some((node) => typeof node?.type === "string")
  )
    return { ok: false, error: "That is not an n8n workflow." };
  const nodes = raw.nodes
    .filter((node) => isRecord(node) && node.disabled !== true)
    .slice(0, MAX_NODES);
  const byName = new Map(nodes.map((node) => [String(node.name), node]));
  const ids = new Map();
  for (const [index, node] of nodes.entries()) {
    const wanted = slug(node.name).replace(/-/g, "_") || `n${index + 1}`;
    ids.set(
      String(node.name),
      [...ids.values()].includes(wanted) ? `${wanted}_${index + 1}` : wanted,
    );
  }
  const outputs = (name) => {
    const main = isRecord(raw.connections) ? raw.connections[name]?.main : null;
    return (Array.isArray(main) ? main : []).map((list) =>
      (Array.isArray(list) ? list : [])
        .map((link) => String(link?.node || ""))
        .filter((next) => byName.has(next)),
    );
  };
  const incoming = new Map([...byName.keys()].map((name) => [name, 0]));
  for (const name of byName.keys())
    for (const next of new Set(outputs(name).flat())) incoming.set(next, incoming.get(next) + 1);

  const unmapped = [];
  const triggers = [];
  let mapped = 0;
  const done = new Set();
  /** Everything a node leads to, itself included. */
  const reach = (name, seen = new Set()) => {
    if (seen.has(name)) return seen;
    seen.add(name);
    for (const next of outputs(name).flat()) reach(next, seen);
    return seen;
  };
  const walk = (start, until) => {
    const steps = [];
    const queue = [...start];
    while (queue.length) {
      const name = queue.shift();
      if (done.has(name) || until.has(name)) continue;
      done.add(name);
      const node = byName.get(name);
      const type = String(node.type).split(".").pop();
      const out = outputs(name);
      if (/trigger$|^cron$|^webhook$/i.test(type)) {
        const when = /schedule|cron/i.test(type) ? scheduleOf(node.parameters) : "";
        if (when) {
          triggers.push({ kind: "schedule", when });
          mapped += 1;
        } else if (type !== "manualTrigger") unmapped.push({ name, type: String(node.type) });
        queue.push(...out.flat());
        continue;
      }
      const step = stepOf(node, ids.get(name), ids);
      if (step?.note) {
        unmapped.push({ name, type: String(node.type) });
        steps.push({
          id: ids.get(name),
          label: `${text(name, 100)} (n8n step ${type}, not converted)`,
          kind: "note",
          ref: type,
        });
      } else if (step?.kind === "branch") {
        mapped += 1;
        // What both sides lead to comes after the branch, once.
        const [yes, no] = [out[0] || [], out[1] || []];
        const [left, right] = [yes, no].map(
          (list) => new Set(list.flatMap((next) => [...reach(next)])),
        );
        const after = new Set([...left].filter((next) => right.has(next)));
        step.then = walk(yes, new Set([...until, ...after]));
        step.else = walk(no, new Set([...until, ...after]));
        steps.push(step);
        queue.push(...after);
        continue;
      } else if (step) {
        mapped += 1;
        steps.push(step);
      }
      queue.push(...out.flat());
    }
    return steps;
  };
  const roots = [...byName.keys()].filter((name) => !incoming.get(name));
  const steps = walk(roots.length ? roots : [...byName.keys()].slice(0, 1), new Set());
  const name = text(raw.name, 120) || "Workflow from n8n";
  return {
    ok: true,
    mapped,
    unmapped,
    pack: {
      schema: 2,
      tree: "workflows",
      segment: "saved",
      id: slug(name) || "from-n8n",
      name,
      description: `Converted from an n8n export: ${mapped} of ${nodes.length} nodes became steps.${
        unmapped.length
          ? ` Still to do by hand: ${unmapped
              .map((row) => row.name)
              .slice(0, 8)
              .join(", ")}.`
          : ""
      }`,
      category: "saved",
      version: "1.0.0",
      inputs: [],
      ...(triggers.length ? { triggers } : {}),
      schedule: "on demand",
      steps,
    },
  };
}

module.exports = { fromN8n };
